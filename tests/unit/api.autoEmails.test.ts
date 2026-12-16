import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { mailTransport } from '../../server/lib/mail';
import { autoEmails } from '../../server/db/schema';
import { autoEmailTiming, sendDueAutoEmails } from '../../server/routes/autoEmails';
import { contactBody, makeApp, OWNER, REP } from './helpers';
import { pdfText } from './pdf-utils';
import { fillTemplate } from '../../server/lib/mergeFields';

/* Automatic emails when a job changes stage (Settings → Email sending). */

let t: Awaited<ReturnType<typeof makeApp>>;
let other: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp(); // no mailbox in .env: it's connected from Settings
  other = await makeApp();
  await t.as(OWNER).patch(`/api/users/${REP}`, { email: 'paxton@ncfarmer.test' });
});
afterAll(async () => {
  await t.close();
  await other.close();
});
afterEach(() => {
  vi.restoreAllMocks();
  autoEmailTiming.delayMs = 5 * 60_000;
});

const tplId = async (name: string) => (await t.as(OWNER).get('/api/settings/email-sending')).json.templates.find((x: { name: string }) => x.name === name).id;
const later = () => new Date(Date.now() + 10 * 60_000);
const newJob = async (over: Record<string, unknown> = {}) =>
  (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Bob', lastName: 'Smith', email: 'bob@example.com', assignedRepId: REP, ...over }))).json as { id: number; jobId: number };
const move = (jobId: number, stage: string) => t.as(OWNER).post(`/api/jobs/${jobId}/stage`, { stage });
const rows = (jobId: number) => t.app.ctx.db.select().from(autoEmails).where(eq(autoEmails.jobId, jobId)).all();
const connect = async () => {
  vi.spyOn(mailTransport, 'verify').mockResolvedValue(undefined);
  return t.as(OWNER).put('/api/settings/mailbox', { email: 'Info@NCFarmer.test', password: 'secret-pass', name: 'NC Farmer Roofing' });
};

describe('the company mailbox', () => {
  it('is set up by owners only, checked with the mail server first, and the password never comes back', async () => {
    expect((await t.as(REP).get('/api/settings/email-sending')).status).toBe(403);
    expect((await t.as(REP).put('/api/settings/mailbox', { email: 'a@b.co', password: 'x' })).status).toBe(403);
    expect((await t.as(OWNER).get('/api/settings/email-sending')).json.mailbox.connected).toBe(false);
    expect((await t.as(OWNER).get('/api/email/status')).json).toMatchObject({ canSend: false });

    vi.spyOn(mailTransport, 'verify').mockRejectedValue(new Error('535 Authentication failed'));
    const bad = await t.as(OWNER).put('/api/settings/mailbox', { email: 'info@ncfarmer.test', password: 'wrong' });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.json)).toContain('535 Authentication failed');
    expect((await t.as(OWNER).get('/api/settings/email-sending')).json.mailbox.connected).toBe(false);
    expect((await t.as(OWNER).put('/api/settings/mailbox', { email: 'not an email', password: 'x' })).status).toBe(400);
    vi.restoreAllMocks();

    const verify = vi.spyOn(mailTransport, 'verify').mockResolvedValue(undefined);
    const ok = await t.as(OWNER).put('/api/settings/mailbox', { email: 'Info@NCFarmer.test', password: 'secret-pass', name: 'NC Farmer Roofing' });
    expect(ok.status).toBe(200);
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.ionos.com', port: 587, user: 'info@ncfarmer.test', pass: 'secret-pass' }));
    expect(ok.json.mailbox).toMatchObject({ connected: true, email: 'info@ncfarmer.test', from: '"NC Farmer Roofing" <info@ncfarmer.test>', fromServer: false });
    expect(JSON.stringify(ok.json)).not.toContain('secret-pass');
    expect(JSON.stringify((await t.as(OWNER).get('/api/settings')).json)).not.toContain('secret-pass');
    // "Send from the CRM" now works too.
    expect((await t.as(REP).get('/api/email/status')).json).toMatchObject({ canSend: true });
  });

  it('can be disconnected', async () => {
    expect((await t.as(OWNER).del('/api/settings/mailbox')).json.mailbox.connected).toBe(false);
    expect((await t.as(REP).get('/api/email/status')).json).toMatchObject({ canSend: false });
    expect((await connect()).json.mailbox.connected).toBe(true);
  });
});

