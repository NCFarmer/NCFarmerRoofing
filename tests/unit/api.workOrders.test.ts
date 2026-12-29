import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { mailTransport } from '../../server/lib/mail';
import { pushTransport } from '../../server/lib/push';
import { contactBody, makeApp, OWNER, OWNER2, REP } from './helpers';
import { pdfText } from './pdf-utils';

/* Work Order Agreements: filled in from the job, signed online, saved in Files. And: owners hear when a job is scheduled. */

const MAIL = { host: 'smtp.example.com', port: 587, secure: false, user: 'info@ncfarmer.test', pass: 'x', from: 'NC Farmer Roofing <info@ncfarmer.test>' };
let t: Awaited<ReturnType<typeof makeApp>>;
let c: { id: number; jobId: number };
let rep2: number;
let crew: number;
let PNG = '';
beforeAll(async () => {
  t = await makeApp({ mail: MAIL });
  await t.as(OWNER).patch(`/api/users/${REP}`, { email: 'paxton@ncfarmer.test' });
  rep2 = (await t.as(OWNER).post('/api/users', { name: 'Rita Rep', role: 'rep' })).json.id;
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
  c = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Sam', lastName: 'Sample', email: 'sam@example.com', phone: '9195550100', street: '123 Sample St', city: 'Raleigh', state: 'NC', zip: '27610', assignedRepId: REP }))).json;
  await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { insuranceCompany: 'State Farm' }); // no claim # yet
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="170"><path d="M20 120 C 80 20, 140 160, 220 70 S 380 140, 560 50" stroke="#172a5c" stroke-width="4" fill="none"/></svg>';
  PNG = `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString('base64')}`;
});
afterAll(() => t.close());
afterEach(() => vi.restoreAllMocks());

const pub = (path: string) => t.app.inject({ method: 'GET', url: path });
const sign = (path: string, b: object) => t.app.inject({ method: 'POST', url: `${path}/sign`, payload: b, headers: { 'user-agent': 'TestPhone/1.0', 'x-forwarded-for': '203.0.113.7' } });
const pushSpy = () => vi.spyOn(pushTransport, 'send').mockResolvedValue({ statusCode: 201, body: '', headers: {} });
const phoneFor = async (userId: number, endpoint: string) =>
  expect((await t.as(userId).post('/api/push/subscribe', { endpoint, keys: { p256dh: 'BPk3', auth: 'auth-secret' } })).status).toBe(200);
const endpoints = (spy: ReturnType<typeof pushSpy>) => spy.mock.calls.map((x) => (x[0] as { endpoint: string }).endpoint).sort();

