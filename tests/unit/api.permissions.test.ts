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

describe('no user picked', () => {
  it('API calls ask the device to pick a user', async () => {
    const res = await t.as(null).get('/api/contacts');
    expect(res.status).toBe(401);
    expect(res.json.code).toBe('user_required');
  });
  it('deactivated users can no longer act', async () => {
    const temp = (await t.as(OWNER).post('/api/users', { name: 'Temp', role: 'office' })).json.id;
    await t.as(OWNER).patch(`/api/users/${temp}`, { active: false });
    expect((await t.as(temp).get('/api/contacts')).status).toBe(401);
    expect((await t.as(null).get('/api/users/active')).json.some((u: { id: number }) => u.id === temp)).toBe(false);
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
  it('sees all jobs read-only', async () => {
    expect((await t.as(crew).get('/api/jobs')).json.length).toBeGreaterThanOrEqual(2);
    expect((await t.as(crew).get(`/api/jobs/${ownJob}`)).json.permissions).toMatchObject({ edit: false, uploadPhoto: true, manageDocuments: false });
    expect((await t.as(crew).post(`/api/jobs/${ownJob}/stage`, { stage: 'new_lead' })).status).toBe(403);
    expect((await t.as(crew).put(`/api/jobs/${ownJob}`, { claimNumber: 'x' })).status).toBe(403);
    expect((await t.as(crew).post('/api/contacts', contactBody())).status).toBe(403);
  });
  it('takes and uploads photos on any job, deletes only their own', async () => {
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

describe('site password', () => {
  it('blocks the API until the shared password is entered; share links skip it', async () => {
    const s = await import('./helpers').then((h) => h.makeApp({ sitePassword: 'hail-2026' }));
    expect((await s.as(OWNER).get('/api/contacts')).status).toBe(401);
    expect((await s.as(null).get('/api/bootstrap')).json.needSitePassword).toBe(true);
    expect((await s.as(null).post('/api/site-login', { password: 'wrong' })).status).toBe(401);
    const ok = await s.as(null).post('/api/site-login', { password: 'hail-2026' });
    const cookie = String(ok.raw.headers['set-cookie']).split(';')[0];
    expect((await s.as(OWNER).raw(OWNER, 'GET', '/api/contacts', undefined, { cookie })).status).toBe(200);
    // Public share routes are reachable without the password.
    expect((await s.as(null).get('/api/public/share/missing')).json.status).toBe('not_found');
    await s.close();
  });
});
