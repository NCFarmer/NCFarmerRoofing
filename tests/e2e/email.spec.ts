import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { SMTPServer } from 'smtp-server';
import { simpleParser, type ParsedMail } from 'mailparser';
import { test, expect, OWNER, REP, uid, rand7, newSessionToken, authCookie } from './fixtures';

const outlookStub = async (page: Page) =>
  page.context().route(/https:\/\/(outlook\.office\.com|outlook\.live\.com|mail\.google\.com)\/.*/, (r) => r.fulfill({ contentType: 'text/html', body: '<title>mail</title>' }));

test('[R64] Job page › Email: pick a template, details filled in, Open in Outlook; Copy message; history on the contact', async ({ page, signIn, api, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const tag = uid();
  const c = await api.contact({ firstName: 'Wendy', lastName: `Welcome${tag}`, email: `wendy${tag}@example.com` });
  await outlookStub(page);
  await signIn(REP);
  await page.goto(`/jobs/${c.jobId}`);
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: `Email Wendy Welcome${tag}` });
  await expect(dlg.getByLabel('To')).toHaveValue(`wendy${tag}@example.com`);
  // Not set up on this server, so there's no "Send from the CRM".
  await expect(dlg.getByText('Send from the CRM')).toHaveCount(0);

  await dlg.getByLabel('Template').selectOption({ label: 'Welcome and next steps' });
  await expect(dlg.getByLabel('Subject')).toHaveValue('Welcome to NC Farmer Roofing: your next steps');
  await expect(dlg.getByLabel('Message')).toHaveValue(/^Hey Wendy!\n\nThank you for choosing NC Farmer Roofing!/);
  // A template needing details this job doesn't have says so.
  await dlg.getByLabel('Template').selectOption({ label: 'Adjuster meeting confirmation' });
  await expect(dlg.getByRole('status')).toContainText('Adjuster meeting date and time');
  await dlg.getByLabel('Template').selectOption({ label: 'Following up' });
  await expect(dlg.getByRole('status')).toHaveCount(0);
  await dlg.getByLabel('Message').press('End');
  await dlg.getByLabel('Message').pressSequentially('\nP.S. Edited before sending.');

  // Copy message, for pasting anywhere.
  await dlg.getByRole('button', { name: 'Copy message' }).click();
  await expect(page.getByText('Message copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Hey Wendy![\s\S]*P\.S\. Edited before sending\.$/);

  // Open in Outlook: a new email with everything filled in.
  await dlg.getByLabel('Outlook (Microsoft 365 / work email)').check();
  const [tab] = await Promise.all([page.waitForEvent('popup'), dlg.getByRole('button', { name: 'Open in Outlook' }).click()]);
  await expect.poll(() => tab.url()).toContain('https://outlook.office.com/mail/deeplink/compose?');
  const url = new URL(tab.url());
  expect(url.searchParams.get('to')).toBe(`wendy${tag}@example.com`);
  expect(url.searchParams.get('subject')).toBe('Checking in from NC Farmer Roofing');
  expect(url.searchParams.get('body')).toMatch(/^Hey Wendy![\s\S]*NCFarmerRoofing\.com\nP\.S\. Edited before sending\.$/);
  await tab.close();

  // Both are in the contact's email history; a row opens to show the message.
  await page.goto(`/contacts/${c.id}`);
  const rows = page.getByRole('region', { name: 'Emails' }).getByTestId('email-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Opened in Outlook');
  await expect(rows.nth(1)).toContainText('Copied');
  await rows.nth(0).getByRole('button').click();
  await expect(rows.nth(0)).toContainText('P.S. Edited before sending.');
});

test('[R65] Contact page › Email asks which job when there are several; the details follow the job', async ({ page, signIn, api }) => {
  const c = await api.contact({ firstName: 'Jo', email: `jo${uid()}@example.com` });
  await api.json('put', `/api/jobs/${c.jobId}`, { claimNumber: 'FIRST-1', insuranceCompany: 'Allstate', adjusterName: 'Al', adjusterMeetingDate: '2026-06-10T18:00:00.000Z' });
  const second = await api.json('post', `/api/properties/${c.propertyId}/jobs`);
  await api.json('put', `/api/jobs/${second.jobId}`, { claimNumber: 'SECOND-2', insuranceCompany: 'USAA', adjusterName: 'Bea', adjusterMeetingDate: '2026-08-12T14:00:00.000Z' });
  await signIn(OWNER);
  await page.goto(`/contacts/${c.id}`);
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: /^Email Jo / });
  await expect(dlg.getByLabel('About which job')).toHaveValue(String(second.jobId)); // newest job first
  await dlg.getByLabel('Template').selectOption({ label: 'Adjuster meeting confirmation' });
  await expect(dlg.getByLabel('Message')).toHaveValue(/claim SECOND-2 with USAA/);
  await dlg.getByLabel('About which job').selectOption(String(c.jobId));
  await expect(dlg.getByLabel('Message')).toHaveValue(/claim FIRST-1 with Allstate/);
  await expect(dlg.getByLabel('Message')).toHaveValue(/Wednesday, June 10 at 2:00 PM/);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();
});

