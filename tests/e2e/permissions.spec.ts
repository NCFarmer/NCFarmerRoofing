import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, OWNER, REP, uid, openDetails, type Api } from './fixtures';

/** One lead owned by Paxton (rep) and one owned by another rep, plus office and crew users. */
async function world(api: Api) {
  const office = await api.user(`Office ${uid()}`, 'office');
  const crew = await api.user(`Crew ${uid()}`, 'crew');
  const rep2 = await api.user(`Rep ${uid()}`, 'rep');
  const storm = `Perm-${uid()}`;
  const own = await api.contact({ assignedRepId: REP, stormTag: storm });
  const other = await api.contact({ assignedRepId: rep2.id, stormTag: storm });
  return { office, crew, rep2, own, other, storm };
}

test('[PERM] Owner › sees and edits everything, has Photos feed and Settings', async ({ page, signIn, api }) => {
  const w = await world(api);
  await signIn(OWNER);
  await page.goto(`/jobs/${w.other.jobId}`);
  await expect(page.getByLabel('Job stage')).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Take photo' })).toBeVisible();
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByRole('button', { name: 'Upload file' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: /Photos/ })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Settings' })).toBeVisible();
  expect(await api.as(OWNER).status('get', '/api/feed')).toBe(200);
});

test('[PERM] Sales rep › own leads editable; other leads view-only; no Settings or feed', async ({ page, signIn, api }) => {
  const w = await world(api);
  await signIn(REP);
  // Own lead: full control.
  await page.goto(`/jobs/${w.own.jobId}`);
  await expect(page.getByLabel('Job stage')).toBeEnabled();
  await openDetails(page);
  await expect(page.getByRole('region', { name: 'Insurance details' }).getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take photo' })).toBeVisible();
  // Another rep's lead: visible, read-only.
  await page.goto(`/jobs/${w.other.jobId}`);
  await expect(page.getByRole('heading', { name: w.other.name })).toBeVisible();
  await expect(page.getByLabel('Job stage')).toBeDisabled();
  await openDetails(page);
  await expect(page.getByRole('region', { name: 'Insurance details' }).getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(page.getByLabel('Claim number')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Take photo' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByRole('button', { name: 'Upload file' })).toHaveCount(0);
  await page.goto(`/contacts/${w.other.id}`);
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Archive' })).toHaveCount(0);
  // Board: own card can move, the other is locked.
  await page.goto(`/?storm=${w.storm}`);
  await expect(page.getByLabel(`Stage for ${w.own.name}`)).toBeEnabled();
  await expect(page.getByLabel(`Stage for ${w.other.name}`)).toBeDisabled();
  // API agrees.
  const rep = api.as(REP);
  expect(await rep.status('post', `/api/jobs/${w.other.jobId}/stage`, { stage: 'claim_filed' })).toBe(403);
  expect(await rep.status('post', `/api/jobs/${w.own.jobId}/stage`, { stage: 'claim_filed' })).toBe(200);
  expect(await rep.status('put', `/api/contacts/${w.other.id}`, { firstName: 'x' })).toBe(403);
  expect(await rep.status('get', '/api/feed')).toBe(403);
  expect(await rep.status('put', '/api/settings', { companyName: 'x' })).toBe(403);
  expect(await rep.status('post', '/api/users', { name: 'x', role: 'owner' })).toBe(403);
});

test('[PERM] Office › sees and edits all, moves any lead, uploads documents; no Settings or feed', async ({ page, signIn, api }) => {
  const w = await world(api);
  await signIn(w.office.id);
  await page.goto(`/jobs/${w.other.jobId}`);
  await page.getByLabel('Job stage').selectOption('claim_filed');
  await expect.poll(async () => (await api.job(w.other.jobId)).stage).toBe('claim_filed');
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByRole('button', { name: 'Upload file' })).toBeVisible();
  await page.goto(`/contacts/${w.other.id}`);
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: /Photos/ })).toHaveCount(0);
  const office = api.as(w.office.id);
  expect(await office.status('get', '/api/feed')).toBe(403);
  expect(await office.status('put', '/api/settings', { companyName: 'x' })).toBe(403);
  expect(await office.status('put', `/api/jobs/${w.own.jobId}`, { claimNumber: 'OFF-1' })).toBe(200);
});

