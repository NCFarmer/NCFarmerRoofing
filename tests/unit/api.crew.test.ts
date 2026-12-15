import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactBody, makeApp, OWNER, photoForm, REP } from './helpers';
import { pushTransport } from '../../server/lib/push';

/*
 * Crew logins: two tabs (Builds, Needs attention). They see only their builds (Job scheduled or
 * Build complete, on their crew or with no crew picked yet) and open problems for them.
 */

let t: Awaited<ReturnType<typeof makeApp>>;
let crew: number;
let crew2: number;
const realSend = pushTransport.send;

beforeAll(async () => {
  pushTransport.send = (async () => ({ statusCode: 201, body: '', headers: {} })) as typeof pushTransport.send;
  t = await makeApp();
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
  crew2 = (await t.as(OWNER).post('/api/users', { name: 'Cody Crew', role: 'crew' })).json.id;
});
afterAll(async () => {
  pushTransport.send = realSend;
  await t.close();
});

async function job(over: Record<string, unknown> = {}) {
  return (await t.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: REP, ...over }))).json as { id: number; jobId: number };
}

describe('Builds', () => {
  it('lists Job scheduled jobs for this crew (or no crew yet), soonest first; others are refused', async () => {
    const later = await job({ firstName: 'Later', street: '2 Later Ln' });
    const sooner = await job({ firstName: 'Sooner', street: '1 Sooner St' });
    const theirs = await job({ firstName: 'Other', street: '3 Other Ave' });
    const lead = await job({ firstName: 'Lead' });
    for (const j of [later, sooner, theirs]) await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' });
    await t.as(OWNER).put(`/api/jobs/${later.jobId}`, { buildDate: '2027-01-20', crewUserIds: [crew] });
    await t.as(OWNER).put(`/api/jobs/${sooner.jobId}`, { buildDate: '2027-01-10' }); // no crew picked: any crew
    await t.as(OWNER).put(`/api/jobs/${theirs.jobId}`, { buildDate: '2027-01-05', crewUserIds: [crew2] });

    const b = (await t.as(crew).get('/api/crew/builds')).json;
    expect(b.toBuild.map((x: { id: number }) => x.id)).toEqual([sooner.jobId, later.jobId]);
    expect(b.toBuild[0]).toMatchObject({ homeownerName: expect.stringContaining('Sooner'), phone: expect.any(String), buildDate: '2027-01-10' });
    expect((await t.as(crew).get(`/api/jobs/${theirs.jobId}`)).status).toBe(403);
    expect((await t.as(crew).get(`/api/jobs/${lead.jobId}`)).status).toBe(403);
    expect((await t.as(crew).get(`/api/jobs/${lead.jobId}/photos`)).status).toBe(403);
    expect((await t.as(REP).get('/api/crew/builds')).status).toBe(403);
  });

  it('shows the homeowner phone, but no insurance or money details', async () => {
    const j = await job({ firstName: 'Phoebe', phone: '919-555-0101', email: 'p@example.com' });
    await t.as(OWNER).put(`/api/jobs/${j.jobId}`, { insuranceCompany: 'State Farm', claimNumber: 'CLM-9', totalValue: '15000' });
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' });
    const d = (await t.as(crew).get(`/api/jobs/${j.jobId}`)).json;
    expect(d.contact.phone).toContain('555');
    expect(d).toMatchObject({ insuranceCompany: null, claimNumber: null, totalValueCents: null, soldAt: null, history: [], crewBuild: true });
    expect(d.contact.email).toBeNull();
    expect(JSON.stringify(d)).not.toContain('State Farm');
  });

  it('crew mark a build complete (and can take it back), but move nothing else', async () => {
    const j = await job();
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' });
    const done = await t.as(crew).post(`/api/jobs/${j.jobId}/stage`, { stage: 'build_complete' });
    expect(done.status).toBe(200);
    expect(done.json.stage).toBe('build_complete');
    expect(done.json.totalValueCents).toBeNull();
    const b = (await t.as(crew).get('/api/crew/builds')).json;
    expect(b.completed.map((x: { id: number }) => x.id)).toContain(j.jobId);
    expect(b.toBuild.map((x: { id: number }) => x.id)).not.toContain(j.jobId);
    expect((await t.as(crew).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' })).status).toBe(200);
    expect((await t.as(crew).post(`/api/jobs/${j.jobId}/stage`, { stage: 'paid_in_full' })).status).toBe(403);
    // Once the office moves it on, it's out of the crew's view.
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'completion_docs_sent' });
    expect((await t.as(crew).get(`/api/jobs/${j.jobId}`)).status).toBe(403);
    expect((await t.as(crew).post(`/api/jobs/${j.jobId}/stage`, { stage: 'build_complete' })).status).toBe(403);
  });

  it('crew add photos to their builds', async () => {
    const j = await job();
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' });
    const p = await t.as(crew).post(`/api/jobs/${j.jobId}/photos`, photoForm('roof-5.jpg', { source: 'camera', album: 'build' }));
    expect(p.status).toBe(200);
    expect((await t.as(crew).get(`/api/photos/${p.json.id}/thumb`)).status).toBe(200);
  });
});

