import type { FastifyInstance } from 'fastify';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { Ctx } from '../context';
import { users, settings } from '../db/schema';
import { SITE_COOKIE, cookieOptions, currentUser, isSecure, requireRole, setUidCookie, siteToken } from '../auth';
import { badRequest, HttpError, notFound, str, toId } from '../lib/http';
import { ROLES, type Role } from '../../shared/constants';
import { can } from '../lib/permissions';

const publicUser = (u: typeof users.$inferSelect) => ({ id: u.id, name: u.name, role: u.role, active: u.active });

export function userRoutes(app: FastifyInstance, { db, config }: Ctx) {
  app.get('/api/health', async () => ({ ok: true }));

  // First call the front end makes. Never 401s, so a fresh device gets a clean answer.
  app.get('/api/bootstrap', async (req) => {
    if (!req.siteOk) return { needSitePassword: true, user: null, companyName: null };
    const company = db.select().from(settings).where(eq(settings.key, 'companyName')).get();
    return {
      needSitePassword: false,
      user: req.user ? publicUser(req.user) : null,
      companyName: company?.value ?? null,
    };
  });

  app.post('/api/site-login', async (req, reply) => {
    const { password } = (req.body ?? {}) as { password?: string };
    if (!config.sitePassword) return { ok: true };
    if (typeof password !== 'string' || password !== config.sitePassword) {
      throw new HttpError(401, 'That password is not right.', { code: 'bad_site_password' });
    }
    reply.setCookie(SITE_COOKIE, siteToken(config.sitePassword), cookieOptions(isSecure(req, config.secureCookies)));
    return { ok: true };
  });

  // Users shown in the "Who's using this?" picker.
  app.get('/api/users/active', async () =>
    db.select().from(users).where(eq(users.active, true)).orderBy(asc(users.name)).all().map(publicUser),
  );

  app.post('/api/session', async (req, reply) => {
    const userId = toId((req.body as { userId?: unknown })?.userId);
    const user = db.select().from(users).where(and(eq(users.id, userId), eq(users.active, true))).get();
    if (!user) throw notFound('User not found');
    setUidCookie(req, reply, user.id, config.secureCookies);
    return publicUser(user);
  });

  // Everyone signed in may list users (names are shown on cards and photos);
  // inactive users are included so their history keeps a name.
  app.get('/api/users', async (req) => {
    currentUser(req);
    return db.select().from(users).orderBy(asc(users.name)).all().map(publicUser);
  });

  app.post('/api/users', async (req) => {
    requireRole(req, 'owner');
    const body = (req.body ?? {}) as { name?: string; role?: string };
    const name = str(body.name, 100);
    if (!name) throw badRequest('Name is required.');
    if (!ROLES.includes(body.role as Role)) throw badRequest('Choose a role.');
    const row = db.insert(users).values({ name, role: body.role as Role, active: true }).returning().get();
    return publicUser(row);
  });

  app.patch('/api/users/:id', async (req) => {
    const me = currentUser(req);
    if (!can.settings(me)) throw new HttpError(403, 'Only owners can manage users.');
    const id = toId((req.params as { id: string }).id);
    const target = db.select().from(users).where(eq(users.id, id)).get();
    if (!target) throw notFound('User not found');
    const body = (req.body ?? {}) as { name?: string; role?: string; active?: boolean };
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
    return publicUser(row);
  });
}
