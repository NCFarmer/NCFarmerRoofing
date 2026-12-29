import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, OWNER, REP, FIX, isPhone } from './fixtures';

/** Replaces the Web Share API with a recorder, so the Share button is shown and its call can be checked. */
async function stubShare(page: Page) {
  await page.addInitScript(() => {
    (window as any).__shared = [];
    (navigator as any).canShare = (data: { files?: File[] }) => !!data?.files;
    (navigator as any).share = async (data: { files: File[] }) => {
      (window as any).__shared.push(data.files.map((f) => ({ name: f.name, type: f.type, size: f.size })));
    };
  });
}

const thumbs = (page: Page) => page.getByTestId('photo-thumb');
const zipEntries = (buf: Buffer) => buf.toString('latin1').split('PK\x01\x02').length - 1;

test('[R28] Photos tab › Take photo opens the camera and saves to the chosen album with device time and location', async ({ page, signIn, api, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 35.91, longitude: -79.05 });
  const c = await api.contact();
  await signIn(REP);
  await page.goto(`/jobs/${c.jobId}`);
  await page.getByLabel('Album for new photos').selectOption('build');
  const before = Date.now();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Take photo' }).click()]);
  expect(await chooser.element().getAttribute('capture')).toBe('environment');
  await chooser.setFiles(path.join(FIX, 'roof-gps.jpg'));
  await expect(thumbs(page)).toHaveCount(1);
  const [p] = await api.photos(c.jobId);
  // In-app photos use the device clock and location, not the file's EXIF.
  expect(p).toMatchObject({ album: 'build', source: 'camera', lat: 35.91, lng: -79.05, takenByName: 'Paxton Merriss' });
  expect(new Date(p.takenAt).getTime()).toBeGreaterThanOrEqual(before - 2000);
  expect(new Date(p.takenAt).getTime()).toBeLessThanOrEqual(Date.now() + 2000);
  await thumbs(page).first().click();
  await expect(page.getByTestId('stamp-location')).toHaveText('35.91000, -79.05000');
  await expect(page.getByTestId('stamp-by')).toHaveText('Paxton Merriss');
  await expect(page.getByTestId('stamp-job')).toContainText(`#${c.jobId} · ${c.street} · Build`);
});

test('[R28] Photos tab › Take photo with no location available shows "No location"', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Take photo' }).click()]);
  await chooser.setFiles(path.join(FIX, 'roof-plain.jpg'));
  await expect(thumbs(page)).toHaveCount(1);
  const [p] = await api.photos(c.jobId);
  expect(p).toMatchObject({ lat: null, lng: null, source: 'camera' });
  await thumbs(page).first().click();
  await expect(page.getByTestId('stamp-location')).toHaveText('No location');
});

test('[R29] Photos tab › Upload picks many files and stamps each from its EXIF', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  await page.getByLabel('Album for new photos').selectOption('adjuster_meeting');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload' }).click()]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(['roof-gps.jpg', 'roof-nogps.jpg', 'roof-plain.jpg'].map((f) => path.join(FIX, f)));
  await expect(thumbs(page)).toHaveCount(3);
  const list = await api.photos(c.jobId);
  const by = (name: string) => list.find((p) => p.fileName === name);
  expect(list.every((p) => p.album === 'adjuster_meeting' && p.source === 'roll' && p.takenByName === 'Nicholas Falk')).toBe(true);
  expect(by('roof-gps.jpg')).toMatchObject({ takenAt: '2026-05-14T14:23:45.000Z' });
  expect(by('roof-gps.jpg').lat).toBeCloseTo(35.77959, 4);
  // No offset in the file: the device's zone (New York, UTC-4 in June) is used.
  expect(by('roof-nogps.jpg')).toMatchObject({ takenAt: '2026-06-02T20:05:00.000Z', lat: null, lng: null });
  // No EXIF date: the file's own modified time.
  const mtime = fs.statSync(path.join(FIX, 'roof-plain.jpg')).mtimeMs;
  expect(Math.abs(new Date(by('roof-plain.jpg').takenAt).getTime() - mtime)).toBeLessThan(2000);
  await page.getByRole('button', { name: /^Photo .*2026/ }).first().click();
  await expect(page.getByTestId('stamp-time')).toBeVisible();
});

