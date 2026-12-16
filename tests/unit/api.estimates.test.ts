import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mailTransport } from '../../server/lib/mail';
import { ESTIMATE_TEMPLATES, parseDescription } from '../../shared/estimates';
import { contactBody, makeApp, OWNER, REP } from './helpers';
import { pdfText } from './pdf-utils';
import sharp from 'sharp';

/* Estimates: made from a template, sent to the homeowner, signed online, saved back in the CRM. */

const MAIL = { host: 'smtp.example.com', port: 587, secure: false, user: 'info@ncfarmer.test', pass: 'x', from: 'NC Farmer Roofing <info@ncfarmer.test>' };
let t: Awaited<ReturnType<typeof makeApp>>;
let c: { id: number; jobId: number };
let rep2: number;
let crew: number;
beforeAll(async () => {
  t = await makeApp({ mail: MAIL });
  await t.as(OWNER).patch(`/api/users/${REP}`, { email: 'paxton@ncfarmer.test' });
  rep2 = (await t.as(OWNER).post('/api/users', { name: 'Rita Rep', role: 'rep' })).json.id;
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
  c = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Sam', lastName: 'Sample', email: 'sam@example.com', street: '123 Sample St', zip: '27610', assignedRepId: REP }))).json;
});
afterAll(() => t.close());
afterEach(() => vi.restoreAllMocks());

// A real PNG of a drawn line, like the signature pad sends.
let PNG = '';
beforeAll(async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="170"><path d="M20 120 C 80 20, 140 160, 220 70 S 380 140, 560 50" stroke="#172a5c" stroke-width="4" fill="none"/></svg>';
  PNG = `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString('base64')}`;
});
const body = (over: Record<string, unknown> = {}) => ({ name: 'Sam Sample', signature: PNG, color: 'Weathered Wood', notes: 'Please park on the street.', agree: true, ...over });
const pub = (path: string) => t.app.inject({ method: 'GET', url: path });
const sign = (path: string, b: unknown) => t.app.inject({ method: 'POST', url: `${path}/sign`, payload: b as object, headers: { 'user-agent': 'TestPhone/1.0', 'x-forwarded-for': '203.0.113.7' } });

describe('descriptions', () => {
  it('turn simple marks into paragraphs, bullets, bold and callouts', () => {
    expect(parseDescription('Intro line\nmore intro.\n\n*** FULL ***\n**Scope**:\n- **Tear-Off**: remove it\n- plain')).toEqual([
      { kind: 'p', runs: [{ text: 'Intro line more intro.', bold: false }] },
      { kind: 'callout', runs: [{ text: '*** FULL ***', bold: true }] },
      { kind: 'p', runs: [{ text: 'Scope', bold: true }, { text: ':', bold: false }] },
      { kind: 'bullet', runs: [{ text: 'Tear-Off', bold: true }, { text: ': remove it', bold: false }] },
      { kind: 'bullet', runs: [{ text: 'plain', bold: false }] },
    ]);
  });
});

