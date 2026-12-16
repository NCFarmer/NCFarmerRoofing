import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import fs from 'node:fs';
import path from 'node:path';
import * as schema from './schema';
import { DEFAULT_COMPANY, SEED_USERS, STARTER_EMAIL_TEMPLATES } from '../../shared/constants';
import { fillUsernames } from '../lib/usernames';

export type DB = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export function openDb(dataDir: string, migrationsDir: string): DB {
  fs.mkdirSync(dataDir, { recursive: true });
  const sqlite = new Database(path.join(dataDir, 'crm.db'));
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  const db = drizzle(sqlite, { schema }) as DB;
  // Migrations run automatically on start (spec section 8).
  migrate(db, { migrationsFolder: migrationsDir });
  seed(db);
  return db;
}

const LATER_TEMPLATES = ['Your workmanship warranty'];

function seed(db: DB) {
  const existing = db.select({ id: schema.users.id }).from(schema.users).limit(1).all();
  if (existing.length === 0) {
    db.insert(schema.users).values(SEED_USERS.map((u) => ({ ...u, active: true }))).run();
  }
  fillUsernames(db);
  // Starter email templates, made once (owners can change or delete them afterwards).
  const seeded = db.select().from(schema.settings).where(eq(schema.settings.key, 'emailTemplatesSeeded')).get();
  if (!seeded) {
    db.insert(schema.emailTemplates).values(STARTER_EMAIL_TEMPLATES.map((t) => ({ ...t }))).run();
    db.insert(schema.settings).values({ key: 'emailTemplatesSeeded', value: new Date().toISOString() }).run();
    for (const name of LATER_TEMPLATES) db.insert(schema.settings).values({ key: `emailTemplateAdded:${name}`, value: new Date().toISOString() }).run();
  }
  // Starter templates added after a CRM was set up: added once (not again if an owner deletes them).
  for (const name of LATER_TEMPLATES) {
    const key = `emailTemplateAdded:${name}`;
    if (db.select().from(schema.settings).where(eq(schema.settings.key, key)).get()) continue;
    const t = STARTER_EMAIL_TEMPLATES.find((x) => x.name === name)!;
    db.insert(schema.emailTemplates).values({ ...t }).run();
    db.insert(schema.settings).values({ key, value: new Date().toISOString() }).run();
  }
  // Company details for the header, reports and invoices: filled in wherever still empty.
  const saved = new Map(db.select().from(schema.settings).all().map((r) => [r.key, r.value]));
  for (const [key, value] of Object.entries(DEFAULT_COMPANY)) {
    if (!saved.get(key)) {
      db.insert(schema.settings).values({ key, value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();
    }
  }
}

export { schema };
