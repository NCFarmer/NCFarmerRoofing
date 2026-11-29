import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import fs from 'node:fs';
import path from 'node:path';
import * as schema from './schema';
import { DEFAULT_COMPANY_NAME, SEED_USERS } from '../../shared/constants';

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

function seed(db: DB) {
  const existing = db.select({ id: schema.users.id }).from(schema.users).limit(1).all();
  if (existing.length === 0) {
    db.insert(schema.users).values(SEED_USERS.map((u) => ({ ...u, active: true }))).run();
  }
  const company = db.select().from(schema.settings).all();
  if (!company.some((s) => s.key === 'companyName')) {
    db.insert(schema.settings).values({ key: 'companyName', value: DEFAULT_COMPANY_NAME }).run();
  }
}

export { schema };
