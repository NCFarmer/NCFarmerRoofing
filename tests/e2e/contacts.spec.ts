import { test, expect, OWNER, REP, uid, rand7 } from './fixtures';

test('[R08] Contacts › Search box filters by name, phone or address as you type', async ({ page, signIn, api }) => {
  const tag = uid();
  const phone = `336${rand7()}`;
  const c = await api.contact({ firstName: 'Search', lastName: `Target${tag}`, phone, street: `77 Lantern${tag} Way` });
  await api.contact({ firstName: 'Other', lastName: `Person${tag}` });
  await signIn(OWNER);
  await page.goto('/contacts');
  const box = page.getByLabel('Search contacts');
  const rows = page.getByTestId('contact-row');

  await box.fill(`Target${tag}`);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(c.name);

  await box.fill(phone.slice(3)); // last 7 digits
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(c.name);

  await box.fill(`lantern${tag}`);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(c.name);

  await box.fill(tag);
  await expect(rows).toHaveCount(2);
});

test('[R09] Contacts › My leads / All contacts toggle (reps)', async ({ page, signIn, api }) => {
  const rep2 = await api.user(`Rep ${uid()}`, 'rep');
  const first = `Tog${uid()}`; // a name only these two share, so the list stays short
  const mine = await api.contact({ assignedRepId: REP, firstName: first });
  const theirs = await api.contact({ assignedRepId: rep2.id, firstName: first });
  await signIn(REP);
  await page.goto('/contacts');
  const toggle = page.getByRole('group', { name: 'Which contacts' });
  await expect(toggle.getByRole('button', { name: 'My leads' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Search contacts').fill(first);
  await expect(page.getByTestId('contact-row').filter({ hasText: mine.name })).toHaveCount(1);
  await expect(page.getByTestId('contact-row').filter({ hasText: theirs.name })).toHaveCount(0);
  await toggle.getByRole('button', { name: 'All contacts' }).click();
  await expect(page.getByTestId('contact-row').filter({ hasText: theirs.name })).toHaveCount(1);
  await expect(page.getByTestId('contact-row').filter({ hasText: mine.name })).toHaveCount(1);
  await toggle.getByRole('button', { name: 'My leads' }).click();
  await expect(page.getByTestId('contact-row').filter({ hasText: theirs.name })).toHaveCount(0);
});

test('[R10] Contacts › Filters (rep, source, storm tag, stage, archived) narrow the list and combine; [A03] Clear', async ({ page, signIn, api }) => {
  const storm = `Storm-${uid()}`;
  const rep2 = await api.user(`Rep ${uid()}`, 'rep');
  const a = await api.contact({ stormTag: storm, leadSource: 'online', assignedRepId: REP });
  const b = await api.contact({ stormTag: storm, leadSource: 'referral', assignedRepId: rep2.id });
  const c = await api.contact({ stormTag: storm, leadSource: 'online', assignedRepId: rep2.id });
  await api.json('post', `/api/jobs/${c.jobId}/stage`, { stage: 'denied' });
  const d = await api.contact({ stormTag: storm, leadSource: 'online', assignedRepId: REP });
  await api.json('post', `/api/contacts/${d.id}/archive`);

  await signIn(OWNER);
  await page.goto('/contacts');
  const f = page.getByRole('group', { name: 'Contact filters' });
  const rows = page.getByTestId('contact-row');
  await f.getByLabel('Filter by storm tag').selectOption(storm);
  await expect(rows).toHaveCount(3);
  await f.getByLabel('Filter by lead source').selectOption('online');
  await expect(rows).toHaveCount(2);
  await f.getByLabel('Filter by rep').selectOption(String(rep2.id));
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(c.name);
  await f.getByLabel('Filter by rep').selectOption('');
  await f.getByLabel('Filter by stage').selectOption('new_lead');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(a.name);
  await f.getByLabel('Filter by stage').selectOption('');
  await f.getByLabel('Archived').click();
  await expect(f.getByLabel('Archived')).toBeChecked();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(d.name);
  await f.getByRole('button', { name: 'Clear' }).click();
  await expect(f.getByLabel('Archived')).not.toBeChecked();
  await page.getByLabel('Search contacts').fill(storm.slice(6));
  // Search doesn't cover storm tags, so with filters cleared nothing matches the tag text.
  await expect(rows).toHaveCount(0);
  await page.getByLabel('Search contacts').fill('');
  await expect(rows.filter({ hasText: b.name })).toHaveCount(1);
});

test('[R11] Contacts › + New contact opens the new contact form', async ({ page, signIn }) => {
  await signIn(OWNER);
  await page.goto('/contacts');
  await page.getByRole('link', { name: '+ New contact' }).click();
  await expect(page).toHaveURL(/\/contacts\/new$/);
  await expect(page.getByRole('heading', { name: 'New contact' })).toBeVisible();
});

test.describe('contact form', () => {
  async function fill(page: import('@playwright/test').Page, v: Record<string, string>) {
    if (v.first) await page.getByLabel('First name *').fill(v.first);
    if (v.last) await page.getByLabel('Last name').fill(v.last);
    if (v.phone) await page.getByLabel('Phone', { exact: true }).fill(v.phone);
    if (v.source) await page.getByLabel('Lead source *').selectOption(v.source);
    if (v.storm) await page.getByLabel('Storm tag').fill(v.storm);
    if (v.street) await page.getByLabel('Street *').fill(v.street);
    if (v.city) await page.getByLabel('City *').fill(v.city);
    if (v.zip) await page.getByLabel('ZIP *').fill(v.zip);
  }

  test('[R12] Contact form › Save validates, saves, and opens the contact with a New lead job', async ({ page, signIn, api }) => {
    await signIn(REP);
    await page.goto('/contacts/new');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('alert')).toContainText('Please fill in: First name, Lead source, Street, City, ZIP.');
    const tag = uid();
    const phone = `919${rand7()}`;
    await fill(page, { first: 'Nina', last: `Form${tag}`, phone, source: 'storm_canvass', storm: `S-${tag}`, street: `12 ${tag} Creek Ln`, city: 'Cary', zip: '27513' });
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/\/contacts\/\d+$/);
    await expect(page.getByRole('heading', { name: `Nina Form${tag}` })).toBeVisible();
    const id = Number(page.url().split('/').pop());
    const saved = await api.json('get', `/api/contacts/${id}`);
    expect(saved).toMatchObject({ phone, leadSource: 'storm_canvass', stormTag: `S-${tag}`, assignedRepId: REP });
    expect(saved.properties[0]).toMatchObject({ street: `12 ${tag} Creek Ln`, city: 'Cary', state: 'NC', zip: '27513' });
    expect(saved.properties[0].jobs[0].stage).toBe('new_lead');
  });

  test('[R12] Contact form › Last name and phone can be left blank', async ({ page, signIn }) => {
    await signIn(REP);
    await page.goto('/contacts/new');
    const tag = uid();
    await fill(page, { first: `Solo${tag}`, source: 'referral', street: `14 ${tag} Blank Ln`, city: 'Cary', zip: '27513' });
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/\/contacts\/\d+$/);
    await expect(page.getByRole('heading', { name: `Solo${tag}` })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Call' })).toHaveCount(0);
  });

  test('[R13] Contact form › Open existing (duplicate by phone) opens the match without saving', async ({ page, signIn, api }) => {
    const existing = await api.contact();
    await signIn(OWNER);
    await page.goto('/contacts/new');
    const tag = uid();
    await fill(page, { first: 'Dup', last: `Phone${tag}`, phone: `(${existing.phone.slice(0, 3)}) ${existing.phone.slice(3, 6)}-${existing.phone.slice(6)}`, source: 'referral', street: `1 ${tag} Unique Rd`, city: 'Raleigh', zip: '27601' });
    await page.getByRole('button', { name: 'Save' }).click();
    const warning = page.getByRole('alert', { name: 'Possible duplicate' });
    await expect(warning).toContainText(existing.name);
    await expect(warning).toContainText('Same phone');
    await warning.getByRole('button', { name: 'Open existing' }).click();
    await expect(page).toHaveURL(new RegExp(`/contacts/${existing.id}$`));
    const list = await api.json<any[]>('get', `/api/contacts?q=Phone${tag}`);
    expect(list).toHaveLength(0);
  });

  test('[R14] Contact form › Save anyway (duplicate by address) saves the new contact', async ({ page, signIn, api }) => {
    const existing = await api.contact();
    await signIn(OWNER);
    await page.goto('/contacts/new');
    const tag = uid();
    await fill(page, { first: 'Dup', last: `Addr${tag}`, phone: `919${rand7()}`, source: 'referral', street: existing.street.replace('Rd', 'Road'), city: 'Raleigh', zip: '27601' });
    await page.getByRole('button', { name: 'Save' }).click();
    const warning = page.getByRole('alert', { name: 'Possible duplicate' });
    await expect(warning).toContainText('Same address');
    await warning.getByRole('button', { name: 'Save anyway' }).click();
    await expect(page.getByRole('heading', { name: `Dup Addr${tag}` })).toBeVisible();
    expect(await api.json<any[]>('get', `/api/contacts?q=Addr${tag}`)).toHaveLength(1);
  });

  test('[R15] Contact form › Cancel leaves without saving', async ({ page, signIn, api }) => {
    await signIn(OWNER);
    await page.goto('/contacts/new');
    const tag = uid();
    await fill(page, { first: 'Cancel', last: `Me${tag}`, phone: `919${rand7()}`, source: 'online', street: '1 Nowhere St', city: 'Raleigh', zip: '27601' });
    await page.getByRole('link', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/\/contacts$/);
    expect(await api.json<any[]>('get', `/api/contacts?q=Me${tag}`)).toHaveLength(0);
  });
});

test.describe('contact page', () => {
  test('[R16] Contact page › Call / Text open tel: and sms: with the number', async ({ page, signIn, api }) => {
    const c = await api.contact({ phone: '(919) 555-7788' });
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    await expect(page.getByRole('link', { name: 'Call' })).toHaveAttribute('href', 'tel:9195557788');
    await expect(page.getByRole('link', { name: 'Text' })).toHaveAttribute('href', 'sms:9195557788');
  });

  test('[R17] Contact page › Directions opens Google Maps directions in a new tab', async ({ page, signIn, api, context }) => {
    const c = await api.contact();
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    const link = page.getByTestId('property').getByRole('link', { name: 'Directions' });
    const expected = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${c.street}, Raleigh, NC 27601`)}`;
    await expect(link).toHaveAttribute('href', expected);
    await expect(link).toHaveAttribute('target', '_blank');
    // Clicking opens a new tab at that URL (the request itself is stubbed: tests stay offline from Google).
    await context.route('https://www.google.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>maps</title>' }));
    const [popup] = await Promise.all([context.waitForEvent('page'), link.click()]);
    await popup.waitForLoadState();
    expect(popup.url()).toBe(expected);
  });

  test('[R18] Contact page › Edit opens the form with current values and saves changes', async ({ page, signIn, api }) => {
    const c = await api.contact({ email: 'old@example.com', notes: 'Old note' });
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Edit contact' })).toBeVisible();
    await expect(page.getByLabel('First name *')).toHaveValue('Pat');
    await expect(page.getByLabel('Phone', { exact: true })).toHaveValue(c.phone);
    await expect(page.getByLabel('Email')).toHaveValue('old@example.com');
    await expect(page.getByLabel('Notes')).toHaveValue('Old note');
    await page.getByLabel('First name *').fill('Patricia');
    await page.getByLabel('Email').fill('new@example.com');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: `Patricia ${c.lastName}` })).toBeVisible();
    expect(await api.json('get', `/api/contacts/${c.id}`)).toMatchObject({ firstName: 'Patricia', email: 'new@example.com' });
  });

  test('[R19] Contact page › Archive (with confirm) and Restore', async ({ page, signIn, api }) => {
    const c = await api.contact();
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    await page.getByRole('button', { name: 'Archive' }).click();
    const dialog = page.getByRole('dialog', { name: 'Archive contact?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect((await api.json('get', `/api/contacts/${c.id}`)).archived).toBe(false);
    await page.getByRole('button', { name: 'Archive' }).click();
    await page.getByRole('dialog', { name: 'Archive contact?' }).getByRole('button', { name: 'Archive' }).click();
    await expect(page.getByText('Archived', { exact: true })).toBeVisible();
    expect((await api.json('get', `/api/contacts/${c.id}`)).archived).toBe(true);
    expect((await api.json<any[]>('get', '/api/jobs')).some((j) => j.id === c.jobId)).toBe(false);
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByRole('button', { name: 'Archive' })).toBeVisible();
    expect((await api.json('get', `/api/contacts/${c.id}`)).archived).toBe(false);
  });

  test('[R20] Contact page › + Add property adds a property with its first job in New lead', async ({ page, signIn, api }) => {
    const c = await api.contact();
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    await page.getByRole('button', { name: '+ Add property' }).click();
    await page.getByLabel('Street').fill('500 Rental Ave');
    await page.getByLabel('City').fill('Durham');
    await page.getByLabel('ZIP').fill('27701');
    await page.getByRole('button', { name: 'Add property' }).click();
    await expect(page.getByTestId('property')).toHaveCount(2);
    await expect(page.getByTestId('property').nth(1)).toContainText('500 Rental Ave, Durham, NC 27701');
    await expect(page.getByTestId('property').nth(1).getByTestId('job-row')).toContainText('New lead');
  });

  test('[R21] Contact page › + Another job asks first, then adds a job to the chosen property', async ({ page, signIn, api }) => {
    const c = await api.contact();
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    // Cancel: nothing is created (this is how the accidental duplicate happened before).
    await page.getByTestId('property').getByRole('button', { name: '+ Another job' }).click();
    const dlg = page.getByRole('dialog', { name: 'Start another job here?' });
    await expect(dlg).toContainText('already has a job');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    expect((await api.json('get', `/api/contacts/${c.id}`)).properties[0].jobs).toHaveLength(1);
    await page.getByTestId('property').getByRole('button', { name: '+ Another job' }).click();
    await dlg.getByRole('button', { name: 'Add another job' }).click();
    await expect(page).toHaveURL(/\/jobs\/\d+$/);
    const detail = await api.json('get', `/api/contacts/${c.id}`);
    expect(detail.properties[0].jobs).toHaveLength(2);
    expect(detail.properties[0].jobs[1].stage).toBe('new_lead');
    expect(page.url()).toContain(`/jobs/${detail.properties[0].jobs[1].id}`);
  });

  test('[R22] Contact page › Job row opens that job', async ({ page, signIn, api }) => {
    const c = await api.contact();
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    await page.getByTestId('job-row').first().click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${c.jobId}`));
    await expect(page.getByText(`Job #${c.jobId}`)).toBeVisible();
  });

  test('[A04] Contact page › Edit address saves the property address', async ({ page, signIn, api }) => {
    const c = await api.contact();
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    await page.getByRole('button', { name: 'Edit address' }).click();
    await page.getByLabel('Street').fill('742 Corrected Ct');
    await page.getByRole('button', { name: 'Save address' }).click();
    await expect(page.getByTestId('property')).toContainText('742 Corrected Ct, Raleigh, NC 27601');
    expect((await api.json('get', `/api/contacts/${c.id}`)).properties[0].street).toBe('742 Corrected Ct');
  });

  test('[A05] Contact page › lists files across all jobs with Preview and Download', async ({ page, signIn, api }) => {
    const c = await api.contact();
    const job2 = await api.json('post', `/api/properties/${c.propertyId}/jobs`);
    await api.document(c.jobId, 'permit');
    await api.document(job2.jobId, 'material_order', 'roof-4.jpg', 'image/jpeg');
    await signIn(OWNER);
    await page.goto(`/contacts/${c.id}`);
    const files = page.getByTestId('contact-file');
    await expect(files).toHaveCount(2);
    await expect(files.filter({ hasText: `Job #${c.jobId}` })).toContainText('Permit');
    await expect(files.filter({ hasText: `Job #${job2.jobId}` })).toContainText('Material order');
    await files.filter({ hasText: 'Permit' }).getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByTestId('pdf-pages')).toHaveAttribute('data-pages', '2');
    await page.getByRole('button', { name: 'Close' }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), files.filter({ hasText: 'Permit' }).getByRole('link', { name: 'Download' }).click()]);
    expect(download.suggestedFilename()).toBe('sample.pdf');
  });
});
