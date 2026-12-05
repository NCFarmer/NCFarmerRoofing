/*
 * Account tools for the server, for when nobody can sign in through the app (first start, or
 * every owner has forgotten their password).
 *
 *   node dist/admin.mjs list                       who has an account
 *   node dist/admin.mjs reset-password <username>  new temporary password, printed once;
 *                                                  the person picks their own at sign-in
 *
 * With Docker:  docker compose exec app node dist/admin.mjs reset-password nicholas
 */
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { openDb } from './db';
import { users } from './db/schema';
import { generateTempPassword, hashPassword } from './lib/passwords';
import { endAllSessions } from './lib/sessions';

const db = openDb(path.resolve(process.env.DATA_DIR || './data'), path.resolve(process.env.MIGRATIONS_DIR || 'db/migrations'));
const [cmd, arg] = process.argv.slice(2);

if (cmd === 'list') {
  for (const u of db.select().from(users).orderBy(asc(users.name)).all()) {
    const state = !u.active ? 'deactivated' : !u.passwordHash ? 'no password yet' : u.mustChangePassword ? 'temporary password' : 'password set';
    console.log(`${(u.username ?? '').padEnd(16)} ${u.name.padEnd(24)} ${u.role.padEnd(7)} ${state}${u.email ? `  ${u.email}` : ''}`);
  }
} else if (cmd === 'reset-password' && arg) {
  const user = db.select().from(users).where(eq(users.username, arg.trim().toLowerCase())).get();
  if (!user) {
    console.error(`No account with the username "${arg}". Run "list" to see usernames.`);
    process.exit(1);
  }
  const temp = generateTempPassword();
  db.update(users)
    .set({ passwordHash: await hashPassword(temp), mustChangePassword: true, failedLogins: 0, lockedUntil: null, active: true })
    .where(eq(users.id, user.id))
    .run();
  endAllSessions(db, user.id);
  console.log(`Temporary password for ${user.name} (username "${user.username}"): ${temp}`);
  console.log('They will choose their own password the first time they sign in.');
} else {
  console.error('Usage: admin.mjs list | reset-password <username>');
  process.exit(1);
}
db.$client.close();
