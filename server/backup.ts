/*
 * Backups (spec section 8).
 *   node dist/backup.mjs --once              make one backup now
 *   node dist/backup.mjs --daily             run forever, one backup every night (BACKUP_HOUR, default 2 = 2 AM server time)
 *   node dist/backup.mjs --restore <file>    restore a backup archive (stop the app first)
 *
 * A backup is a dated .tar.gz in BACKUP_DIR (default /backups) holding a consistent
 * SQLite snapshot (made with SQLite's online backup API, safe while the app runs)
 * and the uploads folder. Archives older than BACKUP_KEEP_DAYS (default 14) are removed.
 */
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || '/backups');
const KEEP_DAYS = Number(process.env.BACKUP_KEEP_DAYS || 14);
const HOUR = Number(process.env.BACKUP_HOUR ?? 2);

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

export async function backupOnce(): Promise<string> {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(BACKUP_DIR, '.work-'));
  try {
    const dbFile = path.join(DATA_DIR, 'crm.db');
    if (fs.existsSync(dbFile)) {
      const db = new Database(dbFile, { readonly: true, fileMustExist: true });
      await db.backup(path.join(work, 'crm.db'));
      db.close();
    }
    const uploads = path.join(DATA_DIR, 'uploads');
    fs.mkdirSync(path.join(work, 'uploads'), { recursive: true });
    if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(work, 'uploads'), { recursive: true });
    const out = path.join(BACKUP_DIR, `crm-backup-${stamp()}.tar.gz`);
    execFileSync('tar', ['-czf', `${out}.tmp`, '-C', work, '.']);
    fs.renameSync(`${out}.tmp`, out);
    prune();
    console.log(`Backup written: ${out}`);
    return out;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function prune() {
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  for (const f of fs.readdirSync(BACKUP_DIR)) {
    if (!/^crm-backup-.*\.tar\.gz$/.test(f)) continue;
    const full = path.join(BACKUP_DIR, f);
    if (fs.statSync(full).mtimeMs < cutoff) {
      fs.rmSync(full);
      console.log(`Removed old backup: ${f}`);
    }
  }
}

function restore(archive: string) {
  const file = path.resolve(archive);
  if (!fs.existsSync(file)) throw new Error(`No such file: ${file}`);
  const work = fs.mkdtempSync(path.join(path.dirname(DATA_DIR), '.restore-'));
  try {
    execFileSync('tar', ['-xzf', file, '-C', work]);
    if (!fs.existsSync(path.join(work, 'crm.db'))) throw new Error('Archive has no crm.db');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    for (const f of ['crm.db', 'crm.db-wal', 'crm.db-shm']) fs.rmSync(path.join(DATA_DIR, f), { force: true });
    fs.rmSync(path.join(DATA_DIR, 'uploads'), { recursive: true, force: true });
    fs.copyFileSync(path.join(work, 'crm.db'), path.join(DATA_DIR, 'crm.db'));
    fs.cpSync(path.join(work, 'uploads'), path.join(DATA_DIR, 'uploads'), { recursive: true });
    // Restores usually run as root; give the files back to whoever owns the data folder (the app's user).
    const { uid, gid } = fs.statSync(DATA_DIR);
    const chown = (p: string) => {
      fs.chownSync(p, uid, gid);
      if (fs.statSync(p).isDirectory()) for (const f of fs.readdirSync(p)) chown(path.join(p, f));
    };
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      chown(path.join(DATA_DIR, 'crm.db'));
      chown(path.join(DATA_DIR, 'uploads'));
    }
    console.log(`Restored ${file} into ${DATA_DIR}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function msUntilNext(hour: number) {
  const now = new Date();
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

const [mode, arg] = process.argv.slice(2);
if (mode === '--once') {
  await backupOnce();
} else if (mode === '--restore') {
  if (!arg) throw new Error('Usage: backup.mjs --restore <archive.tar.gz>');
  restore(arg);
} else if (mode === '--daily') {
  console.log(`Nightly backups at ${HOUR}:00 into ${BACKUP_DIR}, keeping ${KEEP_DAYS} days.`);
  const loop = () =>
    setTimeout(async () => {
      try {
        await backupOnce();
      } catch (err) {
        console.error('Backup failed:', err);
      }
      loop();
    }, msUntilNext(HOUR));
  loop();
} else if (mode) {
  console.error('Usage: backup.mjs --once | --daily | --restore <archive.tar.gz>');
  process.exit(1);
}