describe('Needs attention', () => {
  it('owners, office and the rep report problems; crew can\'t', async () => {
    const j = await job();
    expect((await t.as(crew).post(`/api/jobs/${j.jobId}/issues`, { kind: 'leak', description: 'x' })).status).toBe(403);
    expect((await t.as(REP).post(`/api/jobs/${j.jobId}/issues`, { kind: 'leak', description: '' })).status).toBe(400);
    expect((await t.as(REP).post(`/api/jobs/${j.jobId}/issues`, { kind: 'flood', description: 'x' })).status).toBe(400);
    expect((await t.as(REP).post(`/api/jobs/${j.jobId}/issues`, { kind: 'leak', description: 'x', assignedToId: REP })).status).toBe(400);
  });

  it('crew see open problems for them on any job (even paid ones), fix them, and the office is told', async () => {
    const paid = await job({ firstName: 'Paula', street: '8 Drip Rd' });
    await t.as(OWNER).post(`/api/jobs/${paid.jobId}/stage`, { stage: 'paid_in_full' });
    expect((await t.as(crew).get(`/api/jobs/${paid.jobId}`)).status).toBe(403);

    const leak = await t.as(REP).post(`/api/jobs/${paid.jobId}/issues`, { kind: 'leak', description: 'Water stain in the back bedroom ceiling' });
    expect(leak.status).toBe(200);
    expect(leak.json).toMatchObject({ status: 'open', kindLabel: 'Leak', assignedToId: null, address: expect.stringContaining('8 Drip Rd') });
    const forOther = (await t.as(OWNER).post(`/api/jobs/${paid.jobId}/issues`, { kind: 'install_error', description: 'Drip edge missing', assignedToId: crew2 })).json;

    // The job stays Paid in full; the board card shows the open problems.
    const card = (await t.as(OWNER).get('/api/jobs')).json.find((x: { id: number }) => x.id === paid.jobId);
    expect(card).toMatchObject({ stage: 'paid_in_full', openIssues: 2 });

    const mine = (await t.as(crew).get('/api/issues')).json;
    expect(mine.map((i: { id: number }) => i.id)).toContain(leak.json.id);
    expect(mine.map((i: { id: number }) => i.id)).not.toContain(forOther.id);
    expect((await t.as(crew).get(`/api/jobs/${paid.jobId}`)).status).toBe(200);
    expect((await t.as(crew).post(`/api/issues/${forOther.id}/fix`, {})).status).toBe(403);

    const fixed = await t.as(crew).post(`/api/issues/${leak.json.id}/fix`, { note: 'Resealed the pipe boot' });
    expect(fixed.json).toMatchObject({ status: 'fixed', fixNote: 'Resealed the pipe boot', fixedByName: 'Carl Crew' });
    const notes = JSON.stringify((await t.as(OWNER).get(`/api/jobs/${paid.jobId}/notes`)).json);
    expect(notes).toContain('Needs attention (Leak): Water stain in the back bedroom ceiling');
    expect(notes).toContain('What was done: Resealed the pipe boot');
    expect((await t.as(crew).get('/api/issues')).json.map((i: { id: number }) => i.id)).not.toContain(leak.json.id);
    expect((await t.as(OWNER).get('/api/issues?status=fixed')).json.map((i: { id: number }) => i.id)).toContain(leak.json.id);
    // Fixed and nothing else open for this crew: the job is out of their view again.
    expect((await t.as(crew).get(`/api/jobs/${paid.jobId}`)).status).toBe(403);
  });

  it('reps see problems on their own jobs only; the office reopens or deletes', async () => {
    const rep2 = (await t.as(OWNER).post('/api/users', { name: 'Rita Rep', role: 'rep' })).json.id;
    const j = await job();
    const i = (await t.as(OWNER).post(`/api/jobs/${j.jobId}/issues`, { kind: 'other', description: 'Gutter loose' })).json;
    expect((await t.as(REP).get('/api/issues')).json.map((x: { id: number }) => x.id)).toContain(i.id);
    expect((await t.as(rep2).get('/api/issues')).json.map((x: { id: number }) => x.id)).not.toContain(i.id);
    await t.as(OWNER).post(`/api/issues/${i.id}/fix`, {});
    expect((await t.as(OWNER).post(`/api/issues/${i.id}/reopen`)).json.status).toBe('open');
    expect((await t.as(crew).del(`/api/issues/${i.id}`)).status).toBe(403);
    expect((await t.as(OWNER).del(`/api/issues/${i.id}`)).status).toBe(200);
  });
});

