import { test, expect, OWNER, REP, uid, expectNoHorizontalScroll, isPhone } from './fixtures';

test('[R01] User picker › User name button sets the current user', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: "Who's using this?" })).toBeVisible();
  await page.getByRole('button', { name: /Paxton Merriss/ }).click();
  await expect(page.getByRole('heading', { name: "Who's using this?" })).toBeHidden();
  await expect(page.getByTestId('current-user')).toContainText('Paxton Merriss');
  // Remembered by cookie on this device.
  await page.reload();
  await expect(page.getByTestId('current-user')).toContainText('Paxton Merriss');
  // Tapping the name reopens the picker; picking another user switches.
  await page.getByTestId('current-user').click();
  await page.getByRole('button', { name: /Nicholas Falk/ }).click();
  await expect(page.getByTestId('current-user')).toContainText('Nicholas Falk');
});

test('[A02] User picker › Keep using the current user closes without switching', async ({ page, signIn }) => {
  await signIn(REP);
  await page.goto('/contacts');
  await page.getByTestId('current-user').click();
  await page.getByRole('button', { name: 'Keep using Paxton Merriss' }).click();
  await expect(page.getByRole('heading', { name: "Who's using this?" })).toBeHidden();
  await expect(page.getByTestId('current-user')).toContainText('Paxton Merriss');
});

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
  const c = await api.contact({ notes: 'A long note '.repeat(40), stormTag: `Storm ${uid()}` });
  await api.photo(c.jobId);
  await api.document(c.jobId, 'permit');
  await signIn(OWNER);
  for (const url of ['/', '/?view=list', '/contacts', '/contacts/new', `/contacts/${c.id}`, `/contacts/${c.id}/edit`, `/jobs/${c.jobId}`, `/jobs/${c.jobId}?tab=files`, `/jobs/${c.jobId}?tab=history`, `/jobs/${c.jobId}/report`, '/feed', '/settings', '/settings/import']) {
    await page.goto(url);
    await page.waitForLoadState('networkidle');
    await expectNoHorizontalScroll(page);
  }
});