describe('automatic emails', () => {
  it('are off for every stage until an owner picks a template', async () => {
    const s = (await t.as(OWNER).get('/api/settings/email-sending')).json;
    expect(s.stages.map((x: { stage: string }) => x.stage)).not.toContain('new_lead');
    expect(s.stages.every((x: { templateId: number | null }) => x.templateId === null)).toBe(true);
    const c = await newJob();
    await move(c.jobId, 'agreement_signed');
    expect(rows(c.jobId)).toHaveLength(0);
    expect((await t.as(REP).put('/api/settings/stage-emails', { stage: 'agreement_signed', templateId: 1 })).status).toBe(403);
    expect((await t.as(OWNER).put('/api/settings/stage-emails', { stage: 'nope', templateId: 1 })).status).toBe(400);
    expect((await t.as(OWNER).put('/api/settings/stage-emails', { stage: 'agreement_signed', templateId: 99999 })).status).toBe(400);
  });

  it('go out after the wait, signed by the rep, once per job and stage, and are kept in the history', async () => {
    const welcome = await tplId('Welcome and next steps');
    const r = await t.as(OWNER).put('/api/settings/stage-emails', { stage: 'agreement_signed', templateId: welcome });
    expect(r.json.stages.find((x: { stage: string }) => x.stage === 'agreement_signed').templateId).toBe(welcome);
    const send = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);

    const c = await newJob({ firstName: 'Alma' });
    await move(c.jobId, 'agreement_signed');
    expect(rows(c.jobId)).toMatchObject([{ stage: 'agreement_signed', status: 'pending', templateId: welcome }]);
    // Not before the wait is over.
    expect(await sendDueAutoEmails(t.app.ctx)).toEqual([]);
    expect(send).not.toHaveBeenCalled();

    const done = await sendDueAutoEmails(t.app.ctx, later());
    expect(done).toMatchObject([{ status: 'sent' }]);
    expect(send).toHaveBeenCalledTimes(1);
    const [config, mail] = send.mock.calls[0];
    expect(config).toMatchObject({ host: 'smtp.ionos.com', user: 'info@ncfarmer.test', from: '"NC Farmer Roofing" <info@ncfarmer.test>' });
    expect(mail).toMatchObject({ to: 'bob@example.com', replyTo: 'paxton@ncfarmer.test' });
    expect(mail.text).toContain('Hey Alma!');

    const detail = (await t.as(REP).get(`/api/contacts/${c.id}/emails`)).json;
    expect(JSON.stringify(detail)).toContain('"via":"auto"');
    const notes = (await t.as(REP).get(`/api/jobs/${c.jobId}/notes`)).json;
    expect(JSON.stringify(notes)).toContain('Automatic email sent to bob@example.com');

    // Moving back and forward again doesn't send it twice.
    await move(c.jobId, 'new_lead');
    await move(c.jobId, 'agreement_signed');
    expect(rows(c.jobId)).toHaveLength(1);
    expect(await sendDueAutoEmails(t.app.ctx, later())).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);

    const recent = (await t.as(OWNER).get('/api/settings/email-sending')).json.recent;
    expect(recent[0]).toMatchObject({ jobId: c.jobId, status: 'sent', stageLabel: 'Agreement signed' });
    expect(recent[0].where).toContain('Alma Smith');
  });

  it("aren't sent when the job moved on during the wait (a mistaken move sends nothing)", async () => {
    const send = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const c = await newJob();
    await move(c.jobId, 'agreement_signed');
    await move(c.jobId, 'new_lead');
    expect(await sendDueAutoEmails(t.app.ctx, later())).toMatchObject([{ status: 'skipped' }]);
    expect(send).not.toHaveBeenCalled();
  });

  it('try again when the job moves into the stage again after one was not sent', async () => {
    const send = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const c = await newJob({ email: '' });
    await move(c.jobId, 'agreement_signed');
    expect(await sendDueAutoEmails(t.app.ctx, later())).toMatchObject([{ status: 'skipped' }]);
    // The email address gets filled in, and the job is moved back and forward again.
    expect((await t.as(OWNER).put(`/api/contacts/${c.id}`, contactBody({ firstName: 'Bob', lastName: 'Smith', email: 'fixed@example.com', assignedRepId: REP }))).status).toBe(200);
    await move(c.jobId, 'new_lead');
    await move(c.jobId, 'agreement_signed');
    expect(rows(c.jobId)).toMatchObject([{ status: 'pending', detail: null }]);
    expect(await sendDueAutoEmails(t.app.ctx, later())).toMatchObject([{ status: 'sent' }]);
    expect(send.mock.calls[0][1].to).toBe('fixed@example.com');
    // Sent: never again.
    await move(c.jobId, 'new_lead');
    await move(c.jobId, 'agreement_signed');
    expect(rows(c.jobId)).toMatchObject([{ status: 'sent' }]);
  });

  it('skip homeowners with no email, and empty merge fields, with a note on the job', async () => {
    const send = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const noEmail = await newJob({ email: '' });
    await move(noEmail.jobId, 'agreement_signed');
    expect(await sendDueAutoEmails(t.app.ctx, later())).toMatchObject([{ status: 'skipped' }]);
    expect(JSON.stringify((await t.as(REP).get(`/api/jobs/${noEmail.jobId}/notes`)).json)).toContain('no email address on file');

    // The adjuster email needs the adjuster's name and meeting time.
    await t.as(OWNER).put('/api/settings/stage-emails', { stage: 'adjuster_meeting_scheduled', templateId: await tplId('Adjuster meeting confirmation') });
    const c = await newJob();
    await move(c.jobId, 'adjuster_meeting_scheduled');
    const [r] = await sendDueAutoEmails(t.app.ctx, later());
    expect(r.status).toBe('skipped');
    expect(r.detail).toContain('Adjuster name');
    expect(send).not.toHaveBeenCalled();
  });

  it('record a failure from the mail server', async () => {
    vi.spyOn(mailTransport, 'send').mockRejectedValue(new Error('421 Try again later'));
    const c = await newJob();
    await move(c.jobId, 'agreement_signed');
    expect(await sendDueAutoEmails(t.app.ctx, later())).toMatchObject([{ status: 'failed' }]);
    expect(JSON.stringify((await t.as(REP).get(`/api/jobs/${c.jobId}/notes`)).json)).toContain('FAILED');
  });

  it("aren't queued while the mailbox is disconnected, or by another CRM in the same process", async () => {
    await t.as(OWNER).del('/api/settings/mailbox');
    const c = await newJob();
    await move(c.jobId, 'agreement_signed');
    expect(rows(c.jobId)).toHaveLength(0);
    await connect();

    // A move in a different app's database doesn't touch this one.
    const o = (await other.as(OWNER).post('/api/contacts', contactBody({ email: 'x@example.com' }))).json;
    await other.as(OWNER).post(`/api/jobs/${o.jobId}/stage`, { stage: 'agreement_signed' });
    expect(other.app.ctx.db.select().from(autoEmails).all()).toHaveLength(0);
  });

  it('can be turned off again', async () => {
    const r = await t.as(OWNER).put('/api/settings/stage-emails', { stage: 'agreement_signed', templateId: null });
    expect(r.json.stages.find((x: { stage: string }) => x.stage === 'agreement_signed').templateId).toBeNull();
    autoEmailTiming.delayMs = 0;
    const c = await newJob();
    await move(c.jobId, 'agreement_signed');
    expect(rows(c.jobId)).toHaveLength(0);
  });
});

