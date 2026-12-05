/*
 * Backups (spec section 8).
 *   node dist/backup.mjs --once                      make one backup now
 *   node dist/backup.mjs --daily                     run forever: one backup every night (BACKUP_HOUR, default 2 AM)
 *   node dist/backup.mjs --restore <database file>   restore (stop the app first)
 *
 * Layout of BACKUP_DIR (default /backups):
 *   database/crm-2026-12-02_0200.db.gz   one consistent SQLite snapshot per night (taken with SQLite's
 *                                        online backup, safe while the app runs); the last
 *                                        BACKUP_KEEP_DAYS days (default 14) are kept
 *   uploads/                             every photo and document ever uploaded, copied once
 *
 * Photos and documents never change after upload (each has its own random file name), so
 * they are copied into uploads/ once instead of again every night. Files later deleted in
 * the app stay in the backup, so any of the 14 database snapshots can be restored with
 * all of its photos. This keeps backups to roughly one extra copy of the photos, not 14.
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

export interface BackupOptions {
  dataDir: string;
  backupDir: string;
  keepDays: number;
}

const env = (): BackupOptions => ({
  dataDir: path.resolve(process.env.DATA_DIR || './data'),
  backupDir: path.resolve(process.env.BACKUP_DIR || '/backups'),
  keepDays: Number(process.env.BACKUP_KEEP_DAYS || 14),
});

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Copies files that aren't in `to` yet (or whose size differs). Never deletes. Returns how many were copied. */
function mirror(from: string, to: string): number {
  if (!fs.existsSync(from)) return 0;
  let copied = 0;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copied += mirror(src, dst);
    } else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
      if (fs.existsSync(dst) && fs.statSync(dst).size === fs.statSync(src).size) continue;
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(src, `${dst}.tmp`);
      fs.renameSync(`${dst}.tmp`, dst);
      copied++;
    }
  }
  return copied;
}

export async function backupOnce(o: BackupOptions = env()): Promise<string> {
  const dbDir = path.join(o.backupDir, 'database');
  fs.mkdirSync(dbDir, { recursive: true });
  // Photos first: a database snapshot must never point at a photo the backup doesn't have yet.
  const copied = mirror(path.join(o.dataDir, 'uploads'), path.join(o.backupDir, 'uploads'));
  const out = path.join(dbDir, `crm-${stamp()}.db.gz`);
  const tmp = path.join(dbDir, `.snapshot-${process.pid}.db`);
  try {
    const db = new Database(path.join(o.dataDir, 'crm.db'), { readonly: true, fileMustExist: true });
    await db.backup(tmp);
    db.close();
    await pipeline(fs.createReadStream(tmp), zlib.createGzip(), fs.createWriteStream(`${out}.tmp`));
    fs.renameSync(`${out}.tmp`, out);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  prune(dbDir, o.keepDays);
  console.log(`Backup written: ${out} (${copied} new photo/document file${copied === 1 ? '' : 's'} copied)`);
  return out;
}

function prune(dbDir: string, keepDays: number) {
  const cutoff = Date.now() - keepDays * 86_400_000;
  const snapshots = fs.readdirSync(dbDir).filter((f) => /^crm-.*\.db\.gz$/.test(f)).sort();
  for (const f of snapshots.slice(0, -1)) {
    // The newest snapshot is always kept, however old.
    const full = path.join(dbDir, f);
    if (fs.statSync(full).mtimeMs < cutoff) {
      fs.rmSync(full);
      console.log(`Removed old database snapshot: ${f}`);
    }
  }
}

export async function restore(snapshot: string, o: BackupOptions = env()) {
  const file = path.resolve(snapshot);
  if (!fs.existsSync(file)) throw new Error(`No such file: ${file}`);
  if (!file.endsWith('.db.gz')) throw new Error('Choose a database snapshot (database/crm-....db.gz).');
  fs.mkdirSync(o.dataDir, { recursive: true });
  const tmp = path.join(o.dataDir, `.restore-${process.pid}.db`);
  await pipeline(fs.createReadStream(file), zlib.createGunzip(), fs.createWriteStream(tmp));
  const check = new Database(tmp, { readonly: true });
  check.prepare('select count(*) from users').get(); // fails here if the snapshot isn't a CRM database
  check.close();
  for (const f of ['crm.db', 'crm.db-wal', 'crm.db-shm']) fs.rmSync(path.join(o.dataDir, f), { force: true });
  fs.renameSync(tmp, path.join(o.dataDir, 'crm.db'));
  // The backup's uploads folder holds every file any snapshot can refer to.
  const uploads = path.join(o.dataDir, 'uploads');
  mirror(path.join(path.dirname(path.dirname(file)), 'uploads'), uploads);

  // Restores usually run as root; give the files back to whoever owns the data folder (the app's user).
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    const { uid, gid } = fs.statSync(o.dataDir);
    const chown = (p: string) => {
      fs.chownSync(p, uid, gid);
      if (fs.statSync(p).isDirectory()) for (const f of fs.readdirSync(p)) chown(path.join(p, f));
    };
    chown(path.join(o.dataDir, 'crm.db'));
    if (fs.existsSync(uploads)) chown(uploads);
  }
  console.log(`Restored ${file} into ${o.dataDir}`);
}

function msUntilNext(hour: number) {
  const now = new Date();
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

async function main() {
  const [mode, arg] = process.argv.slice(2);
  if (mode === '--once') {
    await backupOnce();
  } else if (mode === '--restore') {
    if (!arg) throw new Error('Usage: backup.mjs --restore <backups/database/crm-....db.gz>');
    await restore(arg);
  } else if (mode === '--daily') {
    const hour = Number(process.env.BACKUP_HOUR ?? 2);
    const o = env();
    console.log(`Nightly backups at ${hour}:00 into ${o.backupDir}, keeping ${o.keepDays} days of database snapshots.`);
    const loop = () =>
      setTimeout(async () => {
        try {
          await backupOnce();
        } catch (err) {
          console.error('Backup failed:', err);
        }
        loop();
      }, msUntilNext(hour));
    loop();
  } else {
    console.error('Usage: backup.mjs --once | --daily | --restore <backups/database/crm-....db.gz>');
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
