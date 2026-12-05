import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { microsoftAccounts } from '../../server/db/schema';
import { decrypt, encrypt, resetMicrosoftCache } from '../../server/lib/microsoft';
import { startFakeMicrosoft, type FakeMicrosoft } from '../support/fakeMicrosoft';
import { contactBody, makeApp, OWNER, REP } from './helpers';

let ms: FakeMicrosoft;
let t: Awaited<ReturnType<typeof makeApp>>;
let c: { id: number; jobId: number };
beforeAll(async () => {
  ms = await startFakeMicrosoft();
  t = await makeApp({ microsoft: { tenantId: 'ncfarmer-tenant', clientId: ms.clientId, clientSecret: ms.clientSecret, authorityBase: ms.url, graphBase: ms.url } });
  c = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Olive', email: 'olive@example.com', street: '3 Outlook Way', assignedRepId: REP }))).json;
});
afterAll(async () => {
  await t.close();
  await ms.close();
});

/** Does "Connect Outlook" the way a browser would: to Microsoft and back. */
async function connect(userId: number, mailbox?: FakeMicrosoft['mailbox']) {
  if (mailbox) ms.mailbox = mailbox;
  const start = await t.as(userId).get('/api/microsoft/connect?return=/jobs/1');
  expect(start.status).toBe(302);
  const authorize = new URL(start.raw.headers.location as string);
  expect(authorize.origin).toBe(ms.url);
  expect(authorize.pathname).toBe('/ncfarmer-tenant/oauth2/v2.0/authorize');
  expect(authorize.searchParams.get('scope')).toContain('Mail.Send');
  const back = await fetch(authorize, { redirect: 'manual' });
  const callback = new URL(back.headers.get('location')!);
  const done = await t.as(userId).get(`${callback.pathname}${callback.search}`);
  return new URL(done.raw.headers.location as string, 'http://x');
}

describe('Connect Outlook', () => {
  it('is offered once the app registration is set; each person connects their own mailbox', async () => {
    expect((await t.as(REP).get('/api/bootstrap')).json.outlook).toEqual({ email: null });
    const done = await connect(REP, { mail: 'paxton@ncfarmer.test', displayName: 'Paxton Merriss' });
    expect(done.pathname).toBe('/jobs/1');
    expect(done.searchParams.get('outlook')).toBe('connected');
    expect(done.searchParams.get('email')).toBe('paxton@ncfarmer.test');
    expect((await t.as(REP).get('/api/bootstrap')).json.outlook).toEqual({ email: 'paxton@ncfarmer.test' });
    // Nicholas connects the shared info@ mailbox separately.
    await connect(OWNER, { mail: 'info@ncfarmer.test', displayName: 'NC Farmer Roofing' });
    expect((await t.as(OWNER).get('/api/microsoft/status')).json).toMatchObject({ available: true, email: 'info@ncfarmer.test' });
    expect((await t.as(REP).get('/api/microsoft/status')).json.email).toBe('paxton@ncfarmer.test');
  });

  it('keeps no password and stores the Microsoft token encrypted', async () => {
    const row = t.app.ctx.db.select().from(microsoftAccounts).where(eq(microsoftAccounts.userId, REP)).get()!;
    expect(row.refreshTokenEnc).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    const cfg = t.app.ctx.config.microsoft!;
    expect(decrypt(cfg, encrypt(cfg, 'secret-token'))).toBe('secret-token');
    expect(decrypt({ ...cfg, clientSecret: 'a renewed secret' }, row.refreshTokenEnc)).toBeNull();
  });

  it('a cancelled sign-in, or someone else\'s sign-in link, connects nothing', async () => {
    ms.denyNext = true;
    const done = await connect(OWNER);
    expect(done.searchParams.get('outlook')).toBe('error');
    expect(done.searchParams.get('message')).toBe('Connecting Outlook was cancelled.');

    const start = await t.as(REP).get('/api/microsoft/connect');
    const back = await fetch(new URL(start.raw.headers.location as string), { redirect: 'manual' });
    const callback = new URL(back.headers.get('location')!);
    const hijack = await t.as(OWNER).get(`${callback.pathname}${callback.search}`); // Paxton's link, Nicholas's session
    expect(new URL(hijack.raw.headers.location as string, 'http://x').searchParams.get('outlook')).toBe('error');
    expect((await t.as(OWNER).get('/api/microsoft/status')).json.email).toBe('info@ncfarmer.test');
  });

  it('only sends back into the app (never another site)', async () => {
    const start = await t.as(REP).get('/api/microsoft/connect?return=//evil.example.com/x');
    const back = await fetch(new URL(start.raw.headers.location as string), { redirect: 'manual' });
    const callback = new URL(back.headers.get('location')!);
    const done = await t.as(REP).get(`${callback.pathname}${callback.search}`);
    expect(String(done.raw.headers.location).startsWith('/?')).toBe(true);
  });
});

