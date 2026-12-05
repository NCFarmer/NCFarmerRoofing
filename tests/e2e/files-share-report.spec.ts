import fs from 'node:fs';
import path from 'node:path';
import { test, expect, OWNER, FIX } from './fixtures';
import { DOC_TYPES, DOC_TYPE_LABELS } from '../../shared/constants';
import { pdfImageCount, pdfText } from '../unit/pdf-utils';

test('[R42] Files tab › Upload + type picker saves each document type', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}?tab=files`);
  await expect(page.getByRole('button', { name: 'Upload file' })).toBeDisabled();
  for (const [i, type] of DOC_TYPES.entries()) {
    await page.getByLabel('Document type', { exact: true }).selectOption(type);
    const file = i % 2 === 0 ? 'sample.pdf' : 'roof-4.jpg';
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload file' }).click()]);
    await chooser.setFiles(path.join(FIX, file));
    await expect(page.getByTestId('file-row')).toHaveCount(i + 1);
  }
  const docs = await api.json<any[]>('get', `/api/jobs/${c.jobId}/documents`);
  expect(docs.map((d) => d.type).sort()).toEqual([...DOC_TYPES].sort());
  // Types alternate between a PDF and a photo.
  expect(docs.filter((d) => d.mimeType === 'application/pdf')).toHaveLength(Math.ceil(DOC_TYPES.length / 2));
  expect(docs.filter((d) => d.mimeType === 'image/jpeg')).toHaveLength(Math.floor(DOC_TYPES.length / 2));
});

test('[R43] Files tab › Type filter shows only that type', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await api.document(c.jobId, 'permit');
  await api.document(c.jobId, 'supplement');
  await api.document(c.jobId, 'supplement', 'roof-4.jpg', 'image/jpeg');
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}?tab=files`);
  await expect(page.getByTestId('file-row')).toHaveCount(3);
  await page.getByLabel('Filter by document type').selectOption('supplement');
  await expect(page.getByTestId('file-row')).toHaveCount(2);
  await expect(page.getByTestId('file-row').first()).toContainText(DOC_TYPE_LABELS.supplement);
  await page.getByLabel('Filter by document type').selectOption('certificate_of_completion');
  await expect(page.getByTestId('file-row')).toHaveCount(0);
  await page.getByLabel('Filter by document type').selectOption('');
  await expect(page.getByTestId('file-row')).toHaveCount(3);
});

