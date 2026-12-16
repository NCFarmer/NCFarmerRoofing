import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Papa from 'papaparse';
import { test, expect, OWNER, REP, FIX, uid, withLock, authCookie } from './fixtures';
import { pdfImageCount, pdfText } from '../unit/pdf-utils';

test.describe('feed', () => {
  // The feed shows every job's latest photos; a photo another test deletes at the same moment answers 404.
  test.use({ allowConsole: /status of 404/ });
test('[R46] Photos feed › Photo tap opens it in its job', async ({ page, signIn, api }) => {
  const c = await api.contact();
  const p = await api.photo(c.jobId, 'roof-5.jpg');
  await signIn(OWNER);
  await page.goto('/feed');
  const item = page.locator(`a[href="/jobs/${c.jobId}?tab=photos&photo=${p.id}"]`);
  await expect(item).toContainText(c.name);
  await item.click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${c.jobId}\\?tab=photos&photo=${p.id}`));
  await expect(page.getByTestId('viewer-image')).toHaveAttribute('data-photo-id', String(p.id));
});
});

test('[R47] Settings › Users: Add (temporary password), Edit, Role, Deactivate (confirm); [A13] Reactivate', async ({ page, signIn, api }) => {
  const tag = uid();
  const name = `Casey ${tag}`;
  await signIn(OWNER);
  await page.goto('/settings');
  const users = page.getByRole('region', { name: 'Users' });
  const add = users.getByRole('form', { name: 'Add user' });
  await add.getByLabel('New user name').fill(name);
  await add.getByLabel('Role', { exact: true }).selectOption('crew');
  await add.getByLabel('Username (optional)').fill(`casey${tag}`);
  await add.getByLabel('Email (optional)').fill(`casey${tag}@example.com`);
  await add.getByRole('button', { name: 'Add user' }).click();

  // The temporary password is shown once, to pass on.
  const dlg = page.getByRole('dialog', { name: `Temporary password for ${name}` });
  await expect(dlg.getByTestId('temp-username')).toHaveText(`casey${tag}`);
  await expect(dlg.getByTestId('temp-password')).toHaveText(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  await dlg.getByRole('button', { name: 'Done' }).click();
  const row = users.getByTestId('user-row').filter({ hasText: name });
  await expect(row).toContainText('Temporary password');
  let u = (await api.json<any[]>('get', '/api/users')).find((x) => x.name === name);
  expect(u).toMatchObject({ role: 'crew', active: true, username: `casey${tag}`, email: `casey${tag}@example.com`, mustChangePassword: true });

  // A photo they took keeps their name after deactivation.
  const c = await api.contact();
  await api.json('post', `/api/jobs/${c.jobId}/stage`, { stage: 'job_scheduled' }); // a build, so the crew login can add to it
  await api.as(u.id).photo(c.jobId);

  await row.getByRole('button', { name: 'Edit' }).click();
  const editing = users.getByTestId('user-row').filter({ has: page.getByLabel('Username', { exact: true }) });
  await editing.getByLabel('Name', { exact: true }).fill(`${name} Jr`);
  await editing.getByLabel('Username', { exact: true }).fill(`caseyjr${tag}`);
  await editing.getByRole('button', { name: 'Save' }).click();
  const renamed = users.getByTestId('user-row').filter({ hasText: `${name} Jr` });
  await expect(renamed).toContainText(`caseyjr${tag}`);

  await renamed.getByLabel(`Role for ${name} Jr`).selectOption('office');
  await expect.poll(async () => (await api.json<any[]>('get', '/api/users')).find((x) => x.id === u.id).role).toBe('office');

  await renamed.getByRole('button', { name: 'Deactivate' }).click();
  const confirm = page.getByRole('dialog', { name: `Deactivate ${name} Jr?` });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect((await api.json<any[]>('get', '/api/users')).find((x) => x.id === u.id).active).toBe(true);
  await renamed.getByRole('button', { name: 'Deactivate' }).click();
  await confirm.getByRole('button', { name: 'Deactivate' }).click();
  await expect(renamed).toContainText('Deactivated');
  u = (await api.json<any[]>('get', '/api/users')).find((x) => x.id === u.id);
  expect(u).toMatchObject({ name: `${name} Jr`, role: 'office', active: false, devices: 0 });
  expect((await api.photos(c.jobId))[0].takenByName).toBe(`${name} Jr`);

  await renamed.getByRole('button', { name: 'Reactivate' }).click();
  await expect(renamed).not.toContainText('Deactivated');
  expect((await api.json<any[]>('get', '/api/users')).find((x) => x.id === u.id).active).toBe(true);
});

test.describe('online payments', () => {
  // A rejected key is a 400 answer, which the browser logs.
  test.use({ allowConsole: /status of 400/ });
  test('[A31] Settings › Online payments (Stripe): key is checked before connecting', async ({ page, signIn }) => {
    // Not alongside the deposit test, which pretends Stripe is connected.
    await withLock('stripe', async () => {
    await signIn(OWNER);
    await page.goto('/settings');
    const section = page.getByRole('region', { name: 'Online payments' });
    await expect(section).toContainText('Online payments (Stripe)');
    const connect = section.getByRole('button', { name: 'Connect' });
    await expect(connect).toBeDisabled();
    await section.getByLabel('Stripe secret key').fill('pk_test_abcdefghijklmnop');
    await connect.click();
    await expect(page.getByText('That is the publishable key')).toBeVisible();
    await expect(section.getByTestId('stripe-status')).toHaveCount(0);
    });
  });
});

test('[R48] Settings › Company name, address and logo + Save are used on photo reports', async ({ page, signIn, api }) => {
  await withLock('company-settings', async () => {
    const tag = uid();
    const c = await api.contact();
    const p = await api.photo(c.jobId);
    await signIn(OWNER);
    await page.goto('/settings');
    const company = page.getByRole('region', { name: 'Company' });
    // The name stays the same (other tests running alongside expect it); the address is made unique.
    await company.getByLabel('Company name').fill('NC Farmer Roofing');
    await company.getByLabel('Company address').fill(`${tag} Commerce Dr, Raleigh, NC 27604`);
    await company.getByLabel('Logo').setInputFiles(path.join(FIX, 'logo.png'));
    await expect(company.getByTestId('logo-preview')).toBeVisible();
    await company.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Company details saved')).toBeVisible();
    const s = await api.json('get', '/api/settings');
    expect(s).toMatchObject({ companyName: 'NC Farmer Roofing', companyAddress: `${tag} Commerce Dr, Raleigh, NC 27604` });
    expect(s.logoUrl).toBeTruthy();
    await page.reload();
    await expect(company.getByLabel('Company address')).toHaveValue(`${tag} Commerce Dr, Raleigh, NC 27604`);
    await expect.poll(() => company.getByTestId('logo-preview').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

    // The next report carries them.
    const doc = await api.json('post', `/api/jobs/${c.jobId}/report`, { items: [{ photoId: p.id, caption: 'x' }] });
    const pdf = Buffer.from(await (await api.ctx.get(`/api/documents/${doc.id}/file`, { headers: { cookie: authCookie(OWNER) } })).body());
    const text = await pdfText(pdf);
    expect(text).toContain('NC Farmer Roofing');
    expect(text).toContain(`${tag} Commerce Dr, Raleigh, NC 27604`);
    expect(await pdfImageCount(pdf)).toBe(2); // the photo and the logo
    await api.json('put', '/api/settings', { companyName: 'NC Farmer Roofing', companyAddress: '801 Hadley Rd, Raleigh, NC 27610', companyPhone: '919-691-5444', companyWebsite: 'NCFarmerRoofing.com' });
  });
});

/** Writes to a plain ASCII temp path (Playwright can't attach files from paths with characters like "›"). */
function csvFile(content: string) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-csv-')), 'people.csv');
  fs.writeFileSync(file, content);
  return file;
}

/** The fixture with phone numbers and house numbers made unique to this test run, so parallel runs don't collide. */
function uniqueFixture() {
  const csv = fs.readFileSync(path.join(FIX, 'pipedrive-people.csv'), 'utf8');
  const parsed = Papa.parse<string[]>(csv, { skipEmptyLines: true });
  const [header, ...rows] = parsed.data;
  const area = String(200 + Math.floor(Math.random() * 700));
  const prefix = String(200 + Math.floor(Math.random() * 700));
  const phoneCols = header.map((h, i) => (h.includes('Phone') ? i : -1)).filter((i) => i >= 0);
  const house = header.indexOf('Person - Address - House number');
  const full = header.indexOf('Person - Address - Full/combined address');
  const shift = String(10000 + Math.floor(Math.random() * 80000));
  for (const r of rows) {
    for (const i of phoneCols) r[i] = r[i].replace(/919/g, area).replace(/555/g, prefix);
    if (r[house]) r[house] = `${shift}${r[house]}`;
    if (r[full]) r[full] = r[full].replace(/^(\d+)/, `${shift}$1`);
  }
  // Row 2 only has a one-line address.
  return { csv: Papa.unparse([header, ...rows]), area, prefix, shift, rows };
}

test('[R49] Settings › Import contacts (CSV): mapping with 10-row preview, duplicates, summary', async ({ page, signIn, api }) => {
  const fx = uniqueFixture();
  // Existing contacts that rows 4 (same phone) and 5 (same address) duplicate.
  await api.contact({ firstName: 'Linda', lastName: 'Carter-Existing', phone: `${fx.area}-${fx.prefix}-0104` });
  await api.contact({ firstName: 'Robert', lastName: 'Hayes-Existing', street: `${fx.shift}300 Maple Avenue`, city: 'Apex', zip: '27502' });
  const file = csvFile(fx.csv);

  await signIn(OWNER);
  await page.goto('/settings');
  await page.getByRole('link', { name: 'Import contacts (CSV)' }).click();
  await expect(page.getByRole('heading', { name: 'Import contacts (CSV)' })).toBeVisible();
  await page.getByTestId('csv-input').setInputFiles(file);

  // Mapping screen with a 10-row preview, guessed from the Pipedrive headers.
  await expect(page.getByText('12 rows')).toBeVisible();
  await expect(page.getByLabel('Column for Phone')).toHaveValue(String(Papa.parse<string[]>(fx.csv).data[0].indexOf('Person - Phone - Mobile')));
  await expect(page.getByLabel('Column for Owner (assigned rep)')).not.toHaveValue('');
  await expect(page.getByTestId('import-preview').locator('tbody tr')).toHaveCount(10);
  await expect(page.getByTestId('import-preview')).toContainText('Marcus');
  // Also map lead source explicitly (already guessed) and leave Notes unmapped.
  await page.getByLabel('Column for Notes').selectOption('');
  await page.getByRole('button', { name: 'Next: check for duplicates' }).click();

  await expect(page.getByTestId('check-summary')).toHaveText('6 ready · 3 possible duplicates · 3 with problems');
  const dupes = page.getByTestId('dupe-row');
  await expect(dupes).toHaveCount(3);
  await expect(dupes.filter({ hasText: 'Row 4' })).toContainText('same phone');
  await expect(dupes.filter({ hasText: 'Row 5' })).toContainText('same address');
  await expect(dupes.filter({ hasText: 'Row 6' })).toContainText('row 1 in this file');
  // Import row 5 anyway; skip the others (default).
  await page.getByRole('radiogroup', { name: 'Row 5 decision' }).getByLabel('Import anyway').check();
  await page.getByRole('button', { name: 'Import', exact: true }).click();

  const result = page.getByRole('region', { name: 'Import result' });
  await expect(result).toContainText('Imported: 7');
  await expect(result).toContainText('Skipped: 2');
  await expect(result).toContainText('Failed: 3');
  const failed = page.getByTestId('failed-list');
  // Row 7 (Sam Price) has no phone, which is allowed.
  await expect(failed).not.toContainText('Sam Price');
  await expect(failed).toContainText('Row 8: Please fill in: First name.');
  await expect(failed).toContainText('Row 9 (Olivia Grant)');
  await expect(failed).toContainText('ZIP');
  await expect(failed).toContainText('Row 10 (Henry Moss): Please fill in: Street, City, State, ZIP.');

  // Mapped correctly, each with a New lead job and lead source mapped or "other".
  const marcus = (await api.json<any[]>('get', `/api/contacts?q=${fx.area}${fx.prefix}0101`))[0];
  expect(marcus).toMatchObject({ firstName: 'Marcus', lastName: 'Bell', email: 'marcus.bell@example.com', leadSource: 'door_knock', assignedRepId: REP });
  expect(marcus.properties[0]).toMatchObject({ street: `${fx.shift}1204 Oak Ridge Dr`, city: 'Raleigh', state: 'NC', zip: '27609' });
  expect(marcus.properties[0].jobs[0].stage).toBe('new_lead');
  const greg = (await api.json<any[]>('get', `/api/contacts?q=${fx.area}${fx.prefix}0103`))[0];
  expect(greg).toMatchObject({ firstName: 'Greg', lastName: "O'Neil", leadSource: 'other', assignedRepId: OWNER });
  expect(await api.json<any[]>('get', `/api/contacts?q=${fx.area}${fx.prefix}0106`)).toHaveLength(0); // skipped in-file duplicate

  await page.getByRole('button', { name: 'Import another file' }).click();
  await expect(page.getByText('Choose CSV file')).toBeVisible();
});

test('[A14] Import › Back to mapping and Start over', async ({ page, signIn }) => {
  const fx = uniqueFixture();
  const file = csvFile(fx.csv);
  await signIn(OWNER);
  await page.goto('/settings/import');
  await page.getByTestId('csv-input').setInputFiles(file);
  await page.getByRole('button', { name: 'Next: check for duplicates' }).click();
  await page.getByRole('button', { name: 'Back to mapping' }).click();
  await expect(page.getByTestId('import-preview')).toBeVisible();
  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByText('Choose CSV file')).toBeVisible();
});

test('[A35] Settings › Live spreadsheet: Turn on, Copy for Google Sheets, Copy link, Include phone numbers, Make new links, Turn off', async ({ page, signIn, api, context, request }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
  await withLock('sheets', async () => {
    await signIn(OWNER);
    await page.goto('/settings');
    const section = page.getByRole('region', { name: 'Live spreadsheet' });
    await expect(section.getByRole('button', { name: /Turn on spreadsheet links|Make new links/ })).toBeVisible();
    if (await section.getByRole('button', { name: 'Turn off' }).isVisible()) {
      await section.getByRole('button', { name: 'Turn off' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Turn off' }).click();
    }
    await section.getByRole('button', { name: 'Turn on spreadsheet links' }).click();
    await expect(section.getByTestId('sheet-link')).toHaveCount(5);
    await expect(section.getByTestId('sheet-link').nth(1)).toContainText('Jobs: every job');
    await section.getByTestId('sheet-link').nth(1).getByRole('button', { name: 'Copy for Google Sheets' }).click();
    await expect(page.getByText('Google Sheets formula copied')).toBeVisible();

    const first = await api.json<{ links: { sheet: string; url: string }[] }>('get', '/api/settings/sheets');
    const jobsUrl = new URL(first.links.find((l) => l.sheet === 'jobs')!.url).pathname;
    const res = await request.get(jobsUrl); // no sign-in, like Google
    expect(res.status()).toBe(200);
    expect(await res.text()).toMatch(/^Job ID,Contact ID,Homeowner/);

    await section.getByLabel(/Include homeowner phone numbers/).check();
    await expect.poll(async () => (await api.json('get', '/api/settings/sheets')).contactInfo).toBe(true);
    await section.getByLabel(/Include homeowner phone numbers/).uncheck();

    await section.getByRole('button', { name: 'Make new links' }).click();
    await page.getByRole('dialog', { name: 'Make new spreadsheet links?' }).getByRole('button', { name: 'Make new links' }).click();
    await expect.poll(async () => (await request.get(jobsUrl)).status()).toBe(404);

    await section.getByRole('button', { name: 'Turn off' }).click();
    await page.getByRole('dialog', { name: 'Turn off spreadsheet links?' }).getByRole('button', { name: 'Turn off' }).click();
    await expect(section.getByRole('button', { name: 'Turn on spreadsheet links' })).toBeVisible();
  });
});
