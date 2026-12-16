import path from 'node:path';
import Database from 'better-sqlite3';
import type { Page } from '@playwright/test';
import { test, expect, OWNER, OWNER2, REP, TEST_DATA_DIR, uid } from './fixtures';

/** Writes a note on the job page, picking the person from the @ suggestions. */
async function writeNote(page: Page, before: string, typed: string, after: string) {
  const box = page.getByRole('combobox', { name: 'New note' });
  await box.fill(before);
  await box.pressSequentially(typed);
  const list = page.getByRole('listbox', { name: 'People' });
  await expect(list).toBeVisible();
  await list.getByRole('option').first().click();
  await box.pressSequentially(after);
  await page.getByRole('button', { name: 'Add note' }).click();
}

const bellCount = (page: Page) => page.getByTestId('reminder-count');
/** The number on the bell, or 0 when there's no number showing. */
const countOf = async (page: Page) => ((await bellCount(page).count()) ? Number(await bellCount(page).textContent()) : 0);

test('[R57] Job page › Notes tab: @ suggestions, Add note, mention highlighted, task shown', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  await page.getByRole('tab', { name: 'Notes' }).click();
  await expect(page.getByText('No notes yet.')).toBeVisible();

  const box = page.getByRole('combobox', { name: 'New note' });
  await box.fill('Adjuster coming Friday. ');
  await box.pressSequentially('@pa');
  const list = page.getByRole('listbox', { name: 'People' });
  // First match (other test users with random names can match too).
  await expect(list.getByRole('option').first()).toHaveText('Paxton Merriss@paxton');
  // Keyboard works too: Enter picks the highlighted person.
  await box.press('Enter');
  await expect(box).toHaveValue('Adjuster coming Friday. @paxton ');
  await box.pressSequentially('please confirm the time.');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('Note saved. Paxton has been notified.')).toBeVisible();
  await expect(box).toHaveValue('');

  const note = page.getByTestId('note').first();
  await expect(note).toContainText('Nicholas Falk');
  await expect(note.locator('span', { hasText: '@paxton' })).toHaveClass(/bg-brand-100/);
  await expect(note.getByTestId('task')).toContainText('Paxton Merriss · open');
  // Only Paxton can complete it; Nicholas doesn't get the button.
  await expect(note.getByRole('button', { name: 'Mark complete' })).toHaveCount(0);

  // An @name that isn't a person is pointed out.
  await box.fill('Ask @bobthebuilder about it');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('No one here is called @bobthebuilder')).toBeVisible();
});