describe('Send from my Outlook', () => {
  it('sends a template email from the person\'s own mailbox and saves it to their Sent Items', async () => {
    const before = ms.sent.length;
    const res = await t.as(REP).post(`/api/jobs/${c.jobId}/email/send`, { to: 'olive@example.com', subject: 'Hi Olive', body: 'Checking in.\nhttps://example.com', via: 'myoutlook' });
    expect(res.status).toBe(200);
    const sent = ms.sent[before];
    expect(sent.body.saveToSentItems).toBe(true);
    expect(sent.body.message.subject).toBe('Hi Olive');
    expect(sent.body.message.toRecipients[0].emailAddress.address).toBe('olive@example.com');
    expect(sent.body.message.body.content).toContain('<a href="https://example.com">');
    expect((await t.as(REP).get(`/api/contacts/${c.id}/emails`)).json[0]).toMatchObject({ via: 'myoutlook', subject: 'Hi Olive' });
  });

  it('invoices go with the PDF attached', async () => {
    const before = ms.sent.length;
    const inv = (await t.as(REP).post(`/api/jobs/${c.jobId}/invoices`)).json;
    await t.as(REP).put(`/api/invoices/${inv.id}`, { issuedOn: '2026-12-04', items: [{ key: 'roof_repair', amount: '750' }] });
    expect((await t.as(REP).post(`/api/invoices/${inv.id}/send`, { via: 'myoutlook', to: 'olive@example.com' })).status).toBe(200);
    const att = ms.sent[before].body.message.attachments[0];
    expect(att).toMatchObject({ name: `Invoice ${inv.number} - 3 Outlook Way.pdf`, contentType: 'application/pdf' });
    expect(Buffer.from(att.contentBytes, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(ms.sent[before].body.message.body.content).toContain('Your invoice is attached as a PDF.');
  });

  it('renews its access with Microsoft as needed, keeping the newest token', async () => {
    const row = () => t.app.ctx.db.select().from(microsoftAccounts).where(eq(microsoftAccounts.userId, REP)).get()!;
    const oldToken = row().refreshTokenEnc;
    const refreshes = ms.refreshes;
    resetMicrosoftCache(); // as if an hour had passed
    expect((await t.as(REP).post(`/api/jobs/${c.jobId}/email/send`, { to: 'olive@example.com', subject: 'Later', body: 'x', via: 'myoutlook' })).status).toBe(200);
    expect(ms.refreshes).toBe(refreshes + 1);
    expect(row().refreshTokenEnc).not.toBe(oldToken);
  });

  it('if Microsoft has cut the connection, says to reconnect and sends nothing', async () => {
    const before = ms.sent.length;
    ms.revokeAll();
    resetMicrosoftCache();
    const res = await t.as(REP).post(`/api/jobs/${c.jobId}/email/send`, { to: 'olive@example.com', subject: 'x', body: 'y', via: 'myoutlook' });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('outlook_reconnect');
    expect(res.json.message).toMatch(/Connect Outlook again/);
    expect(ms.sent.length).toBe(before);
    expect((await t.as(REP).get('/api/microsoft/status')).json.email).toBeNull();
  });

  it('without a connection or a set-up app, explains instead of sending', async () => {
    const res = await t.as(OWNER).post('/api/microsoft/disconnect');
    expect(res.status).toBe(200);
    const notConnected = await t.as(OWNER).post(`/api/jobs/${c.jobId}/email/send`, { to: 'olive@example.com', subject: 'x', body: 'y', via: 'myoutlook' });
    expect(notConnected.json.code).toBe('outlook_not_connected');
    const plain = await makeApp();
    expect((await plain.as(OWNER).get('/api/bootstrap')).json.outlook).toBeNull();
    expect((await plain.as(OWNER).get('/api/microsoft/connect')).json.code).toBe('outlook_not_configured');
    await plain.close();
  });
});
