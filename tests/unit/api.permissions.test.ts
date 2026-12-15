import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactBody, makeApp, OWNER, photoForm, REP } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
let office: number;
let crew: number;
let rep2: number;
let ownJob: number;
let ownContact: number;
let otherJob: number;
let otherContact: number;

beforeAll(async () => {
  t = await makeApp();
  office = (await t.as(OWNER).post('/api/users', { name: 'Olive Office', role: 'office' })).json.id;
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
  rep2 = (await t.as(OWNER).post('/api/users', { name: 'Rita Rep', role: 'rep' })).json.id;
  const a = (await t.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: REP }))).json;
  const b = (await t.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: rep2 }))).json;
  ownJob = a.jobId;
  ownContact = a.id;
  otherJob = b.jobId;
  otherContact = b.id;
});
afterAll(() => t.close());

describe('not signed in', () => {
  it('API calls ask the device to sign in', async () => {
    const res = await t.as(null).get('/api/contacts');
    expect(res.status).toBe(401);
    expect(res.json.code).toBe('login_required');
  });
  it('deactivated users can no longer act', async () => {
    const temp = (await t.as(OWNER).post('/api/users', { name: 'Temp', role: 'office' })).json.id;
    await t.as(OWNER).patch(`/api/users/${temp}`, { active: false });
    expect((await t.as(temp).get('/api/contacts')).status).toBe(401);
    expect((await t.as(OWNER).get('/api/users')).json.find((u: { id: number }) => u.id === temp).active).toBe(false);
  });
});

describe('owner', () => {
  it('has settings, users, feed and import', async () => {
    expect((await t.as(OWNER).get('/api/feed')).status).toBe(200);
    expect((await t.as(OWNER).put('/api/settings', { companyName: 'NC Farmer Roofing' })).status).toBe(200);
    expect((await t.as(OWNER).post('/api/import/preview', { csv: 'a,b\n1,2' })).status).toBe(200);
  });
  it('cannot remove the last owner', async () => {
    const solo = await import('./helpers').then((h) => h.makeApp());
    await solo.as(OWNER).patch('/api/users/2', { active: false });
    expect((await solo.as(OWNER).patch('/api/users/1', { role: 'rep' })).status).toBe(400);
    await solo.close();
  });
});