describe('the job remembers its crew', () => {
  it('shows who installed it on the contact and the job, notes every crew change, and sends new problems to that crew', async () => {
    const j = await job({ firstName: 'Ivy' });
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' });
    await t.as(OWNER).put(`/api/jobs/${j.jobId}`, { crewUserIds: [crew2] });
    await t.as(OWNER).put(`/api/jobs/${j.jobId}`, { buildDate: '2027-03-01', crewUserIds: [crew2] }); // same crew: no second note
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'paid_in_full' });

    const contact = (await t.as(OWNER).get(`/api/contacts/${j.id}`)).json;
    expect(contact.properties[0].jobs[0].crewNames).toEqual(['Cody Crew']);
    expect((await t.as(OWNER).get(`/api/jobs/${j.jobId}`)).json.crewNames).toEqual(['Cody Crew']);
    const notes = (await t.as(OWNER).get(`/api/jobs/${j.jobId}/notes`)).json.map((n: { body: string }) => n.body);
    expect(notes.filter((b: string) => b === 'Crew: Cody Crew.')).toHaveLength(1);

    // A leak later: it goes to the crew that built it, unless someone else is picked.
    const leak = (await t.as(REP).post(`/api/jobs/${j.jobId}/issues`, { kind: 'leak', description: 'Leak over the garage' })).json;
    expect(leak).toMatchObject({ assignedToId: crew2, assignedToName: 'Cody Crew' });
    const other = (await t.as(REP).post(`/api/jobs/${j.jobId}/issues`, { kind: 'other', description: 'x', assignedToId: crew })).json;
    expect(other.assignedToId).toBe(crew);
    const any = (await t.as(REP).post(`/api/jobs/${j.jobId}/issues`, { kind: 'other', description: 'y', assignedToId: null })).json;
    expect(any.assignedToId).toBeNull();

    await t.as(OWNER).put(`/api/jobs/${j.jobId}`, { crewUserIds: [] });
    expect((await t.as(OWNER).get(`/api/jobs/${j.jobId}/notes`)).json[0].body).toBe('Crew removed from this job.');
  });
});