test.describe('filters, selection and viewer', () => {
  test('[R30] Photos tab › Album, tag, date and person filters show only matching photos', async ({ page, signIn, api }) => {
    const c = await api.contact();
    const p1 = await api.photo(c.jobId, 'roof-gps.jpg', { album: 'inspection' });
    const p2 = await api.as(REP).photo(c.jobId, 'roof-nogps.jpg', { album: 'build', tzOffset: '240' }); // taken by Paxton
    const p3 = await api.photo(c.jobId, 'roof-plain.jpg', { album: 'build', takenAt: '2026-07-04T16:00:00.000Z' });
    await api.json('post', `/api/photos/${p1.id}/tags`, { tag: 'hail damage' });
    await api.json('post', `/api/photos/${p2.id}/tags`, { tag: 'gutters' });
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    const f = page.getByRole('group', { name: 'Photo filters' });
    const ids = async () => (await thumbs(page).evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.photoId)))).sort();
    await expect(thumbs(page)).toHaveCount(3);
    await f.getByLabel('Filter by album').selectOption('build');
    await expect(thumbs(page)).toHaveCount(2);
    expect(await ids()).toEqual([p2.id, p3.id].sort());
    await f.getByLabel('Filter by person').selectOption(String(OWNER));
    await expect(thumbs(page)).toHaveCount(1);
    expect(await ids()).toEqual([p3.id]);
    await f.getByRole('button', { name: 'Clear' }).click();
    await expect(thumbs(page)).toHaveCount(3);
    await f.getByLabel('Filter by tag').selectOption('gutters');
    await expect(thumbs(page)).toHaveCount(1);
    expect(await ids()).toEqual([p2.id]);
    await f.getByLabel('Filter by tag').selectOption('');
    await f.getByLabel('Filter by date').fill('2026-05-14');
    await expect(thumbs(page)).toHaveCount(1);
    expect(await ids()).toEqual([p1.id]);
    await f.getByLabel('Filter by date').fill('2026-07-04');
    expect(await ids()).toEqual([p3.id]);
    await f.getByLabel('Filter by person').selectOption(String(REP));
    await expect(thumbs(page)).toHaveCount(0);
    await expect(page.getByText('No photos match these filters.')).toBeVisible();
  });

  test('[R31] Photos tab › Select, tap to add, drag across, Select all; [A08] Done selecting', async ({ page, signIn, api }) => {
    const c = await api.contact();
    for (const f of ['roof-4.jpg', 'roof-5.jpg', 'roof-plain.jpg', 'roof-gps.jpg']) await api.photo(c.jobId, f);
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await expect(thumbs(page)).toHaveCount(4);
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    const count = page.getByTestId('selected-count');
    await expect(count).toHaveText('0 selected');
    await thumbs(page).nth(1).click();
    await expect(thumbs(page).nth(1)).toHaveAttribute('aria-checked', 'true');
    await expect(count).toHaveText('1 selected');
    await thumbs(page).nth(1).click();
    await expect(count).toHaveText('0 selected');
    // Drag across the first three thumbnails.
    await thumbs(page).nth(0).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const a = (await thumbs(page).nth(0).boundingBox())!;
    const b = (await thumbs(page).nth(2).boundingBox())!;
    await page.mouse.move(a.x + 10, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect(count).toHaveText('3 selected');
    await page.getByRole('button', { name: 'Select all' }).click();
    await expect(count).toHaveText('4 selected');
    const grid = page.getByRole('list', { name: 'Photos' });
    await expect(grid.getByRole('checkbox', { checked: true })).toHaveCount(4);
    await page.getByRole('button', { name: 'Done selecting' }).click();
    await expect(count).toBeHidden();
    await expect(grid.getByRole('checkbox')).toHaveCount(0);
  });

  test('[R31] Photos tab › Select all selects only the visible (filtered) photos', async ({ page, signIn, api }) => {
    const c = await api.contact();
    await api.photo(c.jobId, 'roof-4.jpg', { album: 'build' });
    await api.photo(c.jobId, 'roof-5.jpg', { album: 'build' });
    await api.photo(c.jobId, 'roof-plain.jpg', { album: 'completion' });
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await page.getByLabel('Filter by album').selectOption('build');
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: 'Select all' }).click();
    await expect(page.getByTestId('selected-count')).toHaveText('2 selected');
  });

  test('[R32] Photos tab › Move to album, Add tag, Copy to job, Download and Delete on 2 photos', async ({ page, signIn, api }) => {
    const c = await api.contact();
    const target = await api.contact({ firstName: 'Target' });
    const a = await api.photo(c.jobId, 'roof-gps.jpg');
    const b = await api.photo(c.jobId, 'roof-4.jpg');
    await api.photo(c.jobId, 'roof-5.jpg'); // stays unselected
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    const select2 = async () => {
      await page.getByRole('button', { name: 'Select', exact: true }).click();
      await page.locator(`[data-photo-id="${a.id}"]`).click();
      await page.locator(`[data-photo-id="${b.id}"]`).click();
      await expect(page.getByTestId('selected-count')).toHaveText('2 selected');
    };
    const bar = page.getByRole('toolbar', { name: 'Selected photos' });
    const done = () => page.getByRole('button', { name: 'Done selecting' }).click();

    await select2();
    await bar.getByLabel('Move to album').selectOption('completion');
    await expect.poll(async () => (await api.photos(c.jobId)).filter((p) => p.album === 'completion').map((p) => p.id).sort()).toEqual([a.id, b.id].sort());

    await bar.getByLabel('Add tag').selectOption('flashing');
    await expect.poll(async () => (await api.photos(c.jobId)).filter((p) => p.tags.includes('flashing')).length).toBe(2);

    await bar.getByRole('button', { name: 'Copy to job' }).click();
    const dlg = page.getByRole('dialog', { name: 'Copy 2 photos to another job' });
    await dlg.getByLabel('Search jobs').fill(target.lastName);
    await dlg.getByRole('radio').first().check();
    await dlg.getByLabel('Album in the other job').selectOption('build');
    await dlg.getByRole('button', { name: 'Copy' }).click();
    await expect(dlg).toBeHidden();
    const copied = await api.photos(target.jobId);
    expect(copied).toHaveLength(2);
    const orig = await api.photos(c.jobId);
    for (const p of copied) {
      const o = orig.find((x) => x.fileName === p.fileName)!;
      expect(p).toMatchObject({ album: 'build', takenAt: o.takenAt, lat: o.lat, lng: o.lng, takenByUserId: o.takenByUserId });
    }

    const [download] = await Promise.all([page.waitForEvent('download'), bar.getByRole('link', { name: 'Download' }).click()]);
    expect(download.suggestedFilename()).toMatch(/^photos-\d{4}-\d{2}-\d{2}\.zip$/);
    const zip = fs.readFileSync((await download.path())!);
    expect(zipEntries(zip)).toBe(2);

    await bar.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog', { name: 'Delete 2 photos?' }).getByRole('button', { name: 'Delete' }).click();
    await expect(thumbs(page)).toHaveCount(1);
    expect((await api.photos(c.jobId)).map((p) => p.id)).not.toContain(a.id);
    await done();
  });

  test('[R32] Photos tab › Share sends the selected image files to the share sheet', async ({ page, signIn, api }) => {
    await stubShare(page);
    const c = await api.contact();
    await api.photo(c.jobId, 'roof-4.jpg');
    await api.photo(c.jobId, 'roof-5.jpg');
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: 'Select all' }).click();
    await page.getByRole('toolbar', { name: 'Selected photos' }).getByRole('button', { name: 'Share' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__shared.length)).toBe(1);
    const shared = await page.evaluate(() => (window as any).__shared[0]);
    expect(shared).toHaveLength(2);
    expect(shared.every((f: { type: string; size: number }) => f.type === 'image/jpeg' && f.size > 1000)).toBe(true);
  });

  test('[R32] Photos tab › Share is hidden where the device cannot share files; single-photo Copy puts the image on the clipboard (and email-ready HTML)', async ({ page, signIn, api, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const c = await api.contact();
    const p = await api.photo(c.jobId, 'roof-4.jpg');
    await api.photo(c.jobId, 'roof-5.jpg');
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    const bar = page.getByRole('toolbar', { name: 'Selected photos' });
    await page.locator(`[data-photo-id="${p.id}"]`).click();
    await expect(bar.getByRole('button', { name: 'Share' })).toHaveCount(0); // headless Chromium on Linux has no file sharing
    await bar.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(page.getByText('Photo copied.')).toBeVisible();
    const types = await page.evaluate(async () => (await navigator.clipboard.read()).flatMap((i) => i.types));
    expect(types).toEqual(expect.arrayContaining(['image/png', 'text/html']));
    await expect(bar.getByRole('link', { name: 'Download' })).toBeVisible();
  });

  test('[R56] Photos tab › Select all (one tap) then Copy puts every photo on the clipboard, ready to paste into an email', async ({ page, signIn, api, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const c = await api.contact();
    const photos = [await api.photo(c.jobId, 'roof-4.jpg'), await api.photo(c.jobId, 'roof-5.jpg'), await api.photo(c.jobId, 'roof-gps.jpg')];
    await api.json('patch', `/api/photos/${photos[1].id}`, { caption: 'Hail <hits> & bruising' });
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    // One tap selects every photo.
    await page.getByRole('button', { name: 'Select all' }).click();
    await expect(page.getByTestId('selected-count')).toHaveText('3 selected');
    const bar = page.getByRole('toolbar', { name: 'Selected photos' });
    await bar.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(page.getByText('3 photos copied. Paste them into your email.')).toBeVisible();
    const html = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      return item.types.includes('text/html') ? (await item.getType('text/html')).text() : '';
    });
    const imgs = [...html.matchAll(/<img src="data:image\/jpeg;base64,([^"]+)"/g)].map((m) => m[1]);
    expect(imgs).toHaveLength(3);
    // Sized for email: each at most 1280 px wide.
    for (const b64 of imgs) {
      const w = await page.evaluate(async (data) => (await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob())).width, b64);
      expect(w).toBeLessThanOrEqual(1280);
    }
    // Captions come along, safely escaped.
    expect(html).toContain('Hail &lt;hits&gt; &amp; bruising');
  });

  test('[R33] Photos tab › Before and after opens two chosen photos side by side', async ({ page, signIn, api }) => {
    const c = await api.contact();
    const before = await api.photo(c.jobId, 'roof-gps.jpg');
    const after = await api.photo(c.jobId, 'roof-4.jpg');
    await api.photo(c.jobId, 'roof-5.jpg');
    await api.json('post', `/api/photos/${before.id}/tags`, { tag: 'before' });
    await api.json('post', `/api/photos/${after.id}/tags`, { tag: 'after' });
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await page.getByRole('button', { name: 'Before and after' }).click();
    const dlg = page.getByRole('dialog', { name: 'Before and after' });
    await expect(dlg.getByTestId('before-image')).toHaveAttribute('src', `/api/photos/${before.id}/display`);
    await expect(dlg.getByTestId('after-image')).toHaveAttribute('src', `/api/photos/${after.id}/display`);
    const bb = (await dlg.getByTestId('before-image').boundingBox())!;
    const ab = (await dlg.getByTestId('after-image').boundingBox())!;
    expect(ab.x).toBeGreaterThan(bb.x + bb.width - 1); // side by side
    expect(Math.abs(ab.y - bb.y)).toBeLessThan(2);
    const other = (await api.photos(c.jobId)).find((p) => p.fileName === 'roof-5.jpg')!;
    await dlg.getByLabel('After photo').selectOption(String(other.id));
    await expect(dlg.getByTestId('after-image')).toHaveAttribute('src', `/api/photos/${other.id}/display`);
    await expect.poll(() => dlg.getByTestId('after-image').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  });

  test('[R35] Photos tab › Photo report opens the report builder', async ({ page, signIn, api }) => {
    const c = await api.contact();
    await api.photo(c.jobId);
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await page.getByRole('link', { name: 'Photo report' }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${c.jobId}/report$`));
    await expect(page.getByRole('heading', { name: 'Photo report' })).toBeVisible();
    await expect(page.getByTestId('report-photo')).toHaveCount(1);
    await page.getByTestId('back-button').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${c.jobId}`));
  });

  test('[R36] Photo viewer › arrows, keyboard and swipe go to the next and previous photo', async ({ page, signIn, api }) => {
    const c = await api.contact();
    for (const f of ['roof-4.jpg', 'roof-5.jpg', 'roof-plain.jpg']) await api.photo(c.jobId, f);
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await thumbs(page).first().click();
    const pos = page.getByTestId('viewer-position');
    await expect(pos).toHaveText('1 / 3');
    await page.getByRole('button', { name: 'Next photo' }).click();
    await expect(pos).toHaveText('2 / 3');
    await page.getByRole('button', { name: 'Previous photo' }).click();
    await expect(pos).toHaveText('1 / 3');
    const stage = (await page.getByTestId('viewer-stage').boundingBox())!;
    const y = stage.y + stage.height / 2;
    const swipe = async (from: number, to: number) => {
      await page.mouse.move(stage.x + from, y);
      await page.mouse.down();
      await page.mouse.move(stage.x + to, y, { steps: 6 });
      await page.mouse.up();
    };
    await swipe(stage.width * 0.7, stage.width * 0.2); // swipe left -> next
    await expect(pos).toHaveText('2 / 3');
    await swipe(stage.width * 0.2, stage.width * 0.7); // swipe right -> previous
    await expect(pos).toHaveText('1 / 3');
    if (!isPhone(page)) {
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await expect(pos).toHaveText('3 / 3');
      await expect(page.getByRole('button', { name: 'Next photo' })).toBeDisabled();
    }
    await page.getByRole('button', { name: 'Close viewer' }).click();
    await expect(pos).toBeHidden();
  });

  test('[R37] Photo viewer › Caption edits and saves', async ({ page, signIn, api }) => {
    const c = await api.contact();
    const p = await api.photo(c.jobId);
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await thumbs(page).first().click();
    await page.getByLabel('Caption').fill('Granule loss near ridge vent');
    await page.getByRole('button', { name: 'Save caption' }).click();
    await expect(page.getByText('Caption saved')).toBeVisible();
    expect((await api.photos(c.jobId)).find((x) => x.id === p.id).caption).toBe('Granule loss near ridge vent');
    await expect(page.getByRole('button', { name: 'Save caption' })).toBeDisabled();
  });

  test('[R38] Photo viewer › Mark up saves a marked-up copy and keeps the original; [A10] View original; [A11] tools, Undo, Cancel', async ({ page, signIn, api }) => {
    const c = await api.contact();
    const p = await api.photo(c.jobId, 'roof-5.jpg');
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await thumbs(page).first().click();

    // Cancel leaves nothing behind.
    await page.getByRole('button', { name: 'Mark up' }).click();
    const editor = page.getByRole('dialog', { name: 'Mark up photo' });
    const canvas = editor.getByTestId('markup-canvas');
    await expect(canvas).toBeVisible();
    await editor.getByRole('button', { name: 'Cancel' }).click();
    await expect(editor).toBeHidden();
    expect(await api.photos(c.jobId)).toHaveLength(1);

    await page.getByRole('button', { name: 'Mark up' }).click();
    await expect(canvas).toBeVisible();
    const box = (await canvas.boundingBox())!;
    const drag = async (x1: number, y1: number, x2: number, y2: number) => {
      await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * x2, box.y + box.height * y2, { steps: 5 });
      await page.mouse.up();
    };
    const save = editor.getByRole('button', { name: 'Save copy' });
    await expect(save).toBeDisabled();
    await drag(0.3, 0.3, 0.5, 0.5); // circle (default tool)
    await editor.getByRole('button', { name: 'Undo' }).click();
    await expect(save).toBeDisabled();
    await drag(0.3, 0.3, 0.5, 0.5);
    await editor.getByRole('button', { name: 'arrow' }).click();
    await editor.getByRole('button', { name: 'Color #facc15' }).click();
    await drag(0.8, 0.8, 0.55, 0.55);
    await editor.getByRole('button', { name: 'text' }).click();
    await editor.getByLabel('Markup text').fill('Hail hit');
    await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.8);
    // The canvas now differs from the plain photo.
    const red = await canvas.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext('2d')!;
      const x = Math.round(el.width * 0.3);
      const d = ctx.getImageData(x - 3, Math.round(el.height * 0.4) - 3, 7, 7).data;
      let hits = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 120 && d[i + 2] < 120) hits++;
      return hits;
    });
    expect(red).toBeGreaterThan(0);
    await save.click();
    await expect(editor).toBeHidden();

    const list = await api.photos(c.jobId);
    expect(list).toHaveLength(2);
    const copy = list.find((x) => x.id !== p.id)!;
    expect(copy).toMatchObject({ originalPhotoId: p.id, takenAt: p.takenAt, album: p.album, source: 'markup' });
    expect(list.find((x) => x.id === p.id)).toBeTruthy();
    const orig = await page.request.get(`/api/photos/${p.id}/original`);
    expect(Buffer.from(await orig.body()).equals(fs.readFileSync(path.join(FIX, 'roof-5.jpg')))).toBe(true);

    // The viewer now shows the copy; View original goes back.
    await expect(page.getByTestId('viewer-image')).toHaveAttribute('data-photo-id', String(copy.id));
    await page.getByRole('button', { name: 'View original' }).click();
    await expect(page.getByTestId('viewer-image')).toHaveAttribute('data-photo-id', String(p.id));
  });

  test('[R39] Photo viewer › Tags add and remove', async ({ page, signIn, api }) => {
    const c = await api.contact();
    const p = await api.photo(c.jobId);
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}`);
    await thumbs(page).first().click();
    await page.getByLabel('Add a tag').selectOption('wind damage');
    await expect(page.getByRole('button', { name: 'Remove tag wind damage' })).toBeVisible();
    await page.getByLabel('Add a tag').selectOption('vents');
    await expect.poll(async () => (await api.photos(c.jobId)).find((x) => x.id === p.id).tags.sort()).toEqual(['vents', 'wind damage']);
    await page.getByRole('button', { name: 'Remove tag wind damage' }).click();
    await expect(page.getByRole('button', { name: 'Remove tag wind damage' })).toHaveCount(0);
    await expect.poll(async () => (await api.photos(c.jobId)).find((x) => x.id === p.id).tags).toEqual(['vents']);
  });

  test('[R40] Photo viewer › Share, Download and Delete act on this one photo', async ({ page, signIn, api }) => {
    await stubShare(page);
    const c = await api.contact();
    const p = await api.photo(c.jobId, 'roof-4.jpg', { album: 'completion' });
    const keep = await api.photo(c.jobId, 'roof-5.jpg');
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}?photo=${p.id}`);
    await expect(page.getByTestId('viewer-image')).toHaveAttribute('data-photo-id', String(p.id));
    await page.getByRole('dialog', { name: 'Photo viewer' }).getByRole('button', { name: 'Share' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__shared.length)).toBe(1);
    expect(await page.evaluate(() => (window as any).__shared[0].length)).toBe(1);

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download' }).click()]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^completion-\\d{4}-\\d{2}-\\d{2}-${p.id}\\.jpg$`));
    expect(fs.readFileSync((await download.path())!).equals(fs.readFileSync(path.join(FIX, 'roof-4.jpg')))).toBe(true);

    await page.getByRole('dialog', { name: 'Photo viewer' }).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog', { name: 'Delete this photo?' }).getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('Photo deleted')).toBeVisible();
    expect((await api.photos(c.jobId)).map((x) => x.id)).toEqual([keep.id]);
  });

  test('[R40] Photo viewer › Copy puts this photo on the clipboard (desktop)', async ({ page, signIn, api, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const c = await api.contact();
    const p = await api.photo(c.jobId);
    await signIn(OWNER);
    await page.goto(`/jobs/${c.jobId}?photo=${p.id}`);
    await page.getByRole('dialog', { name: 'Photo viewer' }).getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(page.getByText('Photo copied.')).toBeVisible();
    const types = await page.evaluate(async () => (await navigator.clipboard.read()).flatMap((i) => i.types));
    expect(types).toEqual(expect.arrayContaining(['image/png', 'text/html']));
  });
});

