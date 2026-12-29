import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pdfImageCount, pdfText } from './pdf-utils';
import { contactBody, makeApp, OWNER, photoForm } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

describe('photo report', () => {
  it('builds a PDF with the header, chosen photos and captions, and saves it to Files as Other', async () => {
    await t.as(OWNER).put('/api/settings', { companyName: 'NC Farmer Roofing', companyAddress: '1 Main St, Raleigh, NC 27601' });
    const logo = new FormData();
    logo.append('file', new File([fs.readFileSync('tests/fixtures/logo.png')], 'logo.png', { type: 'image/png' }));
    expect((await t.as(OWNER).post('/api/settings/logo', logo)).status).toBe(200);

    const c = await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Reba', lastName: 'Stone', street: '44 Quarry Rd', city: 'Apex', zip: '27502' }));
    const jobId = c.json.jobId;
    await t.as(OWNER).put(`/api/jobs/${jobId}`, { claimNumber: 'CLM-778899' });
    const a = (await t.as(OWNER).post(`/api/jobs/${jobId}/photos`, photoForm('roof-gps.jpg'))).json.id;
    const b = (await t.as(OWNER).post(`/api/jobs/${jobId}/photos`, photoForm('roof-4.jpg'))).json.id;
    await t.as(OWNER).post(`/api/jobs/${jobId}/photos`, photoForm('roof-5.jpg')); // not chosen

    const res = await t.as(OWNER).post(`/api/jobs/${jobId}/report`, { items: [{ photoId: a, caption: 'Hail bruising on north slope' }, { photoId: b, caption: 'Cracked vent boot' }], tzOffset: 240 });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ type: 'other', mimeType: 'application/pdf' });

    const docs = (await t.as(OWNER).get(`/api/jobs/${jobId}/documents`)).json;
    expect(docs.map((d: { id: number }) => d.id)).toContain(res.json.id);
    const file = await t.as(OWNER).get(`/api/documents/${res.json.id}/file`);
    const buf = file.raw.rawPayload;
    const text = await pdfText(buf);
    for (const s of ['NC Farmer Roofing', '1 Main St, Raleigh, NC 27601', 'Reba Stone', '44 Quarry Rd, Apex, NC 27502', 'CLM-778899', 'Hail bruising on north slope', 'Cracked vent boot', '35.77959, -78.63818']) {
      expect(text).toContain(s);
    }
    expect(text).toMatch(/Date:\s+\w+ \d{1,2}, \d{4}/);
    // Newest first: roof-4 (taken just now) comes before roof-gps (taken in May), even though it was picked second.
    expect(text.indexOf('Cracked vent boot')).toBeLessThan(text.indexOf('Hail bruising on north slope'));
    // Two chosen photos + the logo.
    expect(await pdfImageCount(buf)).toBe(3);
  });

  it('rejects photos from another job', async () => {
    const j1 = (await t.as(OWNER).post('/api/contacts', contactBody())).json.jobId;
    const j2 = (await t.as(OWNER).post('/api/contacts', contactBody())).json.jobId;
    const p = (await t.as(OWNER).post(`/api/jobs/${j2}/photos`, photoForm('roof-4.jpg'))).json.id;
    expect((await t.as(OWNER).post(`/api/jobs/${j1}/report`, { items: [{ photoId: p }] })).status).toBe(400);
  });
});

describe('share links', () => {
  it('opens without a user or password, limits to the selection, and stops when turned off', async () => {
    const jobId = (await t.as(OWNER).post('/api/contacts', contactBody())).json.jobId;
    const p1 = (await t.as(OWNER).post(`/api/jobs/${jobId}/photos`, photoForm('roof-4.jpg'))).json.id;
    const p2 = (await t.as(OWNER).post(`/api/jobs/${jobId}/photos`, photoForm('roof-5.jpg'))).json.id;

    const all = (await t.as(OWNER).post(`/api/jobs/${jobId}/share-links`, {})).json;
    expect((await t.as(null).get(`/api/public/share/${all.token}`)).json.photos).toHaveLength(2);

    const some = (await t.as(OWNER).post(`/api/jobs/${jobId}/share-links`, { photoIds: [p2] })).json;
    const gallery = await t.as(null).get(`/api/public/share/${some.token}`);
    expect(gallery.json.photos.map((p: { id: number }) => p.id)).toEqual([p2]);
    expect((await t.as(null).get(`/api/public/share/${some.token}/photos/${p2}/thumb`)).status).toBe(200);
    expect((await t.as(null).get(`/api/public/share/${some.token}/photos/${p1}/thumb`)).status).toBe(404);

    await t.as(OWNER).post(`/api/share-links/${some.id}/deactivate`);
    const off = await t.as(null).get(`/api/public/share/${some.token}`);
    expect(off.json).toEqual({ status: 'inactive', message: 'This link is no longer active.' });
    expect((await t.as(null).get(`/api/public/share/${some.token}/photos/${p2}/display`)).status).toBe(410);
    expect((await t.as(null).get('/api/public/share/does-not-exist')).json.status).toBe('not_found');
    // The other link is unaffected.
    expect((await t.as(null).get(`/api/public/share/${all.token}`)).json.status).toBe('active');
  });
});