describe('sales rep', () => {
  it('sees own leads by default and every contact in All contacts', async () => {
    const mine = (await t.as(REP).get('/api/contacts')).json.map((c: { id: number }) => c.id);
    expect(mine).toContain(ownContact);
    expect(mine).not.toContain(otherContact);
    const all = (await t.as(REP).get('/api/contacts?scope=all')).json.map((c: { id: number }) => c.id);
    expect(all).toEqual(expect.arrayContaining([ownContact, otherContact]));
    expect((await t.as(REP).get(`/api/contacts/${otherContact}`)).status).toBe(200);
  });
  it('sees only their own jobs on the board, but every house on the map; owners see every job', async () => {
    const board = (await t.as(REP).get('/api/jobs')).json.map((j: { id: number }) => j.id);
    expect(board).toContain(ownJob);
    expect(board).not.toContain(otherJob);
    const map = (await t.as(REP).get('/api/map')).json.flatMap((h: { jobs: { id: number }[] }) => h.jobs.map((j) => j.id));
    expect(map).toEqual(expect.arrayContaining([ownJob, otherJob]));
    const owner = (await t.as(OWNER).get('/api/jobs')).json.map((j: { id: number }) => j.id);
    expect(owner).toEqual(expect.arrayContaining([ownJob, otherJob]));
  });
  it('moves and edits only own leads', async () => {
    expect((await t.as(REP).post(`/api/jobs/${ownJob}/stage`, { stage: 'claim_filed' })).status).toBe(200);
    expect((await t.as(REP).post(`/api/jobs/${otherJob}/stage`, { stage: 'claim_filed' })).status).toBe(403);
    expect((await t.as(REP).put(`/api/jobs/${otherJob}`, { claimNumber: 'x' })).status).toBe(403);
    expect((await t.as(REP).put(`/api/contacts/${otherContact}`, contactBody())).status).toBe(403);
    expect((await t.as(REP).post(`/api/contacts/${otherContact}/archive`)).status).toBe(403);
  });
  it('adds photos only to own jobs but can view all', async () => {
    expect((await t.as(REP).post(`/api/jobs/${ownJob}/photos`, photoForm('roof-4.jpg'))).status).toBe(200);
    expect((await t.as(REP).post(`/api/jobs/${otherJob}/photos`, photoForm('roof-4.jpg'))).status).toBe(403);
    expect((await t.as(REP).get(`/api/jobs/${otherJob}/photos`)).status).toBe(200);
  });
  it('cannot edit or delete anything on another rep\'s contact or job, but can on their own', async () => {
    // Set up as the owner: an extra job, a photo, a file and a share link on the other rep's lead.
    const extra = (await t.as(OWNER).post(`/api/properties/${(await t.as(OWNER).get(`/api/contacts/${otherContact}`)).json.properties[0].id}/jobs`)).json.jobId;
    const photo = (await t.as(OWNER).post(`/api/jobs/${otherJob}/photos`, photoForm('roof-4.jpg'))).json.id;
    const fd = new FormData();
    fd.append('type', 'permit');
    fd.append('file', new File([fs.readFileSync('tests/fixtures/sample.pdf')], 'p.pdf', { type: 'application/pdf' }));
    const doc = (await t.as(OWNER).post(`/api/jobs/${otherJob}/documents`, fd)).json.id;
    const link = (await t.as(OWNER).post(`/api/jobs/${otherJob}/share-links`, {})).json.id;
    const propertyId = (await t.as(OWNER).get(`/api/contacts/${otherContact}`)).json.properties[0].id;

    const rep = t.as(REP);
    const denied = [
      await rep.put(`/api/contacts/${otherContact}`, contactBody({ assignedRepId: REP })),
      await rep.post(`/api/contacts/${otherContact}/archive`),
      await rep.post(`/api/contacts/${otherContact}/properties`, { street: '1 X St', city: 'Cary', state: 'NC', zip: '27513' }),
      await rep.put(`/api/properties/${propertyId}`, { street: '1 X St', city: 'Cary', state: 'NC', zip: '27513' }),
      await rep.post(`/api/properties/${propertyId}/jobs`),
      await rep.put(`/api/jobs/${otherJob}`, { totalValue: '1' }),
      await rep.post(`/api/jobs/${otherJob}/stage`, { stage: 'claim_filed' }),
      await rep.del(`/api/jobs/${extra}`),
      await rep.patch(`/api/photos/${photo}`, { caption: 'x' }),
      await rep.del(`/api/photos/${photo}`),
      await rep.post('/api/photos/bulk', { action: 'delete', ids: [photo] }),
      await rep.patch(`/api/documents/${doc}`, { fileName: 'x' }),
      await rep.del(`/api/documents/${doc}`),
      await rep.post(`/api/share-links/${link}/deactivate`),
      await rep.post(`/api/jobs/${otherJob}/report`, { items: [{ photoId: photo }] }),
    ];
    expect(denied.map((r) => r.status)).toEqual(denied.map(() => 403));
    // Nothing changed.
    expect((await t.as(OWNER).get(`/api/contacts/${otherContact}`)).json.archived).toBe(false);
    expect((await t.as(OWNER).get(`/api/jobs/${extra}`)).status).toBe(200);
    expect((await t.as(OWNER).get(`/api/jobs/${otherJob}/photos`)).json.some((p: { id: number }) => p.id === photo)).toBe(true);

    // Their own lead: allowed.
    const ownExtra = (await rep.post(`/api/properties/${(await rep.get(`/api/contacts/${ownContact}`)).json.properties[0].id}/jobs`)).json.jobId;
    expect((await rep.put(`/api/jobs/${ownExtra}`, { totalValue: '9000' })).status).toBe(200);
    expect((await rep.del(`/api/jobs/${ownExtra}`)).status).toBe(200);
    expect((await rep.put(`/api/contacts/${ownContact}`, contactBody({ assignedRepId: REP }))).status).toBe(200);
  });

  it('has no settings, users, feed or import', async () => {
    expect((await t.as(REP).get('/api/feed')).status).toBe(403);
    expect((await t.as(REP).put('/api/settings', { companyName: 'X' })).status).toBe(403);
    expect((await t.as(REP).post('/api/users', { name: 'X', role: 'owner' })).status).toBe(403);
    expect((await t.as(REP).patch(`/api/users/${REP}`, { role: 'owner' })).status).toBe(403);
    expect((await t.as(REP).post('/api/import/preview', { csv: 'a\n1' })).status).toBe(403);
  });
});

