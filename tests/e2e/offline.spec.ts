import path from 'node:path';
import { test, expect, OWNER, FIX } from './fixtures';

// The real service worker and IndexedDB queue are used here.
test.use({
  serviceWorkers: 'allow',
  allowConsole: /ERR_INTERNET_DISCONNECTED|net::ERR_FAILED|Failed to fetch|Failed to load resource/,
});

const badge = (page: import('@playwright/test').Page) => page.getByTestId('offline-badge');

test('[OFFLINE] Photos added offline survive closing the app and upload when back online', async ({ page, context, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  // First visit installs the service worker; the next load is served through it and cached.
  await page.waitForFunction(async () => !!(await navigator.serviceWorker.ready));
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect(page.getByRole('button', { name: 'Upload' })).toBeVisible();
  await page.waitForLoadState('networkidle');

  await context.setOffline(true);
  await expect(badge(page)).toContainText('Offline');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles([path.join(FIX, 'roof-gps.jpg'), path.join(FIX, 'roof-plain.jpg')]);
  await expect(badge(page)).toContainText('2 waiting');
  await expect(page.getByText('2 photos waiting to upload')).toBeVisible();
  expect(await api.photos(c.jobId)).toHaveLength(0);

  // Close the app and open it again, still offline.
  await page.close();
  const again = await context.newPage();
  await again.goto(`/jobs/${c.jobId}`);
  await expect(badge(again)).toContainText('2 waiting');
  await badge(again).click();
  const panel = again.getByRole('dialog', { name: 'Waiting uploads' });
  await expect(panel.getByRole('list', { name: 'Waiting uploads' }).getByRole('listitem')).toHaveCount(2);
  await expect(panel).toContainText("You're offline");
  await panel.getByRole('button', { name: 'Close' }).first().click();

  // Back online: the queue sends itself.
  await context.setOffline(false);
  await expect.poll(async () => (await api.photos(c.jobId)).length, { timeout: 20_000 }).toBe(2);
  await expect(badge(again)).toBeHidden();
  const photos = await api.photos(c.jobId);
  const gps = photos.find((p) => p.fileName === 'roof-gps.jpg');
  expect(gps).toMatchObject({ takenAt: '2026-05-14T14:23:45.000Z', takenByName: 'Nicholas Falk' });
  await expect(again.getByTestId('photo-thumb')).toHaveCount(2);
});

test('[R50] Offline badge › Tap shows waiting uploads and Retry now sends them', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  // The connection drops for uploads only (the phone still thinks it's online).
  await page.route('**/api/jobs/*/photos', (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue()));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles(path.join(FIX, 'roof-4.jpg'));
  await expect(badge(page)).toContainText('1 waiting');
  await badge(page).click();
  const panel = page.getByRole('dialog', { name: 'Waiting uploads' });
  await expect(panel).toContainText(c.street);
  await expect(panel).toContainText('Waiting for a connection');
  await page.unroute('**/api/jobs/*/photos');
  await panel.getByRole('button', { name: 'Retry now' }).click();
  await expect(panel).toContainText('Nothing is waiting to upload.');
  expect(await api.photos(c.jobId)).toHaveLength(1);
  await panel.getByRole('button', { name: 'Close' }).first().click();
  await expect(badge(page)).toBeHidden();
});

test('[A12] Offline badge › Remove discards an upload the server rejected', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  // A file that isn't really an image gets a permanent "not a supported image" answer.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles({ name: 'fake.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not really a jpeg') });
  await expect(badge(page)).toContainText('1 waiting');
  await badge(page).click();
  const panel = page.getByRole('dialog', { name: 'Waiting uploads' });
  await expect(panel).toContainText('not a supported image');
  await panel.getByRole('button', { name: 'Remove' }).click();
  await expect(panel).toContainText('Nothing is waiting to upload.');
  expect(await api.photos(c.jobId)).toHaveLength(0);
});
