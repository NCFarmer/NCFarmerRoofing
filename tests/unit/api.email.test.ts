import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mailTransport, toHtml } from '../../server/lib/mail';
import { fillTemplate } from '../../server/lib/mergeFields';
import { openDb } from '../../server/db';
import { emailTemplates } from '../../server/db/schema';
import { STARTER_EMAIL_TEMPLATES } from '../../shared/constants';
import { contactBody, makeApp, OWNER, REP } from './helpers';

const MAIL = { host: 'smtp.example.com', port: 587, secure: false, user: 'info@ncfarmer.test', pass: 'x', from: 'NC Farmer Roofing <info@ncfarmer.test>' };
let t: Awaited<ReturnType<typeof makeApp>>;
let crew: number;
let rep2: number;
let c: { id: number; jobId: number };
beforeAll(async () => {
  t = await makeApp({ mail: MAIL });
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
  rep2 = (await t.as(OWNER).post('/api/users', { name: 'Rita Rep', role: 'rep' })).json.id;
  await t.as(OWNER).patch(`/api/users/${REP}`, { email: 'paxton@ncfarmer.test' });
  c = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Bob', lastName: 'Smith', email: 'bob@example.com', street: '6100 Beale Loop', zip: '27616', assignedRepId: REP }))).json;
  await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { insuranceCompany: 'State Farm', claimNumber: 'SF-1', inspectionDate: '2026-06-02T13:30:00.000Z', buildDate: '2026-07-01' });
});
afterAll(() => t.close());
afterEach(() => vi.restoreAllMocks());

const templateId = async (name: string) => (await t.as(REP).get('/api/email-templates')).json.find((x: { name: string }) => x.name === name).id;

describe('templates', () => {
  it('start with the ready-made templates (including the three NC Farmer Roofing emails), made only once', async () => {
    const names = (await t.as(REP).get('/api/email-templates')).json.map((x: { name: string }) => x.name);
    expect(names.sort()).toEqual(STARTER_EMAIL_TEMPLATES.map((x) => x.name).sort());
    // Deleting them all doesn't bring them back on the next start.
    const t2 = await makeApp();
    for (const x of (await t2.as(OWNER).get('/api/email-templates')).json) await t2.as(OWNER).del(`/api/email-templates/${x.id}`);
    const again = openDb(t2.dir, path.resolve('db/migrations'));
    expect(again.select().from(emailTemplates).all()).toHaveLength(0);
    again.$client.close();
    await t2.close();
  });

  it('only owners write them; crew can\'t use them', async () => {
    const tpl = { name: 'Storm check', subject: 'Hi {{first_name}}', body: 'Storm near {{city}}.' };
    expect((await t.as(REP).post('/api/email-templates', tpl)).status).toBe(403);
    expect((await t.as(crew).get('/api/email-templates')).status).toBe(403);
    const made = (await t.as(OWNER).post('/api/email-templates', tpl)).json;
    expect((await t.as(OWNER).put(`/api/email-templates/${made.id}`, { ...tpl, name: 'Storm check-in' })).json.name).toBe('Storm check-in');
    expect((await t.as(OWNER).post('/api/email-templates', { name: 'x', subject: '', body: 'y' })).status).toBe(400);
    expect((await t.as(OWNER).del(`/api/email-templates/${made.id}`)).status).toBe(200);
  });

  it('fill in the customer and job details, and say which ones are empty', async () => {
    const r = (await t.as(REP).post(`/api/jobs/${c.jobId}/email/fill`, { templateId: await templateId('Inspection scheduled') })).json;
    expect(r.to).toBe('bob@example.com');
    expect(r.subject).toBe('Your roof inspection with NC Farmer Roofing');
    expect(r.body).toContain('Hi Bob,');
    expect(r.body).toContain('6100 Beale Loop, Raleigh, NC 27616');
    expect(r.body).toContain('Tuesday, June 2 at 9:30 AM'); // TZ is America/New_York in tests
    expect(r.body).toContain('(919) 691-5444');
    expect(r.body).toContain('Paxton Merriss'); // the sender
    expect(r.missing).toEqual([]);
    const adj = (await t.as(REP).post(`/api/jobs/${c.jobId}/email/fill`, { templateId: await templateId('Adjuster meeting confirmation') })).json;
    expect(adj.missing.sort()).toEqual(['Adjuster meeting date and time', 'Adjuster name']);
    expect(adj.body).toContain('claim SF-1 with State Farm');
    const build = (await t.as(REP).post(`/api/jobs/${c.jobId}/email/fill`, { templateId: await templateId('Work scheduled') })).json;
    expect(build.body).toContain('Wednesday, July 1');
  });

  it('leave unknown {{placeholders}} visible', () => {
    expect(fillTemplate('Hi {{first_name}} {{frist_name}}', { first_name: 'Bob' })).toEqual({ text: 'Hi Bob {{frist_name}}', missing: [] });
  });
});