describe('office', () => {
  it('sees and edits everything, moves any lead, uploads documents', async () => {
    expect((await t.as(office).post(`/api/jobs/${otherJob}/stage`, { stage: 'scope_received' })).status).toBe(200);
    expect((await t.as(office).put(`/api/contacts/${otherContact}`, contactBody({ assignedRepId: rep2 }))).status).toBe(200);
    const fd = new FormData();
    fd.append('type', 'insurance_scope');
    fd.append('file', new File([fs.readFileSync('tests/fixtures/sample.pdf')], 'scope.pdf', { type: 'application/pdf' }));
    expect((await t.as(office).post(`/api/jobs/${otherJob}/documents`, fd)).status).toBe(200);
  });
  it('has no settings or feed', async () => {
    expect((await t.as(office).get('/api/feed')).status).toBe(403);
    expect((await t.as(office).put('/api/settings', { companyName: 'X' })).status).toBe(403);
  });
});

describe('crew', () => {
  it('has no board, contacts or map; opens only builds, read-only', async () => {
    expect((await t.as(crew).get('/api/jobs')).status).toBe(403);
    expect((await t.as(crew).get('/api/contacts')).status).toBe(403);
    expect((await t.as(crew).get(`/api/jobs/${ownJob}`)).status).toBe(403);
    await t.as(OWNER).post(`/api/jobs/${ownJob}/stage`, { stage: 'job_scheduled' });
    expect((await t.as(crew).get(`/api/jobs/${ownJob}`)).json.permissions).toMatchObject({ edit: false, uploadPhoto: true, manageDocuments: false });
    expect((await t.as(crew).post(`/api/jobs/${ownJob}/stage`, { stage: 'new_lead' })).status).toBe(403);
    expect((await t.as(crew).put(`/api/jobs/${ownJob}`, { claimNumber: 'x' })).status).toBe(403);
    expect((await t.as(crew).post('/api/contacts', contactBody())).status).toBe(403);
  });
  it('takes and uploads photos on their builds, deletes only their own', async () => {
    expect((await t.as(crew).post(`/api/jobs/${otherJob}/photos`, photoForm('roof-5.jpg', { source: 'camera' }))).status).toBe(403);
    await t.as(OWNER).post(`/api/jobs/${otherJob}/stage`, { stage: 'job_scheduled' });
    const mine = await t.as(crew).post(`/api/jobs/${otherJob}/photos`, photoForm('roof-5.jpg', { source: 'camera' }));
    expect(mine.status).toBe(200);
    const theirs = (await t.as(OWNER).post(`/api/jobs/${otherJob}/photos`, photoForm('roof-5.jpg'))).json.id;
    expect((await t.as(crew).del(`/api/photos/${theirs}`)).status).toBe(403);
    expect((await t.as(crew).del(`/api/photos/${mine.json.id}`)).status).toBe(200);
  });
  it('cannot upload documents or see settings', async () => {
    const fd = new FormData();
    fd.append('type', 'other');
    fd.append('file', new File([fs.readFileSync('tests/fixtures/sample.pdf')], 's.pdf', { type: 'application/pdf' }));
    expect((await t.as(crew).post(`/api/jobs/${ownJob}/documents`, fd)).status).toBe(403);
    expect((await t.as(crew).get('/api/feed')).status).toBe(403);
  });
});
