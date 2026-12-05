import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DB } from './db';
import type { User } from './db/schema';
import { HttpError } from './lib/http';
import { COOKIE_MAX_AGE, SESSION_COOKIE, lookupSession } from './lib/sessions';
import type { Role } from '../shared/constants';

/*
 * Sign-in: every person has their own account (username or email + password).
 * This hook turns the session cookie into `request.user` on every API request;
 * routes only ever read `request.user`. Public photo share links (/api/public/*)
 * need no sign-in.
 *
 * Someone with a temporary password (new account or after a reset) can only change
 * their password or sign out until they've picked their own.
 */

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
    sessionId: number | null;
  }
}

/** Reachable without signing in. */
const OPEN_PATHS = new Set(['/api/bootstrap', '/api/login', '/api/logout', '/api/health']);
/** Reachable while a temporary password still has to be changed. */
const TEMP_PASSWORD_PATHS = new Set(['/api/bootstrap', '/api/logout', '/api/account/password', '/api/health']);

/** Secure cookies whenever the request came in over HTTPS (Caddy sets X-Forwarded-Proto). */
export function isSecure(req: FastifyRequest, forced: boolean) {
  return forced || req.protocol === 'https';
}

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string, forced: boolean) {
  reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: COOKIE_MAX_AGE, secure: isSecure(req, forced) });
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function registerAuth(app: FastifyInstance, db: DB, secureCookies: boolean) {
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);

  app.addHook('onRequest', async (req, reply) => {
    req.user = null;
    req.sessionId = null;
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/') || url.startsWith('/api/public/')) return;
    const token = req.cookies[SESSION_COOKIE];
    const found = lookupSession(db, token);
    if (found) {
      req.user = found.user;
      req.sessionId = found.sessionId;
      // Keep the cookie alive for as long as the device keeps using the app.
      if (found.renew && token) setSessionCookie(req, reply, token, secureCookies);
    }
    if (OPEN_PATHS.has(url)) return;
    if (!req.user) throw new HttpError(401, 'Please sign in.', { code: 'login_required' });
    if (req.user.mustChangePassword && !TEMP_PASSWORD_PATHS.has(url)) {
      throw new HttpError(403, 'Choose your own password first.', { code: 'password_change_required' });
    }
  });
}

/** The signed-in user (the hook above has already refused anyone else). */
export function currentUser(req: FastifyRequest): User {
  if (!req.user) throw new HttpError(401, 'Please sign in.', { code: 'login_required' });
  return req.user;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): User {
  const u = currentUser(req);
  if (!roles.includes(u.role)) throw new HttpError(403, 'You do not have permission to do that.');
  return u;
}