describe('sending', () => {
  it('from the CRM: through the company mailbox, replies to the sender, and kept in history', async () => {
    const spy = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const res = await t.as(REP).post(`/api/jobs/${c.jobId}/email/send`, { to: 'bob@example.com', subject: 'Hello Bob', body: 'See https://example.com/x\nThanks', via: 'crm', templateName: 'Following up' });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    const [config, mail] = spy.mock.calls[0];
    expect(config.from).toBe('NC Farmer Roofing <info@ncfarmer.test>');
    expect(mail).toMatchObject({ to: 'bob@example.com', subject: 'Hello Bob', text: 'See https://example.com/x\nThanks', replyTo: 'paxton@ncfarmer.test' });
    expect(toHtml('a <b>\nhttps://x.test/y')).toContain('a &lt;b&gt;<br><a href="https://x.test/y">https://x.test/y</a>');
    const history = (await t.as(REP).get(`/api/contacts/${c.id}/emails`)).json;
    expect(history[0]).toMatchObject({ subject: 'Hello Bob', via: 'crm', toAddress: 'bob@example.com', templateName: 'Following up', sentByName: 'Paxton Merriss' });
  });

  it('a mailbox error sends nothing, logs nothing, and says so', async () => {
    vi.spyOn(mailTransport, 'send').mockRejectedValue(new Error('535 Authentication failed'));
    const before = (await t.as(REP).get(`/api/contacts/${c.id}/emails`)).json.length;
    const res = await t.as(REP).post(`/api/jobs/${c.jobId}/email/send`, { to: 'bob@example.com', subject: 'x', body: 'y', via: 'crm' });
    expect(res.status).toBe(502);
    expect(res.json.message).toMatch(/535 Authentication failed.*Nothing was sent/);
    expect((await t.as(REP).get(`/api/contacts/${c.id}/emails`)).json.length).toBe(before);
  });

  it('opened in Outlook/Gmail or copied: recorded, nothing sent by the CRM', async () => {
    const spy = vi.spyOn(mailTransport, 'send');
    for (const via of ['outlook365', 'gmail', 'copy']) {
      expect((await t.as(REP).post(`/api/jobs/${c.jobId}/email/send`, { to: 'bob@example.com', subject: `Via ${via}`, body: 'Hi', via })).status).toBe(200);
    }
    expect(spy).not.toHaveBeenCalled();
    const vias = (await t.as(OWNER).get(`/api/contacts/${c.id}/emails`)).json.map((e: { via: string }) => e.via);
    expect(vias.slice(0, 3)).toEqual(['copy', 'gmail', 'outlook365']);
    expect((await t.as(REP).post(`/api/jobs/${c.jobId}/email/send`, { to: 'nope', subject: 'x', body: 'y', via: 'gmail' })).status).toBe(400);
  });

  it('only owners, office and the assigned rep can email this homeowner or see the history', async () => {
    for (const who of [crew, rep2]) {
      expect((await t.as(who).post(`/api/jobs/${c.jobId}/email/send`, { to: 'bob@example.com', subject: 'x', body: 'y', via: 'gmail' })).status).toBe(403);
      expect((await t.as(who).get(`/api/contacts/${c.id}/emails`)).status).toBe(403);
    }
  });

  it('without a mailbox set up, "send from the CRM" is refused and the app is told it is off', async () => {
    const plain = await makeApp();
    const cc = (await plain.as(OWNER).post('/api/contacts', contactBody())).json;
    const res = await plain.as(OWNER).post(`/api/jobs/${cc.jobId}/email/send`, { to: 'bob@example.com', subject: 'x', body: 'y', via: 'crm' });
    expect(res.json.code).toBe('mail_not_configured');
    expect((await plain.as(OWNER).get('/api/bootstrap')).json.mailFrom).toBeNull();
    expect((await t.as(OWNER).get('/api/bootstrap')).json.mailFrom).toBe('NC Farmer Roofing <info@ncfarmer.test>');
    await plain.close();
  });

  it('invoices sent from the CRM have the PDF attached instead of a link', async () => {
    const spy = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const inv = (await t.as(REP).post(`/api/jobs/${c.jobId}/invoices`)).json;
    await t.as(REP).put(`/api/invoices/${inv.id}`, { issuedOn: '2026-12-04', items: [{ key: 'roof_repair', amount: '900' }] });
    const res = await t.as(REP).post(`/api/invoices/${inv.id}/send`, { via: 'crm', to: 'bob@example.com' });
    expect(res.status).toBe(200);
    const mail = spy.mock.calls[0][1];
    expect(mail.subject).toBe(`Invoice #${inv.number} from NC Farmer Roofing - 6100 Beale Loop`);
    expect(mail.text).toContain('Your invoice is attached as a PDF.');
    expect(mail.text).not.toContain('{{LINK}}');
    expect(mail.attachments?.[0]).toMatchObject({ filename: `Invoice ${inv.number} - 6100 Beale Loop.pdf`, contentType: 'application/pdf' });
    expect(mail.attachments![0].content.subarray(0, 5).toString()).toBe('%PDF-');
    const history = (await t.as(REP).get(`/api/contacts/${c.id}/emails`)).json;
    expect(history[0]).toMatchObject({ via: 'crm', attachment: `Invoice ${inv.number} - 6100 Beale Loop.pdf` });
    expect((await t.as(REP).get(`/api/invoices/${inv.id}`)).json.sentVia).toBe('crm');
  });

  it('an invoice can be sent with a template as its message (Final invoice and Google review)', async () => {
    const spy = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const inv = (await t.as(REP).post(`/api/jobs/${c.jobId}/invoices`)).json;
    await t.as(REP).put(`/api/invoices/${inv.id}`, { issuedOn: '2026-12-04', items: [{ key: 'roof_replacement', amount: '15000' }] });
    const tid = await templateId('Final invoice and Google review');
    await t.as(REP).post(`/api/invoices/${inv.id}/send`, { via: 'crm', to: 'bob@example.com', templateId: tid });
    const mail = spy.mock.calls[0][1];
    expect(mail.subject).toBe('Your final invoice from NC Farmer Roofing');
    expect(mail.text.startsWith('Hey Bob!')).toBe(true);
    expect(mail.text).toContain('Attached is your final invoice for your records.');
    expect(mail.text).toContain('https://g.page/r/CbNNOpmRDmDuEAE/review');
    expect(mail.attachments).toHaveLength(1);
    // Opened in Outlook instead: same message, with the invoice link added (it can't be attached).
    const r = (await t.as(REP).post(`/api/invoices/${inv.id}/send`, { via: 'outlook365', to: 'bob@example.com', templateId: tid })).json;
    expect(r.email.subject).toBe('Your final invoice from NC Farmer Roofing');
    expect(r.email.body).toMatch(/Hey Bob![\s\S]*Your invoice \(PDF\):\n\{\{LINK\}\}$/);
    const history = (await t.as(REP).get(`/api/contacts/${c.id}/emails`)).json;
    expect(history[0]).toMatchObject({ via: 'outlook365', templateName: 'Final invoice and Google review' });
    expect(history[0].body).toMatch(/Your invoice \(PDF\):\nhttp:\/\/.+\/api\/public\/invoice\/[\w-]+\.pdf$/);
  });

  it('the welcome and follow-up templates greet the homeowner by first name', async () => {
    for (const name of ['Welcome and next steps', 'Following up']) {
      const r = (await t.as(REP).post(`/api/jobs/${c.jobId}/email/fill`, { templateId: await templateId(name) })).json;
      expect(r.body.startsWith('Hey Bob!')).toBe(true);
      expect(r.body).toContain('CertainTeed ShingleMaster Certified Contractor');
      expect(r.missing).toEqual([]);
    }
  });
});