test('[R44] Files tab › Preview, Download, Rename and Delete (with confirm)', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await api.document(c.jobId, 'insurance_scope');
  await api.document(c.jobId, 'permit', 'roof-4.jpg', 'image/jpeg');
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}?tab=files`);
  const pdfRow = page.getByTestId('file-row').filter({ hasText: 'Insurance scope' });
  const imgRow = page.getByTestId('file-row').filter({ hasText: 'Permit' });

  // Preview a PDF (rendered in the app) and an image.
  await pdfRow.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByTestId('pdf-pages')).toHaveAttribute('data-pages', '2');
  await expect(page.getByTestId('pdf-pages').locator('canvas')).toHaveCount(2);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await imgRow.getByRole('button', { name: 'Preview' }).click();
  await expect.poll(() => page.getByTestId('image-preview').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1200); // roof-4.jpg is 1200 x 1600
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  // Download.
  const [download] = await Promise.all([page.waitForEvent('download'), pdfRow.getByRole('link', { name: 'Download' }).click()]);
  expect(download.suggestedFilename()).toBe('sample.pdf');
  expect(fs.readFileSync((await download.path())!).equals(fs.readFileSync(path.join(FIX, 'sample.pdf')))).toBe(true);

  // Rename keeps the extension.
  await pdfRow.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('New file name').fill('State Farm scope v2');
  await page.getByRole('list', { name: 'Files' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('file-name').filter({ hasText: 'State Farm scope v2.pdf' })).toBeVisible();
  expect((await api.json<any[]>('get', `/api/jobs/${c.jobId}/documents`)).map((d) => d.fileName)).toContain('State Farm scope v2.pdf');

  // Delete asks first; Cancel keeps it.
  await imgRow.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete file?' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('file-row')).toHaveCount(2);
  await imgRow.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete file?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByTestId('file-row')).toHaveCount(1);
  expect(await api.json<any[]>('get', `/api/jobs/${c.jobId}/documents`)).toHaveLength(1);
});

test('[R34] Photos tab › Share link creates a public gallery link, copies it, and it opens logged out; [R45] Turn off', async ({ page, signIn, api, browser, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const c = await api.contact();
  const a = await api.photo(c.jobId, 'roof-4.jpg');
  await api.photo(c.jobId, 'roof-5.jpg');
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);

  // Link to a selection of one photo.
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.locator(`[data-photo-id="${a.id}"]`).click();
  await page.getByRole('button', { name: 'Share link' }).click();
  const dlg = page.getByRole('dialog', { name: 'Share gallery link' });
  await dlg.getByLabel(/Only the 1 selected/).check();
  await dlg.getByRole('button', { name: 'Create and copy link' }).click();
  await expect(dlg.getByText('Link copied to the clipboard.')).toBeVisible();
  const url = await dlg.getByLabel('Share link').inputValue();
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{20,}$/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('share-link-row')).toHaveCount(1);
  await expect(page.getByTestId('share-link-row')).toContainText('1 photo');

  // A fresh browser with no cookies sees the read-only gallery.
  const guest = await browser.newContext({ serviceWorkers: 'block' });
  const g = await guest.newPage();
  const guestErrors: string[] = [];
  g.on('console', (m) => m.type() === 'error' && guestErrors.push(m.text()));
  await g.goto(url);
  await expect(g.getByRole('heading', { name: `${c.street}, Raleigh, NC 27601` })).toBeVisible();
  await expect(g.getByTestId('public-photo')).toHaveCount(1);
  await expect.poll(() => g.getByTestId('public-photo').locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await g.getByTestId('public-photo').click();
  await expect(g.getByRole('dialog', { name: 'Photo' })).toBeVisible();
  await expect(g.getByRole('button', { name: 'Delete' })).toHaveCount(0); // read-only
  await expect(g.getByRole('form', { name: 'Sign in' })).toHaveCount(0); // no sign-in needed

  // Turn off: the link stops working immediately.
  await page.getByTestId('share-link-row').getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByTestId('share-link-row')).toContainText('Off');
  await g.goto(url);
  await expect(g.getByText('This link is no longer active.')).toBeVisible();
  await expect(g.getByTestId('public-photo')).toHaveCount(0);
  const img = await guest.request.get(`/api/public/share/${url.split('/s/')[1]}/photos/${a.id}/display`);
  expect(img.status()).toBe(410);
  expect(guestErrors).toEqual([]);
  await guest.close();
});

test('[A09] Share links list › Copy link copies the URL', async ({ page, signIn, api, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const c = await api.contact();
  await api.photo(c.jobId);
  const link = await api.json('post', `/api/jobs/${c.jobId}/share-links`, {});
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  await page.getByTestId('share-link-row').getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByText('Link copied')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`/s/${link.token}$`));
});

test('[R41] Report builder › photo checkboxes, captions and Generate PDF (downloads and saves to Files)', async ({ page, signIn, api }) => {
  const c = await api.contact({ firstName: 'Report', lastName: `Owner${Date.now() % 100000}` });
  await api.json('put', `/api/jobs/${c.jobId}`, { claimNumber: 'CLM-REPORT-1' });
  const a = await api.photo(c.jobId, 'roof-gps.jpg');
  const b = await api.photo(c.jobId, 'roof-4.jpg');
  await api.photo(c.jobId, 'roof-5.jpg');
  await api.json('patch', `/api/photos/${b.id}`, { caption: 'Existing caption' });
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}/report`);
  const rows = page.getByTestId('report-photo');
  await expect(rows).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Generate PDF' })).toBeDisabled();
  const rowFor = (id: number) => rows.filter({ has: page.locator(`img[src="/api/photos/${id}/thumb"]`) });
  await rowFor(a.id).getByRole('checkbox').check();
  await rowFor(a.id).getByLabel('Report caption').fill('Hail bruising, north slope');
  await rowFor(b.id).getByRole('checkbox').check();
  await expect(rowFor(b.id).getByLabel('Report caption')).toHaveValue('Existing caption');
  await expect(page.getByTestId('report-picked')).toHaveText('2 of 3 photos picked');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Generate PDF' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^Photo report \d{4}-\d{2}-\d{2} - .+\.pdf$/);
  const buf = fs.readFileSync((await download.path())!);
  const text = await pdfText(buf);
  for (const s of ['NC Farmer Roofing', c.name, `${c.street}, Raleigh, NC 27601`, 'CLM-REPORT-1', 'Hail bruising, north slope', 'Existing caption', 'Photo report']) expect(text).toContain(s);
  expect(text).toMatch(/Date:\s+\w+ \d{1,2}, \d{4}/);
  expect(await pdfImageCount(buf)).toBeGreaterThanOrEqual(2);
  await expect(page.getByText(/^Saved to Files as/)).toBeVisible();
  const docs = await api.json<any[]>('get', `/api/jobs/${c.jobId}/documents`);
  expect(docs).toHaveLength(1);
  expect(docs[0]).toMatchObject({ type: 'other', fileName: download.suggestedFilename() });
});

test('[A15] Public gallery › photo tap, next/previous, Download and Close', async ({ api, browser, baseURL }) => {
  const c = await api.contact();
  const a = await api.photo(c.jobId, 'roof-4.jpg');
  await api.photo(c.jobId, 'roof-5.jpg');
  await api.json('patch', `/api/photos/${a.id}`, { caption: 'Shared caption' });
  const link = await api.json('post', `/api/jobs/${c.jobId}/share-links`, {});
  const guest = await browser.newContext({ serviceWorkers: 'block', baseURL });
  const g = await guest.newPage();
  const errors: string[] = [];
  g.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await g.goto(link.path);
  await expect(g.getByTestId('public-photo')).toHaveCount(2);
  await g.getByTestId('public-photo').first().click();
  const dlg = g.getByRole('dialog', { name: 'Photo' });
  await expect(dlg).toContainText('1 / 2');
  await dlg.getByRole('button', { name: 'Next photo' }).click();
  await expect(dlg).toContainText('2 / 2');
  await dlg.getByRole('button', { name: 'Previous photo' }).click();
  await expect(dlg).toContainText('1 / 2');
  const [download] = await Promise.all([g.waitForEvent('download'), dlg.getByRole('link', { name: 'Download' }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.jpg$/);
  await dlg.getByRole('button', { name: '✕ Close' }).click();
  await expect(dlg).toBeHidden();
  expect(errors).toEqual([]);
  await guest.close();
});