describe('email sections', () => {
  it('{{#field}}…{{/field}} keeps the text only when the field has a value', () => {
    const tpl = 'Hi.\n{{#certainteed}}Register at CertainTeed.\n{{/certainteed}}Bye {{first_name}}.';
    expect(fillTemplate(tpl, { certainteed: 'yes', first_name: 'Al' }).text).toBe('Hi.\nRegister at CertainTeed.\nBye Al.');
    expect(fillTemplate(tpl, { certainteed: '', first_name: 'Al' })).toEqual({ text: 'Hi.\nBye Al.', missing: [] });
  });
});

describe('the warranty certificate', () => {
  const pdfOf = async (jobId: number, as = OWNER) => {
    const res = (await t.as(as).get(`/api/jobs/${jobId}/warranty.pdf`)).raw;
    return { status: res.statusCode, type: String(res.headers['content-type']), body: res.rawPayload as Buffer };
  };

  it('is filled in for the job and signed, for owners, office and the job\'s rep', async () => {
    const c = await newJob({ firstName: 'Sarah', lastName: 'Johnson', street: '4512 Oak Hollow Dr', zip: '27610' });
    await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { roofSystem: 'CertainTeed Landmark, Weathered Wood', paidInFull: true, paidAt: '2026-12-01' });
    await move(c.jobId, 'build_complete');
    const crew = (await t.as(OWNER).post('/api/users', { name: 'Cal Crew', role: 'crew' })).json.id;
    expect((await pdfOf(c.jobId, crew)).status).toBe(403);
    const r = await pdfOf(c.jobId, REP);
    expect(r.status).toBe(200);
    expect(r.type).toBe('application/pdf');
    const text = (await pdfText(r.body)).replace(/\s+/g, ' ');
    expect(text).toContain('Sarah Johnson');
    expect(text).toContain('4512 Oak Hollow Dr, Raleigh, NC 27610');
    expect(text).toContain('CertainTeed Landmark, Weathered Wood');
    expect(text).toContain('December 1, 2026'); // issued on the paid date
    expect(text).toMatch(new RegExp(new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }))); // built today
    expect(text).toContain('Niko F');
    expect(text).toContain('David M');
    expect(text).toContain('$85');
    expect(text).not.toContain('$275');
  });

  it('goes out with the Paid in full / Closed email, and is saved in the job\'s files', async () => {
    const send = vi.spyOn(mailTransport, 'send').mockResolvedValue({} as never);
    const s = (await t.as(OWNER).put('/api/settings/stage-emails', { stage: 'paid_in_full', templateId: await tplId('Your workmanship warranty') })).json;
    expect(s.stages.find((x: { stage: string }) => x.stage === 'paid_in_full').warranty).toBe(true); // on by default

    // No roof system picked: it's a CertainTeed roof, and the email has the CertainTeed registration steps.
    const c = await newJob({ firstName: 'Paula' });
    await move(c.jobId, 'build_complete');
    await move(c.jobId, 'paid_in_full');
    expect(await sendDueAutoEmails(t.app.ctx, later())).toMatchObject([{ status: 'sent' }]);
    const mail = send.mock.calls[0][1];
    expect(mail.subject).toBe('Your NC Farmer Roofing workmanship warranty');
    expect(mail.text).toContain('Hey Paula!');
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments![0].contentType).toBe('application/pdf');
    expect(mail.attachments![0].filename).toMatch(/^Workmanship Warranty - .+\.pdf$/);
    expect(mail.text).toContain('REGISTER YOUR CERTAINTEED MANUFACTURER WARRANTY');
    expect(mail.text).toContain('https://certainteed.my.site.com/Warranty/s/claimregistrationhome?language=en_US');
    expect(mail.text).toContain('within 60 days');
    expect(mail.text).not.toContain('{{');
    const text = (await pdfText(mail.attachments![0].content)).replace(/\s+/g, ' ');
    expect(text).toContain('Paula Smith');
    expect(text).toContain('CertainTeed Lifetime Architectural Shingle Roof System');
    const docs = (await t.as(OWNER).get(`/api/jobs/${c.jobId}/documents`)).json;
    expect(docs).toMatchObject([{ type: 'warranty', mimeType: 'application/pdf' }]);

    // A JD Metal roof: its own system on the certificate, and no CertainTeed steps in the email.
    const metal = await newJob({ firstName: 'Mel' });
    await t.as(OWNER).put(`/api/jobs/${metal.jobId}`, { roofSystem: 'JD Metal Standing Seam Metal Roof System' });
    await move(metal.jobId, 'build_complete');
    await move(metal.jobId, 'paid_in_full');
    expect(await sendDueAutoEmails(t.app.ctx, later())).toMatchObject([{ status: 'sent' }]);
    const metalMail = send.mock.calls[1][1];
    expect(metalMail.text).toContain('Hey Mel!');
    expect(metalMail.text).not.toContain('CERTAINTEED');
    expect(metalMail.text).not.toContain('{{');
    expect((await pdfText(metalMail.attachments![0].content)).replace(/\s+/g, ' ')).toContain('JD Metal Standing Seam Metal Roof System');

    // The default can be switched to the other system, and only to one of the two.
    expect((await t.as(OWNER).put('/api/settings/warranty', { roofSystem: 'Tin can' })).status).toBe(400);
    expect((await t.as(OWNER).put('/api/settings/warranty', { roofSystem: 'JD Metal Standing Seam Metal Roof System' })).json.warrantyRoofSystem).toBe('JD Metal Standing Seam Metal Roof System');
    await t.as(OWNER).put('/api/settings/warranty', { roofSystem: 'CertainTeed Lifetime Architectural Shingle Roof System' });

    // It can be turned off for a stage.
    const off = (await t.as(OWNER).put('/api/settings/stage-emails', { stage: 'paid_in_full', warranty: false })).json;
    expect(off.stages.find((x: { stage: string }) => x.stage === 'paid_in_full')).toMatchObject({ warranty: false, templateId: expect.any(Number) });
  });
});
