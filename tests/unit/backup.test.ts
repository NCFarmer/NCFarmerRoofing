import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { backupOnce, restore } from '../../server/backup';
import { contactBody, makeApp, OWNER, photoForm } from './helpers';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-backup-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const files = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)])) : [];

describe('backups', () => {
  it('copies each photo once, keeps one database snapshot per run, and restores', async () => {
    const t = await makeApp();
    const backupDir = path.join(tmp, 'backups');
    const o = { dataDir: t.dir, backupDir, keepDays: 14 };
    const c = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Kept' }))).json;
    await t.as(OWNER).post(`/api/jobs/${c.jobId}/photos`, photoForm('roof-4.jpg'));

    const first = await backupOnce(o);
    const uploads = files(path.join(backupDir, 'uploads'));
    expect(uploads).toHaveLength(3); // original, thumbnail, screen copy
    const mtimes = uploads.map((f) => fs.statSync(f).mtimeMs);

    await new Promise((r) => setTimeout(r, 1100)); // snapshot names are per second
    await t.as(OWNER).post(`/api/jobs/${c.jobId}/photos`, photoForm('roof-5.jpg'));
    await backupOnce(o);
    const after = files(path.join(backupDir, 'uploads'));
    expect(after).toHaveLength(6);
    // Files already in the backup were not copied again.
    expect(uploads.map((f) => fs.statSync(f).mtimeMs)).toEqual(mtimes);
    expect(fs.readdirSync(path.join(backupDir, 'database')).filter((f) => f.endsWith('.db.gz'))).toHaveLength(2);
    await t.close();

    // Restore the first snapshot into an empty folder: its contact and photo come back.
    const restored = path.join(tmp, 'restored');
    await restore(first, { ...o, dataDir: restored });
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(path.join(restored, 'crm.db'), { readonly: true });
    expect(db.prepare('select first_name from contacts').all()).toEqual([{ first_name: 'Kept' }]);
    const photo = db.prepare('select file_key from photos').get() as { file_key: string };
    db.close();
    expect(fs.existsSync(path.join(restored, 'uploads', photo.file_key))).toBe(true);
  });

  it('refuses a file that is not a database snapshot', async () => {
    const bad = path.join(tmp, 'nope.db.gz');
    fs.writeFileSync(bad, 'x');
    await expect(restore(bad, { dataDir: path.join(tmp, 'x'), backupDir: tmp, keepDays: 14 })).rejects.toThrow();
    await expect(restore(path.join(tmp, 'missing.db.gz'), { dataDir: path.join(tmp, 'x'), backupDir: tmp, keepDays: 14 })).rejects.toThrow(/No such file/);
  });
});