test('[A39] Photos tab › Make PDF: selected photos, one per page, saved to Files and downloadable', async ({ page, signIn, api }) => {
  const c = await api.contact();
  const a = await api.photo(c.jobId, 'roof-4.jpg');
  const b = await api.photo(c.jobId, 'roof-5.jpg');
  await api.photo(c.jobId, 'roof-gps.jpg');
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  const bar = page.getByRole('toolbar', { name: 'Selected photos' });
  await expect(bar.getByTestId('make-pdf')).toBeDisabled();
  await page.locator(`[data-photo-id="${a.id}"]`).click();
  await page.locator(`[data-photo-id="${b.id}"]`).click();
  await bar.getByTestId('make-pdf').click();
  const dialog = page.getByRole('dialog', { name: 'PDF saved to Files' });
  await expect(dialog.getByTestId('photo-pdf-saved')).toContainText('has 2 photos, one per page');
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByTestId('photo-pdf-download').click()]);
  expect(download.suggestedFilename()).toMatch(/^Photos - .+\.pdf$/);
  const { PDFDocument } = await import('pdf-lib');
  expect((await PDFDocument.load(fs.readFileSync((await download.path())!))).getPageCount()).toBe(2);
  await dialog.getByRole('link', { name: 'Files' }).click();
  await expect(page.getByText(/Photos \(PDF\) ·/)).toBeVisible();
});