test('[R66] Settings › Email templates: + New template, insert a customer detail, Edit, Delete', async ({ page, signIn, api }) => {
  const name = `Storm update ${uid()}`;
  await signIn(OWNER);
  await page.goto('/settings');
  const section = page.getByRole('region', { name: 'Email templates' });
  await expect(section.getByTestId('mail-status')).toContainText('Sending from the CRM is off');
  await expect(section.getByTestId('template-row').filter({ hasText: 'Final invoice and Google review' })).toBeVisible();
  await section.getByRole('button', { name: '+ New template' }).click();
  const form = section.getByRole('form', { name: 'Email template' });
  await form.getByLabel('Template name').fill(name);
  await form.getByLabel('Subject').fill('A storm update');
  await form.getByLabel('Message').fill('Hello , we saw hail near you.');
  // Put the cursor after "Hello " and insert the first name there.
  await form.getByLabel('Message').evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, 6));
  await form.getByLabel('Insert a customer detail').selectOption('first_name');
  await expect(form.getByLabel('Message')).toHaveValue('Hello {{first_name}}, we saw hail near you.');
  await form.getByRole('button', { name: 'Save template' }).click();
  const row = section.getByTestId('template-row').filter({ hasText: name });
  await expect(row).toContainText('A storm update');

  // It's used straight away, filled in.
  const c = await api.contact({ firstName: 'Hank' });
  const filled = await api.json('post', `/api/jobs/${c.jobId}/email/fill`, { templateId: (await api.json<any[]>('get', '/api/email-templates')).find((x) => x.name === name).id });
  expect(filled.body).toBe('Hello Hank, we saw hail near you.');

  await row.getByRole('button', { name: 'Edit' }).click();
  await form.getByLabel('Subject').fill('A storm update for {{street}}');
  await form.getByRole('button', { name: 'Save template' }).click();
  await expect(row).toContainText('A storm update for {{street}}');

  await row.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: `Delete "${name}"?` }).getByRole('button', { name: 'Delete' }).click();
  await expect(row).toHaveCount(0);
});