test('[PERM] Crew › all jobs read-only, no stage moves, can take and upload photos on any job', async ({ page, signIn, api }) => {
  const w = await world(api);
  await signIn(w.crew.id);
  await page.goto(`/?storm=${w.storm}`);
  await expect(page.getByTestId('job-card')).toHaveCount(2);
  await expect(page.getByLabel(`Stage for ${w.own.name}`)).toBeDisabled();
  await expect(page.getByRole('link', { name: '+ New lead' })).toHaveCount(0);
  await page.goto(`/jobs/${w.other.jobId}`);
  await expect(page.getByLabel('Job stage')).toBeDisabled();
  await openDetails(page);
  await expect(page.getByLabel('Insurance company')).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Insurance details' }).getByRole('button', { name: 'Save' })).toHaveCount(0);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles('tests/fixtures/roof-4.jpg');
  await expect(page.getByTestId('photo-thumb')).toHaveCount(1);
  expect((await api.photos(w.other.jobId))[0].takenByName).toBe(w.crew.name);
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByRole('button', { name: 'Upload file' })).toHaveCount(0);
  await page.goto('/contacts');
  await expect(page.getByRole('link', { name: '+ New contact' })).toHaveCount(0);
  const crew = api.as(w.crew.id);
  expect(await crew.status('post', `/api/jobs/${w.own.jobId}/stage`, { stage: 'claim_filed' })).toBe(403);
  expect(await crew.status('put', `/api/jobs/${w.own.jobId}`, { claimNumber: 'x' })).toBe(403);
  expect(await crew.status('post', '/api/contacts', { firstName: 'x' })).toBe(403);
  expect(await crew.status('get', '/api/feed')).toBe(403);
});

test.describe('site password', () => {
  let server: ChildProcess;
  let port: number;
  let dataDir: string;

  test.beforeAll(async ({}, info) => {
    port = 4300 + info.workerIndex * 7 + Math.floor(Math.random() * 6);
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-site-'));
    server = spawn(process.execPath, ['dist/server.mjs'], {
      env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), LOG: '0', SITE_PASSWORD: 'hail-season' },
      stdio: 'ignore',
    });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`http://localhost:${port}/api/health`)).ok) return;
      } catch {
        /* starting */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('site-password server did not start');
  });
  test.afterAll(() => {
    server?.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // The wrong-password attempt answers 401, which the browser logs.
  test.use({ allowConsole: /401 \(Unauthorized\)/ });

  test('[A01] Site password › Continue asks once per device; share links skip it', async ({ page, browser }) => {
    const base = `http://localhost:${port}`;
    await page.goto(base);
    await expect(page.getByRole('heading', { name: 'NC Farmer Roofing CRM' })).toBeVisible();
    // The API refuses customer data until the password is entered.
    expect((await page.request.get(`${base}/api/contacts`, { headers: { cookie: 'uid=1' } })).status()).toBe(401);
    await page.getByLabel('Password').fill('wrong');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toHaveText('That password is not right.');
    await page.getByLabel('Password').fill('hail-season');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: "Who's using this?" })).toBeVisible();
    await page.getByRole('button', { name: /Nicholas Falk/ }).click();
    await expect(page.getByTestId('current-user')).toBeVisible();
    // Remembered on this device.
    await page.reload();
    await expect(page.getByTestId('current-user')).toBeVisible();

    // Share links work in a fresh browser without the password.
    const contact = await (await page.request.post(`${base}/api/contacts`, {
      data: { firstName: 'Share', lastName: 'Skip', phone: '9195550000', leadSource: 'referral', assignedRepId: 1, street: '1 A St', city: 'Raleigh', state: 'NC', zip: '27601', force: true },
    })).json();
    const link = await (await page.request.post(`${base}/api/jobs/${contact.jobId}/share-links`, { data: {} })).json();
    const guest = await browser.newContext({ serviceWorkers: 'block' });
    const g = await guest.newPage();
    await g.goto(`${base}${link.path}`);
    await expect(g.getByRole('heading', { name: '1 A St, Raleigh, NC 27601' })).toBeVisible();
    await guest.close();
  });
});
