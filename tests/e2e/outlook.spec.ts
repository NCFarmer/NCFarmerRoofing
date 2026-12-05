import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, OWNER, REP, rand7, authCookie, newSessionToken } from './fixtures';
import { startFakeMicrosoft, type FakeMicrosoft } from '../support/fakeMicrosoft';

// The app talks to a stand-in for Microsoft sign-in and Outlook (tests can't use a real
// Microsoft 365 account); the browser goes through the same redirects as with Microsoft.
test.describe('Send from my Outlook', () => {
  let ms: FakeMicrosoft;
  let server: ChildProcess;
  let base: string;
  let dataDir: string;

  test.beforeAll(async ({}, info) => {
    ms = await startFakeMicrosoft();
    const port = 4700 + info.workerIndex * 7 + Math.floor(Math.random() * 6);
    base = `http://localhost:${port}`;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-outlook-'));
    server = spawn(process.execPath, ['dist/server.mjs'], {
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        PORT: String(port),
        LOG: '0',
        MS_TENANT_ID: 'ncfarmer-tenant',
        MS_CLIENT_ID: ms.clientId,
        MS_CLIENT_SECRET: ms.clientSecret,
        MS_AUTHORITY_BASE: ms.url,
        MS_GRAPH_BASE: ms.url,
      },
      stdio: 'ignore',
    });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) return;
      } catch {
        /* starting */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('outlook test server did not start');
  });
  test.afterAll(async () => {
    server?.kill();
    await ms.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const contact = async (request: import('@playwright/test').APIRequestContext, first: string) =>
    (
      await request.post(`${base}/api/contacts`, {
        headers: { cookie: authCookie(OWNER, dataDir) },
        data: { firstName: first, lastName: 'Outlooker', phone: `919${rand7()}`, email: `${first.toLowerCase()}@example.com`, leadSource: 'referral', assignedRepId: REP, street: '9 Graph St', city: 'Raleigh', state: 'NC', zip: '27601', force: true },
      })
    ).json();

  test('[A28] Account › Connect Outlook signs in with Microsoft and comes back connected; Send from my Outlook sends; Disconnect', async ({ page, context, request }) => {
    const c = await contact(request, 'Greta');
    ms.mailbox = { mail: 'paxton@ncfarmer.test', displayName: 'Paxton Merriss' };
    await context.addCookies([{ name: 'sid', value: newSessionToken(REP, dataDir), url: base }]);
    await page.goto(`${base}/jobs/${c.jobId}`);

    // Cancelled at Microsoft: nothing connected, and it says so.
    ms.denyNext = true;
    await page.getByTestId('current-user').click();
    await page.getByRole('link', { name: 'Connect Outlook' }).click();
    await expect(page.getByText('Connecting Outlook was cancelled.')).toBeVisible();
    await expect(page).toHaveURL(`${base}/jobs/${c.jobId}`); // back where they were, address tidied

    await page.getByTestId('current-user').click();
    await page.getByRole('link', { name: 'Connect Outlook' }).click();
    await expect(page.getByText('Outlook connected (paxton@ncfarmer.test).')).toBeVisible();
    await expect(page).toHaveURL(`${base}/jobs/${c.jobId}`);
    await page.getByTestId('current-user').click();
    await expect(page.getByTestId('outlook-status')).toContainText('Outlook: sending as paxton@ncfarmer.test');
    await page.getByRole('dialog', { name: 'Paxton Merriss' }).getByRole('button', { name: 'Close' }).click();

    // An email from a template, sent from Paxton's own Outlook.
    await page.getByRole('button', { name: 'Email', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: 'Email Greta Outlooker' });
    await expect(dlg.getByLabel('Send from my Outlook')).toBeChecked();
    await expect(dlg).toContainText('Sent right away from paxton@ncfarmer.test; a copy goes to your Outlook Sent Items');
    await dlg.getByLabel('Template').selectOption({ label: 'Following up' });
    const before = ms.sent.length;
    await dlg.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Email sent to greta@example.com from your Outlook')).toBeVisible();
    await expect.poll(() => ms.sent.length).toBe(before + 1);
    const mail = ms.sent[before].body;
    expect(mail.saveToSentItems).toBe(true);
    expect(mail.message.toRecipients[0].emailAddress.address).toBe('greta@example.com');
    expect(mail.message.subject).toBe('Checking in from NC Farmer Roofing');
    expect(mail.message.body.content).toContain('Hey Greta!');

    // An invoice, with the PDF attached.
    const h = { cookie: authCookie(REP, dataDir) };
    const inv = await (await request.post(`${base}/api/jobs/${c.jobId}/invoices`, { headers: h })).json();
    await request.put(`${base}/api/invoices/${inv.id}`, { headers: h, data: { issuedOn: '2026-12-04', items: [{ key: 'roof_replacement', amount: '16000' }] } });
    await page.goto(`${base}/jobs/${c.jobId}/invoices/${inv.id}`);
    await page.getByRole('button', { name: 'Send invoice' }).click();
    const send = page.getByRole('dialog', { name: `Send invoice #${inv.number}` });
    await expect(send.getByLabel('Send from my Outlook (PDF attached)')).toBeChecked();
    await send.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Invoice sent to greta@example.com with the PDF attached, from your Outlook')).toBeVisible();
    const sentInvoice = ms.sent[ms.sent.length - 1].body.message;
    expect(sentInvoice.subject).toBe('Your final invoice from NC Farmer Roofing');
    expect(sentInvoice.attachments[0].name).toBe(`Invoice ${inv.number} - 9 Graph St.pdf`);

    // The contact's history shows both.
    await page.goto(`${base}/contacts/${c.id}`);
    const rows = page.getByTestId('email-row');
    await expect(rows.first()).toContainText('Sent from Outlook');
    await expect(rows.first()).toContainText(`Invoice ${inv.number} - 9 Graph St.pdf`);

    // Disconnect.
    await page.getByTestId('current-user').click();
    await page.getByTestId('outlook-status').getByRole('button', { name: 'Disconnect' }).click();
    await expect(page.getByText('Outlook disconnected')).toBeVisible();
    await expect(page.getByTestId('outlook-status').getByRole('link', { name: 'Connect Outlook' })).toBeVisible();
  });

  test('[A28] Email › not connected yet: Send from my Outlook offers Connect Outlook and comes back to the job', async ({ page, context, request }) => {
    const c = await contact(request, 'Nell');
    ms.mailbox = { mail: 'info@ncfarmer.test', displayName: 'NC Farmer Roofing' };
    await context.addCookies([{ name: 'sid', value: newSessionToken(OWNER, dataDir), url: base }]);
    await page.goto(`${base}/jobs/${c.jobId}`);
    await page.getByRole('button', { name: 'Email', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: 'Email Nell Outlooker' });
    await expect(dlg.getByLabel('Send from my Outlook')).toBeDisabled();
    await dlg.getByRole('link', { name: 'Connect Outlook' }).click();
    await expect(page.getByText('Outlook connected (info@ncfarmer.test).')).toBeVisible();
    await expect(page).toHaveURL(`${base}/jobs/${c.jobId}`);
    await page.getByRole('button', { name: 'Email', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Email Nell Outlooker' }).getByLabel('Send from my Outlook')).toBeChecked();
  });
});
