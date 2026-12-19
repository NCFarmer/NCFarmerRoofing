import type { FastifyInstance } from 'fastify';
import { mailConfig } from './email';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { users, type User } from '../db/schema';
import { clearSessionCookie, currentUser, requireRole, setSessionCookie } from '../auth';
import { badRequest, HttpError, notFound, str, toId } from '../lib/http';
import { ROLES, type Role } from '../../shared/constants';
import { dummyHash, generateTempPassword, hashPassword, passwordProblem, verifyPassword } from '../lib/passwords';
import { countSessions, createSession, endAllSessions, endSession } from '../lib/sessions';
import { suggestUsername } from '../lib/usernames';
import { companyInfo } from './settings';
import { connectedAccount } from '../lib/microsoft';

const LOCK_AFTER = 8; // wrong passwords in a row
const LOCK_MINUTES = 15;
const IP_LIMIT = 40; // wrong passwords per address per 15 minutes, across all accounts

const publicUser = (u: User) => ({ id: u.id, name: u.name, role: u.role, active: u.active });
const selfUser = (u: User) => ({ ...publicUser(u), username: u.username, email: u.email, mustChangePassword: u.mustChangePassword });

export function normalizeUsername(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

function checkUsername(db: DB, username: string, exceptId?: number) {
  if (!/^[a-z0-9][a-z0-9._-]{1,39}$/.test(username)) {
    throw badRequest('Usernames are 2–40 letters or numbers (dots, dashes and underscores allowed), no spaces.');
  }
  const taken = db
    .select({ id: users.id })
    .from(users)
    .where(exceptId ? and(eq(users.username, username), ne(users.id, exceptId)) : eq(users.username, username))
    .get();
  if (taken) throw badRequest(`The username "${username}" is already used.`);
}

function checkEmail(raw: unknown): string | null {
  const email = str(raw, 200);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('Enter a valid email address, or leave it empty.');
  return email ? email.toLowerCase() : null;
}

export function userRoutes(app: FastifyInstance, { db, config }: Ctx) {
  const failuresByIp = new Map<string, { count: number; resetAt: number }>();
  const ipBlocked = (ip: string) => {
    const f = failuresByIp.get(ip);
    if (f && f.resetAt < Date.now()) failuresByIp.delete(ip);
    return (failuresByIp.get(ip)?.count ?? 0) >= IP_LIMIT;
  };
  const ipFailed = (ip: string) => {
    const f = failuresByIp.get(ip) ?? { count: 0, resetAt: Date.now() + LOCK_MINUTES * 60_000 };
    f.count++;
    failuresByIp.set(ip, f);
  };

  app.get('/api/health', async () => ({ ok: true }));

  // First call the front end makes. Never 401s, so a signed-out device gets a clean answer.
  app.get('/api/bootstrap', async (req) => {
    const company = companyInfo(db);
    return {
      user: req.user ? selfUser(req.user) : null,
      companyName: company.companyName,
      logoUrl: company.logoUrl,
      mapsKey: req.user ? (config.googleMapsApiKey ?? null) : null,
      // The Roof measure test tool: needs the Maps key and ROOF_MEASURE=1; not for crew.
      roofMeasure: !!(req.user && req.user.role !== 'crew' && config.roofMeasure && config.googleMapsApiKey),
      // Shown as "Send from the CRM (as ...)" when the company mailbox is set up.
      mailFrom: req.user ? (mailConfig(app.ctx)?.from ?? null) : null,
      // "Send from my Outlook": whether it's set up, and which mailbox this person connected.
      outlook: req.user && config.microsoft ? { email: connectedAccount(db, req.user.id)?.email ?? null } : null,
    };
  });

  app.post('/api/login', async (req, reply) => {
    const b = (req.body ?? {}) as { login?: unknown; password?: unknown };
    const login = String(b.login ?? '').trim().toLowerCase();
    const password = String(b.password ?? '');
    if (!login || !password) throw badRequest('Enter your username or email, and your password.');
    if (ipBlocked(req.ip)) throw new HttpError(429, `Too many wrong passwords from this connection. Try again in ${LOCK_MINUTES} minutes.`, { code: 'rate_limited' });

    let candidates = db.select().from(users).where(eq(users.username, login)).all();
    if (!candidates.length && login.includes('@')) {
      candidates = db.select().from(users).where(sql`lower(${users.email}) = ${login}`).all();
      if (candidates.filter((u) => u.active).length > 1) {
        throw new HttpError(400, 'More than one person uses this email. Sign in with your username instead.', { code: 'shared_email' });
      }
    }
    const user = candidates.find((u) => u.active) ?? null;
    const wrong = async () => {
      ipFailed(req.ip);
      await new Promise((r) => setTimeout(r, 250 + Math.random() * 250)); // slows down guessing
      return new HttpError(401, 'That username/email and password don’t match.', { code: 'bad_login' });
    };
    if (!user || !user.passwordHash) {
      await verifyPassword(password, await dummyHash()); // same time as a real check
      throw await wrong();
    }
    if (user.lockedUntil && Date.parse(user.lockedUntil) > Date.now()) {
      const mins = Math.ceil((Date.parse(user.lockedUntil) - Date.now()) / 60_000);
      throw new HttpError(429, `Too many wrong passwords. This account is locked for ${mins} more minute${mins === 1 ? '' : 's'}, or an owner can reset the password.`, {
        code: 'locked',
      });
    }
    if (!(await verifyPassword(password, user.passwordHash))) {
      const failed = user.failedLogins + 1;
      const lock = failed >= LOCK_AFTER;
      db.update(users)
        .set({ failedLogins: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : user.lockedUntil })
        .where(eq(users.id, user.id))
        .run();
      throw await wrong();
    }
    db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, user.id)).run();
    const token = createSession(db, user.id, req.headers['user-agent'] ?? null);
    setSessionCookie(req, reply, token, config.secureCookies);
    return selfUser(user);
  });

  app.post('/api/logout', async (req, reply) => {
    if (req.sessionId) endSession(db, req.sessionId);
    clearSessionCookie(reply);
    return { ok: true };
  });

  // Change your own password (also how a temporary password is replaced).
  app.post('/api/account/password', async (req) => {
    const me = currentUser(req);
    const b = (req.body ?? {}) as { currentPassword?: unknown; newPassword?: unknown };
    const current = String(b.currentPassword ?? '');
    const next = String(b.newPassword ?? '');
    if (!(await verifyPassword(current, me.passwordHash))) throw new HttpError(400, 'Your current password isn’t right.', { code: 'bad_current' });
    const problem = passwordProblem(next, me);
    if (problem) throw badRequest(problem);
    if (next === current) throw badRequest('Pick a password different from the current one.');
    db.update(users)
      .set({ passwordHash: await hashPassword(next), mustChangePassword: false, failedLogins: 0, lockedUntil: null })
      .where(eq(users.id, me.id))
      .run();
    // Other devices signed in with the old password are signed out; this one stays.
    const others = endAllSessions(db, me.id, req.sessionId ?? undefined);
    return { ok: true, signedOutOtherDevices: others };
  });

  app.post('/api/account/sign-out-others', async (req) => {
    const me = currentUser(req);
    return { signedOut: endAllSessions(db, me.id, req.sessionId ?? undefined) };
  });

  // Names are shown on cards, photos and history to everyone; sign-in details only to owners.
  app.get('/api/users', async (req) => {
    const me = currentUser(req);
    const rows = db.select().from(users).orderBy(asc(users.name)).all();
    if (me.role !== 'owner') return rows.map(publicUser);
    return rows.map((u) => ({
      ...publicUser(u),
      username: u.username,
      email: u.email,
      hasPassword: !!u.passwordHash,
      mustChangePassword: u.mustChangePassword,
      locked: !!u.lockedUntil && Date.parse(u.lockedUntil) > Date.now(),
      devices: countSessions(db, u.id),
    }));
  });

  app.post('/api/users', async (req) => {
    requireRole(req, 'owner');
    const body = (req.body ?? {}) as { name?: string; role?: string; username?: string; email?: string };
    const name = str(body.name, 100);
    if (!name) throw badRequest('Name is required.');
    if (!ROLES.includes(body.role as Role)) throw badRequest('Choose a role.');
    const chosen = body.username ? normalizeUsername(body.username) : null;
    if (chosen) checkUsername(db, chosen);
    const email = checkEmail(body.email);
    const temp = generateTempPassword();
    const passwordHash = await hashPassword(temp);
    // A suggested username can be taken by someone added at the same moment; then take the next free one.
    let row: User | undefined;
    for (let attempt = 0; !row; attempt++) {
      const username = chosen ?? suggestUsername(db, name);
      try {
        row = db.insert(users).values({ name, role: body.role as Role, active: true, username, email, passwordHash, mustChangePassword: true }).returning().get();
      } catch (err) {
        const unique = String((err as { code?: string }).code ?? '').startsWith('SQLITE_CONSTRAINT');
        if (!unique || chosen || attempt >= 5) throw unique && chosen ? badRequest(`The username "${chosen}" is already used.`) : err;
      }
    }
    const username = row.username!;
    // Shown once to the owner, who passes it on; the person picks their own at first sign-in.
    return { ...publicUser(row), username, email, temporaryPassword: temp };
  });

  app.patch('/api/users/:id', async (req) => {
    requireRole(req, 'owner');
    const id = toId((req.params as { id: string }).id);
    const target = db.select().from(users).where(eq(users.id, id)).get();
    if (!target) throw notFound('User not found');
    const body = (req.body ?? {}) as { name?: string; role?: string; active?: boolean; username?: string; email?: string | null };
    const patch: Partial<typeof users.$inferInsert> = {};
    if (body.name !== undefined) {
      const name = str(body.name, 100);
      if (!name) throw badRequest('Name is required.');
      patch.name = name;
    }
    if (body.role !== undefined) {
      if (!ROLES.includes(body.role as Role)) throw badRequest('Unknown role.');
      patch.role = body.role as Role;
    }
    if (body.active !== undefined) patch.active = Boolean(body.active);
    if (body.username !== undefined) {
      const username = normalizeUsername(body.username);
      checkUsername(db, username, id);
      patch.username = username;
    }
    if (body.email !== undefined) patch.email = checkEmail(body.email);

    // Never leave the company without an active owner who can reach Settings.
    const losingOwner = target.role === 'owner' && target.active && (patch.active === false || (patch.role && patch.role !== 'owner'));
    if (losingOwner) {
      const others = db
        .select()
        .from(users)
        .where(and(eq(users.role, 'owner'), eq(users.active, true), ne(users.id, id)))
        .all();
      if (others.length === 0) throw badRequest('There must be at least one active owner.');
    }
    const row = db.update(users).set(patch).where(eq(users.id, id)).returning().get();
    if (patch.active === false) endAllSessions(db, id); // a deactivated person is signed out everywhere at once
    return { ...publicUser(row), username: row.username, email: row.email };
  });

  // Forgotten password: a new temporary password, shown once; every device is signed out.
  app.post('/api/users/:id/reset-password', async (req) => {
    requireRole(req, 'owner');
    const id = toId((req.params as { id: string }).id);
    const target = db.select().from(users).where(eq(users.id, id)).get();
    if (!target) throw notFound('User not found');
    const temp = generateTempPassword();
    db.update(users)
      .set({ passwordHash: await hashPassword(temp), mustChangePassword: true, failedLogins: 0, lockedUntil: null })
      .where(eq(users.id, id))
      .run();
    if (id !== req.user!.id) endAllSessions(db, id);
    else endAllSessions(db, id, req.sessionId ?? undefined);
    return { temporaryPassword: temp };
  });

  // Lost phone or someone leaving: end every signed-in device for that person.
  app.post('/api/users/:id/sign-out-everywhere', async (req) => {
    requireRole(req, 'owner');
    const id = toId((req.params as { id: string }).id);
    if (!db.select({ id: users.id }).from(users).where(eq(users.id, id)).get()) throw notFound('User not found');
    const signedOut = id === req.user!.id ? endAllSessions(db, id, req.sessionId ?? undefined) : endAllSessions(db, id);
    return { signedOut };
  });
}