describe('estimates', () => {
  let id: number;
  let path: string;

  it('start from a template, for owners, office and the job\'s rep only', async () => {
    const templates = (await t.as(REP).get('/api/estimate-templates')).json;
    expect(templates.map((x: { key: string }) => x.key)).toEqual(['landmark', 'landmark_pro', 'jd_metal']);
    expect((await t.as(rep2).post(`/api/jobs/${c.jobId}/estimates`, { template: 'landmark' })).status).toBe(403);
    expect((await t.as(crew).get(`/api/jobs/${c.jobId}/estimates`)).status).toBe(403);
    expect((await t.as(REP).post(`/api/jobs/${c.jobId}/estimates`, { template: 'nope' })).status).toBe(400);
    const e = (await t.as(REP).post(`/api/jobs/${c.jobId}/estimates`, { template: 'landmark' })).json;
    expect(e).toMatchObject({ number: 1001, status: 'draft', title: 'Architectural Shingle Roof', repName: 'Paxton Merriss', totalCents: 0 });
    expect(e.items[0].title).toBe('CertainTeed Landmark® Lifetime Architectural Shingle Roof');
    expect(e.items[0].description).toContain('Perma-Boot');
    expect(e.token).toBeUndefined();
    id = e.id;
    path = e.signPath;
    // Drafts can't be opened by the homeowner yet.
    expect((await pub(path)).statusCode).toBe(404);
    expect((await t.as(REP).post(`/api/estimates/${id}/link`)).status).toBe(400); // no price yet
  });

  it('can be changed: items, prices, color and notes', async () => {
    const items = ESTIMATE_TEMPLATES[0].items.map((i) => ({ ...i, amount: '16,480' }));
    const r = await t.as(REP).put(`/api/estimates/${id}`, { title: 'Architectural Shingle Roof', items: [...items, { title: 'Gutter guards', description: 'On all gutters.', amount: '950.50' }], notes: 'Includes 2 skylights.', color: 'Pewter' });
    expect(r.status).toBe(200);
    expect(r.json.totalCents).toBe(1648000 + 95050);
    expect((await t.as(REP).put(`/api/estimates/${id}`, { title: 'x', items: [{ title: '', amount: '1' }] })).status).toBe(400);
    expect((await t.as(REP).put(`/api/estimates/${id}`, { title: 'x', items: [{ title: 'A', amount: 'lots' }] })).status).toBe(400);
    const pdf = (await t.as(REP).get(`/api/estimates/${id}/pdf`)).raw;
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const text = (await pdfText(pdf.rawPayload as Buffer)).replace(/\s+/g, ' ');
    expect(text).toContain('Sam Sample');
    expect(text).toContain('Gutter guards');
    expect(text).toContain('$17,430.50');
    expect(text).toContain('Color: Pewter');
    expect(text).toContain('Paxton Merriss'); // signed for the company automatically
    expect(text).toContain('THREE-DAY RIGHT TO CANCEL'); // the company's terms
  });

  it('are emailed to the homeowner with a signing link', async () => {
    const send = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const r = await t.as(REP).post(`/api/estimates/${id}/send`, { to: 'sam@example.com', subject: 'Your estimate', body: 'Hi Sam,\n\nSign here: {{link}}\n\nPaxton' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: 'sent', sentTo: 'sam@example.com' });
    const mail = send.mock.calls[0][1];
    expect(mail).toMatchObject({ to: 'sam@example.com', subject: 'Your estimate', replyTo: 'paxton@ncfarmer.test' });
    expect(mail.text).toMatch(new RegExp(`Sign here: http://[^\\s]+${path}\\n`));
  });

  it('open for the homeowner without signing in, and the rep sees that it was opened', async () => {
    const page = await pub(path);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Estimate #1001');
    expect(page.body).toContain('Tear-Off &amp; Disposal');
    expect(page.body).toContain('$17,430.50');
    expect(page.body).toContain('<option selected>Pewter</option>');
    expect(page.body).toContain('Sign estimate');
    expect((await pub(`${path}/pdf`)).headers['content-type']).toBe('application/pdf');
    expect((await t.as(REP).get(`/api/estimates/${id}`)).json.viewedAt).not.toBeNull();
    expect((await pub('/api/public/estimate/not-a-real-token')).statusCode).toBe(404);
  });

  it('need a name, a drawn signature and the agreement box', async () => {
    expect((await sign(path, body({ agree: false }))).statusCode).toBe(400);
    expect((await sign(path, body({ signature: 'data:image/png;base64,AAAA' }))).statusCode).toBe(400);
    expect((await sign(path, body({ name: ' ' }))).statusCode).toBe(400);
    expect((await sign(path, body({ color: 'Neon Pink' }))).statusCode).toBe(400);
  });

  it('once signed: the signed copy is saved in Files, emailed to both sides, and noted on the job', async () => {
    const send = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const r = await sign(path, body());
    expect(r.statusCode).toBe(200);
    const e = (await t.as(REP).get(`/api/estimates/${id}`)).json;
    expect(e).toMatchObject({ status: 'signed', signedName: 'Sam Sample', color: 'Weathered Wood' });
    expect(e.notes).toContain('From the homeowner: Please park on the street.');
    const docs = (await t.as(REP).get(`/api/jobs/${c.jobId}/documents`)).json;
    const signed = docs.find((d: { id: number }) => d.id === e.signedDocumentId);
    expect(signed).toMatchObject({ type: 'signed_agreement', fileName: 'Signed Estimate 1001 - 123 Sample St.pdf' });
    // The signed PDF: the signature certificate, with who, when and from where.
    const text = (await pdfText((await t.as(REP).get(`/api/estimates/${id}/pdf`)).raw.rawPayload as Buffer)).replace(/\s+/g, ' ');
    expect(text).toContain('Signature Certificate');
    expect(text).toContain('203.0.113.7');
    expect(text).toContain('TestPhone/1.0');
    expect(text).toContain('Color: Weathered Wood');
    // Copies: the homeowner and the rep.
    expect(send.mock.calls.map((x) => x[1].to).sort()).toEqual(['paxton@ncfarmer.test', 'sam@example.com']);
    expect(send.mock.calls.every((x) => x[1].attachments?.[0].contentType === 'application/pdf')).toBe(true);
    const notes = JSON.stringify((await t.as(REP).get(`/api/jobs/${c.jobId}/notes`)).json);
    expect(notes).toContain('Estimate #1001 signed by Sam Sample');
    // The job's stage isn't changed.
    expect((await t.as(REP).get(`/api/jobs/${c.jobId}`)).json.stage).toBe('new_lead');
  });

  it('can\'t be signed twice, changed, voided or deleted once signed', async () => {
    expect((await sign(path, body())).statusCode).toBe(400);
    expect((await t.as(REP).put(`/api/estimates/${id}`, { title: 'x', items: [{ title: 'A', amount: '1' }] })).status).toBe(400);
    expect((await t.as(REP).post(`/api/estimates/${id}/void`)).status).toBe(400);
    expect((await t.as(REP).del(`/api/estimates/${id}`)).status).toBe(400);
    expect((await pub(path)).body).toContain('Signed. Thank you!');
  });

  it('a voided estimate\'s link stops working', async () => {
    const e = (await t.as(REP).post(`/api/jobs/${c.jobId}/estimates`, { template: 'jd_metal' })).json;
    expect(e.number).toBe(1002);
    await t.as(REP).put(`/api/estimates/${e.id}`, { title: 'Metal Roof', items: [{ title: 'Standing Seam Metal Roof', description: 'x', amount: '21932.12' }] });
    const link = (await t.as(REP).post(`/api/estimates/${e.id}/link`)).json;
    expect(link.url).toMatch(new RegExp(`${e.signPath}$`));
    expect(link.status).toBe('sent');
    expect((await t.as(REP).post(`/api/estimates/${e.id}/void`)).json.status).toBe('void');
    expect((await pub(e.signPath)).body).toContain('no longer active');
    expect((await sign(e.signPath, body({ color: '' }))).statusCode).toBe(404);
  });
});