test('[R58] Reminders › bell count, task stays until Mark complete; the author is told (pop-up, bell, Updates)', async ({ page, signIn, api, browser, baseURL }) => {
  const c = await api.contact({ firstName: 'Remi' });
  // Its own rep, so other tests mentioning Paxton don't change the counts here.
  const rep = await api.user(`Rhea ${uid()}`, 'rep');
  // David writes a note for the rep.
  const text = `please get the signed agreement from ${c.lastName}`;
  const note = await api.as(OWNER2).json('post', `/api/jobs/${c.jobId}/notes`, { body: `@${rep.username} ${text}` });
  const taskId = note.tasks[0].id;

  // The rep: the bell shows it, and it stays until they mark it complete.
  await signIn(rep.id);
  await page.goto('/');
  await expect(bellCount(page)).toHaveText('1');
  const before = 1;
  await page.getByTestId('reminder-bell').click();
  await expect(page).toHaveURL(/\/reminders$/);
  const task = page.getByTestId('reminder-task').filter({ hasText: text });
  await expect(task).toContainText('From David McPherson');
  await expect(task).toContainText(`Remi ${c.lastName}`);
  await page.reload();
  await expect(task).toBeVisible(); // still there

  // David has the app open on another device.
  const davidCtx = await browser.newContext({ baseURL, serviceWorkers: 'block' });
  await davidCtx.addCookies([{ name: 'sid', value: (await import('./fixtures')).newSessionToken(OWNER2), url: baseURL! }]);
  const david = await davidCtx.newPage();
  await david.goto('/');
  await expect(david.getByTestId('reminder-bell')).toBeVisible();
  await david.waitForLoadState('networkidle');
  const davidBefore = await countOf(david);

  await task.getByRole('button', { name: 'Mark complete' }).click();
  await expect(page.getByText('Marked complete.')).toBeVisible();
  await expect(task).toHaveCount(0);
  await expect.poll(() => countOf(page)).toBe(before - 1);

  // David's open app picks it up (as it does every 30 s or when he switches back to it) and pops up.
  await david.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); // what a phone does when you switch back to the app
  await expect(david.getByText(`${rep.name} completed your task on Remi ${c.lastName}`)).toBeVisible();
  await expect.poll(() => countOf(david)).toBe(davidBefore + 1);
  await david.getByTestId('reminder-bell').click();
  const update = david.getByTestId('reminder-update').filter({ hasText: 'completed your task' }).filter({ hasText: `Remi ${c.lastName}` });
  await expect(update).toHaveAttribute('data-read', 'false');
  await update.getByRole('button', { name: 'Mark read' }).click();
  await expect(update).toHaveAttribute('data-read', 'true');
  await expect.poll(() => countOf(david)).toBe(davidBefore);

  // The link opens the job's note, highlighted.
  await update.getByRole('link').click();
  await expect(david).toHaveURL(new RegExp(`/jobs/${c.jobId}\\?tab=notes&note=${note.id}`));
  await expect(david.locator(`#note-${note.id}`)).toHaveClass(/ring-2/);
  await expect(david.locator(`#note-${note.id}`).getByTestId('task')).toHaveAttribute('data-done', 'true');
  expect((await api.as(rep.id).json('get', '/api/reminders')).tasks.some((t: { id: number }) => t.id === taskId)).toBe(false);
  await davidCtx.close();
});