describe('work orders', () => {
  let id: number;
  let path: string;

  it('are filled in from the job, blanks left blank; owners, office and the job\'s rep only', async () => {
    expect((await t.as(rep2).post(`/api/jobs/${c.jobId}/work-orders`)).status).toBe(403);
    expect((await t.as(crew).get(`/api/jobs/${c.jobId}/work-orders`)).status).toBe(403);
    const w = (await t.as(REP).post(`/api/jobs/${c.jobId}/work-orders`)).json;
    expect(w).toMatchObject({
      status: 'draft',
      repName: 'Paxton Merriss',
      fields: { ownerName: 'Sam Sample', insuranceCompany: 'State Farm', address: '123 Sample St, Raleigh, NC 27610', phone: '(919) 555-0100', email: 'sam@example.com', policyNumber: '', claimNumber: '' },
    });
    expect(w.token).toBeUndefined();
    id = w.id;
    path = w.signPath;
    // One open work order per job.
    expect((await t.as(REP).post(`/api/jobs/${c.jobId}/work-orders`)).status).toBe(400);
    // Drafts can't be opened by the homeowner.
    expect((await pub(path)).statusCode).toBe(404);
  });

  it('can be changed, previewed and emailed with a short message; nothing is required', async () => {
    const w = (await t.as(REP).put(`/api/work-orders/${id}`, { fields: { ownerName: '', phone: '919-555-0199' } })).json;
    expect(w.fields).toMatchObject({ ownerName: '', phone: '919-555-0199', insuranceCompany: 'State Farm' });
    await t.as(REP).put(`/api/work-orders/${id}`, { fields: { ownerName: 'Sam Sample' } });
    const pdf = await t.as(REP).get(`/api/work-orders/${id}/pdf`);
    expect(pdf.raw.headers['content-type']).toBe('application/pdf');
    const text = (await pdfText(pdf.raw.rawPayload as Buffer)).replace(/\s+/g, ' ');
    expect(text).toContain('Work Order Agreement Form');
    expect(text).toContain('State Farm');
    expect(text).toContain('Deductible Responsibility');

    const send = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    expect((await t.as(REP).post(`/api/work-orders/${id}/send`, { to: 'nope' })).status).toBe(400);
    const sent = (await t.as(REP).post(`/api/work-orders/${id}/send`, { to: 'sam@example.com' })).json;
    expect(sent).toMatchObject({ status: 'sent', sentTo: 'sam@example.com' });
    const mail = send.mock.calls[0][1];
    expect(mail.subject).toBe('Your work order agreement from NC Farmer Roofing');
    expect(mail.text).toContain(path);
  });

  it('the homeowner sees it, can fill in blanks, and needs a name, signature and the box', async () => {
    const page = await pub(path);
    expect(page.body).toContain('Work Order Agreement');
    expect(page.body).toContain('State Farm');
    expect(page.body).toContain('data-field="policyNumber"');
    expect(page.body).not.toContain('data-field="insuranceCompany"');
    expect((await sign(path, { name: 'Sam Sample', signature: PNG, agree: false })).statusCode).toBe(400);
    expect((await sign(path, { name: ' ', signature: PNG, agree: true })).statusCode).toBe(400);
    expect((await sign(path, { name: 'Sam Sample', signature: 'data:image/png;base64,AAAA', agree: true })).statusCode).toBe(400);
  });

  it('once signed: saved in Files, copies emailed, owners and rep notified, the job\'s blank claim # filled in', async () => {
    const mail = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const push = pushSpy();
    await phoneFor(REP, 'https://push.example.com/paxton');
    await phoneFor(OWNER2, 'https://push.example.com/david');
    const r = await sign(path, { name: 'Sam Sample', signature: PNG, agree: true, fields: { policyNumber: 'POL-77', claimNumber: 'CLM-55', insuranceCompany: 'Hacked Co' } });
    expect(r.statusCode).toBe(200);
    const w = (await t.as(REP).get(`/api/jobs/${c.jobId}/work-orders`)).json[0];
    // Only blanks are taken from the homeowner.
    expect(w).toMatchObject({ status: 'signed', signedName: 'Sam Sample', fields: { policyNumber: 'POL-77', claimNumber: 'CLM-55', insuranceCompany: 'State Farm' } });
    const docs = (await t.as(REP).get(`/api/jobs/${c.jobId}/documents`)).json;
    expect(docs.find((d: { id: number }) => d.id === w.signedDocumentId)).toMatchObject({ type: 'signed_agreement', fileName: 'Signed Work Order - 123 Sample St.pdf' });
    const text = (await pdfText((await t.as(REP).get(`/api/work-orders/${w.id}/pdf`)).raw.rawPayload as Buffer)).replace(/\s+/g, ' ');
    expect(text).toContain('Signature Certificate');
    expect(text).toContain('203.0.113.7');
    expect(text).toContain('POL-77');
    expect(mail.mock.calls.map((x) => x[1].to).sort()).toEqual(['paxton@ncfarmer.test', 'sam@example.com']);
    expect(endpoints(push)).toEqual(['https://push.example.com/david', 'https://push.example.com/paxton']);
    const job = (await t.as(REP).get(`/api/jobs/${c.jobId}`)).json;
    expect(job).toMatchObject({ claimNumber: 'CLM-55', insuranceCompany: 'State Farm' });
    expect(JSON.stringify((await t.as(REP).get(`/api/jobs/${c.jobId}/notes`)).json)).toContain('Work order signed by Sam Sample');
    // Not twice, not changed afterwards.
    expect((await sign(path, { name: 'Sam Sample', signature: PNG, agree: true })).statusCode).toBe(400);
    expect((await t.as(REP).put(`/api/work-orders/${w.id}`, { fields: { ownerName: 'x' } })).status).toBe(400);
    expect((await pub(path)).body).toContain('Signed. Thank you!');
  });

  it('a voided work order\'s link stops working, and a new one can be made', async () => {
    const w = (await t.as(REP).post(`/api/jobs/${c.jobId}/work-orders`)).json;
    const link = (await t.as(REP).post(`/api/work-orders/${w.id}/link`)).json;
    expect(link.url).toMatch(new RegExp(`${w.signPath}$`));
    expect((await t.as(REP).post(`/api/work-orders/${w.id}/void`)).json.status).toBe('void');
    expect((await pub(w.signPath)).body).toContain('no longer active');
    expect((await sign(w.signPath, { name: 'Sam Sample', signature: PNG, agree: true })).statusCode).toBe(404);
  });
});

describe('job scheduled', () => {
  it('notifies the owners (not the one who moved it), and not on Undo of Build complete', async () => {
    const j = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Pat', lastName: 'Build', street: '9 Build Rd', assignedRepId: REP }))).json;
    const push = pushSpy();
    await phoneFor(OWNER, 'https://push.example.com/nicholas');
    await phoneFor(OWNER2, 'https://push.example.com/david');
    await t.as(REP).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' });
    await vi.waitFor(() => expect(endpoints(push)).toEqual(['https://push.example.com/david', 'https://push.example.com/nicholas']));
    const msg = JSON.parse(push.mock.calls[0][1] as string);
    expect(msg).toMatchObject({ title: 'Job scheduled: Pat Build', url: `/jobs/${j.jobId}` });
    expect(msg.body).toContain('9 Build Rd');
    expect(msg.body).toContain('moved by Paxton Merriss');

    push.mockClear();
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'build_complete' });
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' }); // Undo
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'claim_filed' });
    await t.as(OWNER).post(`/api/jobs/${j.jobId}/stage`, { stage: 'job_scheduled' }); // by an owner: only the other owner
    await vi.waitFor(() => expect(endpoints(push)).toEqual(['https://push.example.com/david']));
  });
});
