import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { photos } from '../../server/db/schema';
import { contactBody, makeApp, OWNER, photoForm, REP } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
let jobId: number;
let otherJobId: number;
beforeAll(async () => {
  t = await makeApp();
  jobId = (await t.as(OWNER).post('/api/contacts', contactBody())).json.jobId;
  otherJobId = (await t.as(OWNER).post('/api/contacts', contactBody())).json.jobId;
});
afterAll(() => t.close());

const upload = (file: string, fields: Record<string, string> = {}, job = jobId, user = OWNER) => t.as(user).post(`/api/jobs/${job}/photos`, photoForm(file, fields));
const onDisk = (key: string) => fs.existsSync(path.join(t.dir, 'uploads', key));

describe('photo uploads and stamps', () => {
  it('camera-roll photo uses its EXIF date and GPS', async () => {
    const res = await upload('roof-gps.jpg', { takenAt: '2020-01-01T00:00:00Z', tzOffset: '240' });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ takenAt: '2026-05-14T14:23:45.000Z', takenByName: 'Nicholas Falk', jobId, album: 'inspection' });
    expect(res.json.lat).toBeCloseTo(35.77959, 4);
    const row = t.app.ctx.db.select().from(photos).where(eq(photos.id, res.json.id)).get()!;
    expect(onDisk(row.fileKey) && onDisk(row.thumbKey) && onDisk(row.displayKey)).toBe(true);
    // The original is stored byte-for-byte.
    expect(fs.readFileSync(path.join(t.dir, 'uploads', row.fileKey)).equals(fs.readFileSync('tests/fixtures/roof-gps.jpg'))).toBe(true);
  });

  it('camera-roll photo without GPS has no location (no guess from the device)', async () => {
    const res = await upload('roof-nogps.jpg', { tzOffset: '240', lat: '35', lng: '-78' });
    expect(res.json).toMatchObject({ takenAt: '2026-06-02T20:05:00.000Z', lat: null, lng: null });
  });

  it('photo with no EXIF falls back to the file date sent by the device', async () => {
    const res = await upload('roof-plain.jpg', { takenAt: '2026-07-04T12:00:00.000Z' });
    expect(res.json).toMatchObject({ takenAt: '2026-07-04T12:00:00.000Z', lat: null, lng: null });
  });

  it('in-app camera photo uses the device clock and location', async () => {
    const res = await upload('roof-gps.jpg', { source: 'camera', takenAt: '2026-11-29T15:00:00.000Z', lat: '35.5', lng: '-78.25', album: 'build' });
    expect(res.json).toMatchObject({ takenAt: '2026-11-29T15:00:00.000Z', lat: 35.5, lng: -78.25, album: 'build', source: 'camera' });
  });

  it('records who took it as the signed-in person sending it (a device can\'t claim someone else)', async () => {
    const res = await upload('roof-plain.jpg', { takenByUserId: String(OWNER) }, jobId, REP);
    expect(res.json.takenByName).toBe('Paxton Merriss');
  });

  it('a retried upload with the same clientId is stored once', async () => {
    const a = await upload('roof-plain.jpg', { clientId: 'abc-123' });
    const b = await upload('roof-plain.jpg', { clientId: 'abc-123' });
    expect(b.json.id).toBe(a.json.id);
  });

  it('rejects files that are not images', async () => {
    const res = await upload('not-an-image.txt');
    expect(res.status).toBe(400);
  });
});

describe('mass actions, markup and downloads', () => {
  let ids: number[] = [];
  beforeAll(async () => {
    ids = [(await upload('roof-4.jpg')).json.id, (await upload('roof-5.jpg')).json.id];
  });

  it('moves, tags and copies two photos', async () => {
    expect((await t.as(OWNER).post('/api/photos/bulk', { action: 'move', ids, album: 'completion' })).status).toBe(200);
    expect((await t.as(OWNER).post('/api/photos/bulk', { action: 'tag', ids, tag: 'hail damage' })).status).toBe(200);
    const list = (await t.as(OWNER).get(`/api/jobs/${jobId}/photos`)).json.filter((p: { id: number }) => ids.includes(p.id));
    expect(list.every((p: { album: string; tags: string[] }) => p.album === 'completion' && p.tags.includes('hail damage'))).toBe(true);

    const copy = await t.as(OWNER).post('/api/photos/bulk', { action: 'copy', ids, targetJobId: otherJobId, album: 'build' });
    expect(copy.json.count).toBe(2);
    const copied = (await t.as(OWNER).get(`/api/jobs/${otherJobId}/photos`)).json;
    expect(copied).toHaveLength(2);
    const originals = list.sort((a: { id: number }, b: { id: number }) => a.id - b.id);
    for (const c of copied) {
      const o = originals.find((x: { takenAt: string }) => x.takenAt === c.takenAt);
      expect(c).toMatchObject({ album: 'build', takenByUserId: o.takenByUserId, lat: o.lat, lng: o.lng, tags: ['hail damage'] });
    }
  });

  it('zips selected originals', async () => {
    const res = await t.as(OWNER).get(`/api/photo-zip?ids=${ids.join(',')}`);
    expect(res.status).toBe(200);
    expect(res.raw.headers['content-type']).toBe('application/zip');
    expect(res.raw.rawPayload.subarray(0, 2).toString()).toBe('PK');
  });

  it('mark up saves a copy and keeps the original', async () => {
    const fd = new FormData();
    fd.append('file', new File([fs.readFileSync('tests/fixtures/roof-5.jpg')], 'm.jpg', { type: 'image/jpeg' }));
    const res = await t.as(OWNER).post(`/api/photos/${ids[0]}/markup`, fd);
    expect(res.status).toBe(200);
    expect(res.json.originalPhotoId).toBe(ids[0]);
    const orig = t.app.ctx.db.select().from(photos).where(eq(photos.id, ids[0])).get()!;
    expect(onDisk(orig.fileKey)).toBe(true);
    expect(res.json.takenAt).toBe(orig.takenAt);
  });

  it('captions and single tags', async () => {
    expect((await t.as(OWNER).patch(`/api/photos/${ids[0]}`, { caption: 'Hail hits on ridge' })).json.caption).toBe('Hail hits on ridge');
    expect((await t.as(OWNER).post(`/api/photos/${ids[0]}/tags`, { tag: 'before' })).json.tags).toContain('before');
    expect((await t.as(OWNER).del(`/api/photos/${ids[0]}/tags/before`)).json.tags).not.toContain('before');
    expect((await t.as(OWNER).post(`/api/photos/${ids[0]}/tags`, { tag: 'not-a-tag' })).status).toBe(400);
  });

  it('deletes two photos and their files', async () => {
    const rows = ids.map((id) => t.app.ctx.db.select().from(photos).where(eq(photos.id, id)).get()!);
    expect((await t.as(OWNER).post('/api/photos/bulk', { action: 'delete', ids })).json.count).toBe(2);
    expect(rows.every((r) => !onDisk(r.fileKey) && !onDisk(r.thumbKey))).toBe(true);
    expect((await t.as(OWNER).get(`/api/photos/${ids[0]}/thumb`)).status).toBe(404);
  });
});