test('[R62] Invoice › Send can use a template as the message (Final invoice and Google review is picked first)', async ({ page, signIn, api }) => {
  const c = await api.contact({ firstName: 'Fiona', email: `fiona${uid()}@example.com` });
  const inv = await api.json('post', `/api/jobs/${c.jobId}/invoices`);
  await api.json('put', `/api/invoices/${inv.id}`, { issuedOn: '2026-12-04', items: [{ key: 'roof_replacement', amount: '15000' }] });
  await outlookStub(page);
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}/invoices/${inv.id}`);
  await page.getByRole('button', { name: 'Send invoice' }).click();
  const dlg = page.getByRole('dialog', { name: `Send invoice #${inv.number}` });
  await expect(dlg.getByLabel('Message')).toHaveValue(String((await api.json<any[]>('get', '/api/email-templates')).find((x) => x.name === 'Final invoice and Google review').id));
  await dlg.getByLabel('Outlook (Microsoft 365 / work email)').check();
  const [tab] = await Promise.all([page.waitForEvent('popup'), dlg.getByRole('button', { name: 'Open in Outlook' }).click()]);
  await expect.poll(() => tab.url()).toContain('outlook.office.com');
  const url = new URL(tab.url());
  expect(url.searchParams.get('subject')).toBe('Your final invoice from NC Farmer Roofing');
  expect(url.searchParams.get('body')).toMatch(/^Hey Fiona![\s\S]*https:\/\/g\.page\/r\/CbNNOpmRDmDuEAE\/review[\s\S]*Your invoice \(PDF\):\nhttp:\/\/localhost:\d+\/api\/public\/invoice\/[\w-]+\.pdf$/);
});

test.describe('sending from the CRM', () => {
  // A real mail server in the test, and an app set up to send through it.
  let smtp: SMTPServer;
  let received: ParsedMail[];
  let server: ChildProcess;
  let base: string;
  let dataDir: string;

  test.beforeAll(async ({}, info) => {
    received = [];
    smtp = new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS'],
      onData(stream, _session, cb) {
        simpleParser(stream)
          .then((m) => received.push(m))
          .then(() => cb(), cb);
      },
    });
    const smtpPort = 2600 + info.workerIndex * 7 + Math.floor(Math.random() * 6);
    await new Promise<void>((r) => smtp.listen(smtpPort, '127.0.0.1', r));
    const port = 4600 + info.workerIndex * 7 + Math.floor(Math.random() * 6);
    base = `http://localhost:${port}`;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-mail-'));
    server = spawn(process.execPath, ['dist/server.mjs'], {
      env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), LOG: '0', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_FROM: 'NC Farmer Roofing <info@ncfarmer.test>' },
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
    throw new Error('mail test server did not start');
  });
  test.afterAll(async () => {
    server?.kill();
    await new Promise<void>((r) => smtp.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const contact = async (request: import('@playwright/test').APIRequestContext, first: string) =>
    (
      await request.post(`${base}/api/contacts`, {
        headers: { cookie: authCookie(OWNER, dataDir) },
        data: { firstName: first, lastName: 'Mailer', phone: `919${rand7()}`, email: `${first.toLowerCase()}@example.com`, leadSource: 'referral', assignedRepId: 3, street: '7 Post St', city: 'Raleigh', state: 'NC', zip: '27601', force: true },
      })
    ).json();

  test('[A27] Email › Send from the CRM delivers the email from the company mailbox, with replies to the sender', async ({ page, context, request }) => {
    const c = await contact(request, 'Sally');
    await request.patch(`${base}/api/users/${OWNER}`, { headers: { cookie: authCookie(OWNER, dataDir) }, data: { email: 'nicholas@ncfarmer.test' } });
    await context.addCookies([{ name: 'sid', value: newSessionToken(OWNER, dataDir), url: base }]);
    await page.goto(`${base}/jobs/${c.jobId}`);
    await page.getByRole('button', { name: 'Email', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: 'Email Sally Mailer' });
    await expect(dlg.getByLabel('Send from the CRM')).toBeChecked();
    await expect(dlg).toContainText('Sent right away from NC Farmer Roofing <info@ncfarmer.test>');
    await dlg.getByLabel('Template').selectOption({ label: 'Welcome and next steps' });
    await dlg.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Email sent to sally@example.com')).toBeVisible();
    await expect.poll(() => received.filter((m) => m.to && JSON.stringify(m.to).includes('sally@example.com')).length).toBe(1);
    const mail = received.find((m) => JSON.stringify(m.to).includes('sally@example.com'))!;
    expect(mail.from?.value[0]).toMatchObject({ name: 'NC Farmer Roofing', address: 'info@ncfarmer.test' });
    expect(mail.replyTo?.text).toBe('nicholas@ncfarmer.test');
    expect(mail.subject).toBe('Welcome to NC Farmer Roofing: your next steps');
    expect(mail.text).toMatch(/^Hey Sally!/);
    expect(mail.html).toContain('Hey Sally!');
    await page.goto(`${base}/contacts/${c.id}`);
    await expect(page.getByTestId('email-row').first()).toContainText('Sent from the CRM');
  });

  test('[A27] Invoice › Send from the CRM attaches the PDF', async ({ page, context, request }) => {
    const c = await contact(request, 'Ian');
    const h = { cookie: authCookie(OWNER, dataDir) };
    const inv = await (await request.post(`${base}/api/jobs/${c.jobId}/invoices`, { headers: h })).json();
    await request.put(`${base}/api/invoices/${inv.id}`, { headers: h, data: { issuedOn: '2026-12-04', items: [{ key: 'gutters', amount: '2400' }] } });
    await context.addCookies([{ name: 'sid', value: newSessionToken(OWNER, dataDir), url: base }]);
    await page.goto(`${base}/jobs/${c.jobId}/invoices/${inv.id}`);
    await page.getByRole('button', { name: 'Send invoice' }).click();
    const dlg = page.getByRole('dialog', { name: `Send invoice #${inv.number}` });
    await expect(dlg.getByLabel('Send from the CRM (PDF attached)')).toBeChecked();
    await dlg.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Invoice sent to ian@example.com with the PDF attached')).toBeVisible();
    await expect.poll(() => received.some((m) => JSON.stringify(m.to).includes('ian@example.com'))).toBe(true);
    const mail = received.find((m) => JSON.stringify(m.to).includes('ian@example.com'))!;
    expect(mail.subject).toBe('Your final invoice from NC Farmer Roofing');
    expect(mail.text).toContain('Attached is your final invoice for your records.');
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments[0]).toMatchObject({ filename: `Invoice ${inv.number} - 7 Post St.pdf`, contentType: 'application/pdf' });
    expect(mail.attachments[0].content.subarray(0, 5).toString()).toBe('%PDF-');
    await expect(page.getByText(/^Sent .* via the CRM to ian@example.com/)).toBeVisible();
  });
});

