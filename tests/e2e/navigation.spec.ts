import { test, expect, OWNER, REP, uid, expectNoHorizontalScroll, isPhone } from './fixtures';

test('[R51] Navigation › Board, Contacts, Photos feed, Settings (owner only)', async ({ page, signIn }) => {
  await signIn(OWNER);
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'Contacts' }).click();
  await expect(page.getByRole('heading', { name: 'Contacts' })).toBeVisible();
  await nav.getByRole('link', { name: /Photos/ }).click();
  await expect(page.getByRole('heading', { name: 'Photos feed' })).toBeVisible();
  await nav.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await nav.getByRole('link', { name: 'Board' }).click();
  await expect(page.getByRole('heading', { name: 'Board' })).toBeVisible();
  // Bottom bar on phones, sidebar on desktop.
  const box = await nav.boundingBox();
  if (isPhone(page)) expect(box!.y).toBeGreaterThan(700);
  else expect(box!.x).toBeLessThan(250);
});

test('[R51] Navigation › reps do not see Photos feed or Settings', async ({ page, signIn }) => {
  await signIn(REP);
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Board' })).toBeVisible();
  await expect(nav.getByRole('link', { name: /Photos/ })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await page.goto('/settings');
  await expect(page.getByText('Only owners can open this page.')).toBeVisible();
});

test('[LAYOUT] No horizontal scrolling on any main screen', async ({ page, signIn, api }) => {
  test.slow(); // visits every screen in turn
  const c = await api.contact({ notes: 'A long note '.repeat(40), stormTag: `Storm ${uid()}` });
  const inv = await api.json('post', `/api/jobs/${c.jobId}/invoices`);
  await api.photo(c.jobId);
  await api.document(c.jobId, 'permit');
  await signIn(OWNER);
  for (const url of ['/', '/?view=list', '/contacts', '/contacts/new', `/contacts/${c.id}`, `/contacts/${c.id}/edit`, `/jobs/${c.jobId}`, `/jobs/${c.jobId}?tab=files`, `/jobs/${c.jobId}?tab=history`, `/jobs/${c.jobId}/report`, '/feed', '/revenue', '/reminders', `/jobs/${c.jobId}?tab=notes`, `/jobs/${c.jobId}?tab=invoices`, `/jobs/${c.jobId}/invoices/${inv.id}`, '/settings', '/settings/import']) {
    await page.goto(url);
    await page.waitForLoadState('networkidle');
    await expectNoHorizontalScroll(page);
  }
});

test('[A30] Navigation › Back button on every page that is not a main tab: contact, job, invoice, edit', async ({ page, signIn, api }) => {
  const c = await api.contact();
  const inv = await api.json('post', `/api/jobs/${c.jobId}/invoices`);
  await signIn(OWNER);
  await page.goto('/contacts');
  const back = page.getByTestId('back-button');
  await expect(back).toHaveCount(0); // main tabs have none
  // Contacts list → contact → its job → an invoice, then Back all the way out.
  await page.getByLabel('Search contacts').fill(c.name);
  await page.getByTestId('contact-row').filter({ hasText: c.name }).getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${c.id}$`));
  await page.getByTestId('job-row').click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${c.jobId}`));
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await page.getByTestId('invoice-row').click();
  await expect(page).toHaveURL(new RegExp(`/invoices/${inv.id}$`));
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${c.jobId}`));
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${c.id}$`));
  await back.click();
  // Back returns to the list, with the search still in place if it had reached the address bar.
  await expect(page).toHaveURL(/\/contacts(\?q=.*)?$/);
  await expect(back).toHaveCount(0);
  // Opened straight onto a page (nothing to go back to): Back goes up a level instead.
  const fresh = await page.context().newPage();
  await fresh.goto(`/contacts/${c.id}/edit`);
  await fresh.getByTestId('back-button').click();
  await expect(fresh).toHaveURL(new RegExp(`/contacts/${c.id}$`));
  await fresh.getByTestId('back-button').click();
  await expect(fresh).toHaveURL(/\/contacts$/);
  await fresh.close();
});
