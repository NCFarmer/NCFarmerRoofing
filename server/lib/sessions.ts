import crypto from 'node:crypto';
import { and, eq, ne } from 'drizzle-orm';
import type { DB } from '../db';
import { sessions, users, type User } from '../db/schema';

/*
 * Signed-in devices. The browser keeps a random 256-bit token in an httpOnly cookie;
 * the database keeps only its SHA-256, so a copy of the database can't be used to sign in.
 * Sessions don't expire on their own (people stay signed in until they sign out); they end
 * on sign out, "sign out everywhere", a password reset, or when the account is deactivated.
 */

export const SESSION_COOKIE = 'sid';
/** Browsers cap cookie lifetimes at 400 days, so the cookie is renewed whenever the app is used. */
export const COOKIE_MAX_AGE = 60 * 60 * 24 * 400;
const TOUCH_EVERY_MS = 24 * 60 * 60 * 1000;

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export function createSession(db: DB, userId: number, userAgent?: string | null): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date().toISOString();
  db.insert(sessions)
    .values({ userId, tokenHash: hash(token), lastSeenAt: now, userAgent: userAgent?.slice(0, 300) ?? null })
    .run();
  return token;
}

/** The active user for a session token, and whether the cookie is due to be renewed. */
export function lookupSession(db: DB, token: string | undefined): { user: User; sessionId: number; renew: boolean } | null {
  if (!token || token.length > 100) return null;
  const row = db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, hash(token)), eq(users.active, true)))
    .get();
  if (!row) return null;
  const renew = Date.now() - Date.parse(row.session.lastSeenAt) > TOUCH_EVERY_MS;
  if (renew) db.update(sessions).set({ lastSeenAt: new Date().toISOString() }).where(eq(sessions.id, row.session.id)).run();
  return { user: row.user, sessionId: row.session.id, renew };
}

export function endSession(db: DB, sessionId: number) {
  db.delete(sessions).where(eq(sessions.id, sessionId)).run();
}

/** Signs a person out on every device (optionally keeping the one they're using). */
export function endAllSessions(db: DB, userId: number, exceptSessionId?: number) {
  const where = exceptSessionId ? and(eq(sessions.userId, userId), ne(sessions.id, exceptSessionId)) : eq(sessions.userId, userId);
  return db.delete(sessions).where(where).run().changes;
}

export function countSessions(db: DB, userId: number) {
  return db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)).all().length;
}
