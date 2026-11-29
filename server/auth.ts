import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq } from 'drizzle-orm';
import type { DB } from './db';
import { users, type User } from './db/schema';
import { HttpError } from './lib/http';
import type { Role } from '../shared/constants';

/*
 * Identity for v1: there is no password login. The "Who's using this?" picker
 * stores the chosen user id in the `uid` cookie and this middleware turns it
 * into `request.user`. To add real login later, replace `identify()` with a
 * session/token lookup; every route only ever reads `request.user`.
 *
 * Optional SITE_PASSWORD: one shared password per device, remembered in the
 * `site` cookie (an HMAC of the password, so changing the password logs every
 * device out). Public share links (/api/public/*) skip it.
 */

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
    siteOk: boolean;
  }
}

export const UID_COOKIE = 'uid';
export const SITE_COOKIE = 'site';
const YEAR = 60 * 60 * 24 * 365;

export function siteToken(password: string) {
  return crypto.createHmac('sha256', password).update('nc-farmer-roofing-site-ok').digest('hex');
}

export function cookieOptions(secure: boolean) {
  return { path: '/', httpOnly: true, sameSite: 'lax' as const, maxAge: YEAR, secure };
}

/** Paths reachable before the site password has been entered. */
const OPEN_PATHS = new Set(['/api/bootstrap', '/api/site-login', '/api/health']);

export function registerAuth(app: FastifyInstance, db: DB, sitePassword: string | undefined) {
  app.decorateRequest('user', null);
  app.decorateRequest('siteOk', false);
  const expected = sitePassword ? siteToken(sitePassword) : null;

  app.addHook('onRequest', async (req) => {
    req.user = null;
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/') || url.startsWith('/api/public/')) {
      req.siteOk = true;
      return;
    }
    const cookie = req.cookies[SITE_COOKIE];
    req.siteOk =
      !expected ||
      (typeof cookie === 'string' &&
        cookie.length === expected.length &&
        crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(expected)));
    if (!req.siteOk) {
      if (OPEN_PATHS.has(url)) return;
      throw new HttpError(401, 'Site password required', { code: 'site_password_required' });
    }
    req.user = identify(db, req);
  });
}

function identify(db: DB, req: FastifyRequest): User | null {
  const uid = Number(req.cookies[UID_COOKIE]);
  if (!Number.isInteger(uid) || uid <= 0) return null;
  return db.select().from(users).where(and(eq(users.id, uid), eq(users.active, true))).get() ?? null;
}

/** The current user, or a 401 asking the device to pick one. */
export function currentUser(req: FastifyRequest): User {
  if (!req.user) throw new HttpError(401, 'Choose who is using this device', { code: 'user_required' });
  return req.user;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): User {
  const u = currentUser(req);
  if (!roles.includes(u.role)) throw new HttpError(403, 'You do not have permission to do that.');
  return u;
}

/** Secure cookies whenever the request came in over HTTPS (Caddy sets X-Forwarded-Proto). */
export function isSecure(req: FastifyRequest, forced: boolean) {
  return forced || req.protocol === 'https';
}

export function setUidCookie(req: FastifyRequest, reply: FastifyReply, userId: number, forced: boolean) {
  reply.setCookie(UID_COOKIE, String(userId), cookieOptions(isSecure(req, forced)));
}