test('[A41] Photos tab › Photos are grouped by album, Build first; Select build picks only those; build jobs upload to Build', async ({ page, signIn, api }) => {
  const c = await api.contact();
  const insp = await api.photo(c.jobId, 'roof-4.jpg', { album: 'inspection' });
  const b1 = await api.photo(c.jobId, 'roof-5.jpg', { album: 'build' });
  const b2 = await api.photo(c.jobId, 'roof-gps.jpg', { album: 'build' });
  await api.photo(c.jobId, 'roof-plain.jpg', { album: 'completion' });
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  const sections = page.getByTestId('album-section');
  await expect(sections).toHaveCount(3);
  await expect(sections.nth(0)).toContainText('Build2 photos');
  await expect(sections.nth(1)).toContainText('Inspection1 photo');
  await expect(sections.nth(2)).toContainText('Completion1 photo');
  // The build photos come first, before the rest.
  const ids = await page.getByTestId('photo-thumb').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-photo-id'))));
  expect(ids.slice(0, 2).sort()).toEqual([b1.id, b2.id].sort());
  expect(ids).toContain(insp.id);
  // A lead's new photos go to Inspection.
  await expect(page.getByLabel('Album for new photos')).toHaveValue('inspection');

  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: 'Select build' }).click();
  await expect(page.getByTestId('selected-count')).toHaveText('2 selected');
  await expect(page.locator(`[data-photo-id="${b1.id}"]`)).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator(`[data-photo-id="${insp.id}"]`)).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Unselect build' }).click();
  await expect(page.getByTestId('selected-count')).toHaveText('0 selected');

  // Once the build is scheduled, new photos go to Build unless changed.
  await api.json('post', `/api/jobs/${c.jobId}/stage`, { stage: 'job_scheduled' });
  await page.reload();
  await expect(page.getByLabel('Album for new photos')).toHaveValue('build');
});