test.describe('automatic emails', () => {
  test.use({ allowConsole: /status of 400/ }); // the wrong password, on purpose
  // A mail server that needs a password, and an app with no mailbox in .env (it's connected in Settings).
  let smtp: SMTPServer;
  let smtpPort: number;
  let server: ChildProcess;
  let base: string;
  let dataDir: string;

  test.beforeAll(async ({}, info) => {
    smtp = new SMTPServer({
      disabledCommands: ['STARTTLS'],
      allowInsecureAuth: true,
      onAuth(auth, _session, cb) {
        if (auth.username === 'info@ncfarmer.test' && auth.password === 'right-pass') cb(null, { user: 1 });
        else cb(new Error('Authentication failed'));
      },
      onData(stream, _session, cb) {
        stream.resume();
        stream.on('end', () => cb());
      },
    });
    smtpPort = 2700 + info.workerIndex * 7 + Math.floor(Math.random() * 6);
    await new Promise<void>((r) => smtp.listen(smtpPort, '127.0.0.1', r));
    const port = 4700 + info.workerIndex * 7 + Math.floor(Math.random() * 6);
    base = `http://localhost:${port}`;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-auto-'));
    const env: NodeJS.ProcessEnv = { ...process.env, DATA_DIR: dataDir, PORT: String(port), LOG: '0' };
    for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM']) delete env[k];
    server = spawn(process.execPath, ['dist/server.mjs'], { env, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) return;
      } catch {
        /* starting */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('auto email test server did not start');
  });
  test.afterAll(async () => {
    server?.kill();
    await new Promise<void>((r) => smtp.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('[A36] Settings › Email sending: Connect mailbox, pick an email for a stage, Recent automatic emails, Disconnect', async ({ page, context, request }) => {
    await context.addCookies([{ name: 'sid', value: newSessionToken(OWNER, dataDir), url: base }]);
    await page.goto(`${base}/settings`);
    const section = page.getByRole('region', { name: 'Email sending' });
    await expect(section).toContainText('Connect the mailbox above first');
    await section.getByLabel('Send from (email address)').fill('info@ncfarmer.test');
    await section.getByLabel('Name homeowners see (optional)').fill('NC Farmer Roofing');
    await section.getByRole('button', { name: 'Not IONOS? Change the mail server' }).click();
    await section.getByLabel('Mail server').fill('127.0.0.1');
    await section.getByLabel('Port').fill(String(smtpPort));
    await section.getByLabel('Mailbox password').fill('wrong-pass');
    await section.getByRole('button', { name: 'Connect mailbox' }).click();
    await expect(page.getByText(/didn't accept that address and password/)).toBeVisible();
    await section.getByLabel('Mailbox password').fill('right-pass');
    await section.getByRole('button', { name: 'Connect mailbox' }).click();
    await expect(page.getByText('Mailbox connected. The CRM can now send emails.')).toBeVisible();
    await expect(section.getByTestId('mailbox-status')).toContainText('Sending from "NC Farmer Roofing" <info@ncfarmer.test>');
    await expect(section).not.toContainText('Connect the mailbox above first');

    const pick = section.getByLabel('Email when a job moves to Agreement signed');
    await expect(pick).toHaveValue('');
    await pick.selectOption({ label: 'Welcome and next steps' });
    await expect(page.getByText('Automatic email turned on for this stage')).toBeVisible();
    await page.reload();
    await expect(section.getByLabel('Email when a job moves to Agreement signed')).not.toHaveValue('');

    // Paid in full / Closed: the warranty email, with the certificate attached (on by default).
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/settings/stage-emails') && r.ok()),
      section.getByLabel('Email when a job moves to Paid in full / Closed').selectOption({ label: 'Your workmanship warranty' }),
    ]);
    const attach = section.getByLabel('Attach the warranty certificate to the Paid in full / Closed email');
    await expect(attach).toBeChecked();
    await attach.click();
    await expect(page.getByText("The warranty certificate won't be attached")).toBeVisible();
    await expect(attach).not.toBeChecked();
    await attach.click();
    await expect(attach).toBeChecked();
    await expect(page.getByText('The warranty certificate will be attached')).toBeVisible();
    const roof = page.getByRole('form', { name: 'Warranty certificate' });
    await expect(roof.getByLabel('Default roof system')).toHaveValue('CertainTeed Lifetime Architectural Shingle Roof System');
    await roof.getByLabel('Default roof system').selectOption('JD Metal Standing Seam Metal Roof System');
    await roof.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Default roof system saved')).toBeVisible();

    // A job moving into that stage queues its email (it waits 5 minutes before going out).
    const h = { cookie: authCookie(OWNER, dataDir) };
    const c = await (
      await request.post(`${base}/api/contacts`, {
        headers: h,
        data: { firstName: 'Wanda', lastName: 'Waits', phone: `919${rand7()}`, email: 'wanda@example.com', leadSource: 'referral', assignedRepId: 3, street: '9 Queue St', city: 'Raleigh', state: 'NC', zip: '27601', force: true },
      })
    ).json();
    await request.post(`${base}/api/jobs/${c.jobId}/stage`, { headers: h, data: { stage: 'agreement_signed' } });
    await page.reload();
    const row = section.getByTestId('auto-email-row').first();
    await expect(row).toContainText('Waiting');
    await expect(row).toContainText('Wanda Waits');
    await expect(row).toContainText('Agreement signed');

    await section.getByLabel('Email when a job moves to Agreement signed').selectOption('');
    await expect(page.getByText('Automatic email turned off for this stage')).toBeVisible();
    await section.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('dialog', { name: 'Disconnect the mailbox?' }).getByRole('button', { name: 'Disconnect' }).click();
    await expect(page.getByText('Mailbox disconnected. Automatic emails stop.')).toBeVisible();
    await expect(section.getByRole('button', { name: 'Connect mailbox' })).toBeVisible();
  });
});