test('[R59] Notes › Mark complete and Reopen on the note; Delete (author, with confirm)', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await api.as(OWNER).json('post', `/api/jobs/${c.jobId}/notes`, { body: '@paxton order drip edge' });
  await signIn(REP);
  await page.goto(`/jobs/${c.jobId}?tab=notes`);
  const note = page.getByTestId('note').first();
  await note.getByRole('button', { name: 'Mark complete' }).click();
  await expect(note.getByTestId('task')).toHaveAttribute('data-done', 'true');
  await note.getByRole('button', { name: 'Reopen' }).click();
  await expect(note.getByTestId('task')).toHaveAttribute('data-done', 'false');
  // Paxton didn't write it, so he can't delete it.
  await expect(note.getByRole('button', { name: 'Delete note' })).toHaveCount(0);

  await writeNote(page, 'Drip edge ordered, ', '@nic', 'fyi');
  const mine = page.getByTestId('note').filter({ hasText: 'Drip edge ordered' });
  await mine.getByRole('button', { name: 'Delete note' }).click();
  await page.getByRole('dialog', { name: 'Delete this note?' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(mine).toHaveCount(1);
  await mine.getByRole('button', { name: 'Delete note' }).click();
  await page.getByRole('dialog', { name: 'Delete this note?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(mine).toHaveCount(0);
});

test.describe('phone notifications', () => {
  // Uses the real service worker. The browser's push service is replaced with a stand-in
  // (tests can't reach Apple's or Google's), so the app's own steps are what's checked.
  test.use({ serviceWorkers: 'allow' });

  test('[A25] Reminders › Turn on notifications saves this device; Turn off removes it; a push shows a notification', async ({ page, signIn, context, baseURL }) => {
    await context.grantPermissions(['notifications'], { origin: new URL(baseURL!).origin });
    await page.addInitScript(() => {
      // Headless Chrome always reports notifications as blocked; a phone that allowed them says "granted".
      Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
      Notification.requestPermission = async () => 'granted';
      const fake = {
        endpoint: `https://push.example.com/test-${Math.random().toString(36).slice(2)}`,
        toJSON() {
          return { endpoint: this.endpoint, keys: { p256dh: 'BPk3test', auth: 'authtest' } };
        },
        unsubscribe: async () => {
          localStorage.setItem('fake-sub', '');
          return true;
        },
      };
      PushManager.prototype.getSubscription = async () => (localStorage.getItem('fake-sub') ? { ...fake, endpoint: localStorage.getItem('fake-sub')! } : null) as never;
      PushManager.prototype.subscribe = async () => {
        localStorage.setItem('fake-sub', fake.endpoint);
        return fake as never;
      };
    });
    await signIn(OWNER2);
    await page.goto('/reminders');
    await page.waitForFunction(async () => !!(await navigator.serviceWorker.ready));
    await page.reload();
    const panel = page.getByRole('region', { name: 'Phone notifications' });
    await panel.getByRole('button', { name: 'Turn on notifications' }).click();
    await expect(panel.getByTestId('push-on')).toBeVisible();
    const endpoint = await page.evaluate(() => localStorage.getItem('fake-sub'));
    const db = new Database(path.join(TEST_DATA_DIR, 'crm.db'), { readonly: true });
    const saved = db.prepare('select user_id from push_subscriptions where endpoint = ?').get(endpoint) as { user_id: number } | undefined;
    db.close();
    expect(saved?.user_id).toBe(OWNER2);

    // The service worker turns a push into a notification that opens the note. Headless Chrome can't
    // display notifications, so the service worker's call to show one is recorded instead.
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await sw.evaluate(() => {
      const g = self as unknown as { __shown: unknown[]; registration: ServiceWorkerRegistration };
      g.__shown = [];
      g.registration.showNotification = async (title: string, options?: NotificationOptions) => {
        g.__shown.push({ title, body: options?.body, url: (options?.data as { url?: string })?.url, tag: options?.tag });
      };
    });
    const cdp = await context.newCDPSession(page);
    const regs: { registrationId: string; scopeURL: string }[] = [];
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e: { registrations: { registrationId: string; scopeURL: string }[] }) => regs.push(...e.registrations));
    await cdp.send('ServiceWorker.enable');
    await expect.poll(() => regs.length).toBeGreaterThan(0);
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin: new URL(baseURL!).origin,
      registrationId: regs[0].registrationId,
      data: JSON.stringify({ title: 'Paxton Merriss completed your task', body: 'Bob Smith · 6100 Beale Loop: get the agreement', url: '/jobs/1?tab=notes', tag: 'done-1' }),
    });
    await expect
      .poll(() => sw.evaluate(() => (self as unknown as { __shown: unknown[] }).__shown))
      .toEqual([{ title: 'Paxton Merriss completed your task', body: 'Bob Smith · 6100 Beale Loop: get the agreement', url: '/jobs/1?tab=notes', tag: 'done-1' }]);

    await panel.getByRole('button', { name: 'Turn off' }).click();
    await expect(panel.getByRole('button', { name: 'Turn on notifications' })).toBeVisible();
    const db2 = new Database(path.join(TEST_DATA_DIR, 'crm.db'), { readonly: true });
    expect(db2.prepare('select count(*) as n from push_subscriptions where endpoint = ?').get(endpoint)).toEqual({ n: 0 });
    db2.close();
  });

  test('[A25] Reminders › on an iPhone that hasn\'t added the app to the Home Screen, explains how', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({
      baseURL,
      serviceWorkers: 'block',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    });
    await ctx.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).PushManager; // Safari outside a Home Screen app has no push
    });
    await ctx.addCookies([{ name: 'sid', value: (await import('./fixtures')).newSessionToken(REP), url: baseURL! }]);
    const p = await ctx.newPage();
    await p.goto('/reminders');
    const panel = p.getByRole('region', { name: 'Phone notifications' });
    await expect(panel).toContainText('Add to Home Screen');
    await expect(panel.getByRole('button', { name: 'Turn on notifications' })).toHaveCount(0);
    await ctx.close();
  });
});
