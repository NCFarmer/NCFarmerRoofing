import { asc, eq, sql } from 'drizzle-orm';
import type { DB } from '../db';
import { users } from '../db/schema';

/** A free username from a person's name: "Nicholas Falk" -> "nicholas", then "nicholas2"... */
export function suggestUsername(db: DB, name: string, exceptId?: number) {
  const base = (name.trim().split(/\s+/)[0] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? base : `${base}${i}`;
    const taken = db.select({ id: users.id }).from(users).where(eq(users.username, candidate)).get();
    if (!taken || taken.id === exceptId) return candidate;
  }
}

/** Gives every account without a username one (accounts made before sign-in existed). */
export function fillUsernames(db: DB) {
  for (const u of db.select().from(users).where(sql`${users.username} is null`).orderBy(asc(users.id)).all()) {
    db.update(users).set({ username: suggestUsername(db, u.name, u.id) }).where(eq(users.id, u.id)).run();
  }
}

