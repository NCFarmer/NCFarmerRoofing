import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, OWNER, FIX, uid } from './fixtures';

const NEW_PASSWORD = 'tar paper sunrise';

/** An account the way an owner makes it: returns its username and temporary password. */
async function account(api: import('./fixtures').Api, role = 'rep', extra: Record<string, unknown> = {}) {
  const name = `Signin ${uid()}`;
  const made = await api.json('post', '/api/users', { name, role, ...extra });
  return { id: made.id as number, name, username: made.username as string, temp: made.temporaryPassword as string };
}

async function signInWith(page: Page, login: string, password: string) {
  const form = page.getByRole('form', { name: 'Sign in' });
  await form.getByLabel('Username or email').fill(login);
  await form.getByLabel('Password', { exact: true }).fill(password);
  await form.getByRole('button', { name: 'Sign in' }).click();
}

async function choosePassword(page: Page, temp: string, next = NEW_PASSWORD) {
  const form = page.getByRole('form', { name: 'Change password' });
  await form.getByLabel('Temporary password').fill(temp);
  await form.getByLabel('New password', { exact: true }).fill(next);
  await form.getByLabel('New password again').fill(next);
  await form.getByRole('button', { name: 'Save new password' }).click();
}

// Wrong passwords answer 401/400/429, which the browser logs as failed requests; one test cuts the connection.
test.use({ allowConsole: /status of (400|401|429)|ERR_INTERNET_DISCONNECTED/ });

test('[R01] Sign in › first sign-in with a temporary password, choose your own, then stay signed in', async ({ page, api }) => {
  const a = await account(api);
  await page.goto('/');
  await expect(page.getByRole('form', { name: 'Sign in' })).toBeVisible();
  await signInWith(page, a.username.toUpperCase(), a.temp); // usernames aren't case sensitive
  await expect(page.getByRole('heading', { name: `Welcome, Signin` })).toBeVisible();
  await expect(page.getByText(`Your username is ${a.username}`)).toBeVisible();
  // Nothing else is reachable until they pick their own password.
  expect((await page.request.get('/api/contacts')).status()).toBe(403);

  // Mismatched and weak passwords are explained.
  const form = page.getByRole('form', { name: 'Change password' });
  await form.getByLabel('Temporary password').fill(a.temp);
  await form.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await form.getByLabel('New password again').fill('something else');
  await form.getByRole('button', { name: 'Save new password' }).click();
  await expect(form.getByRole('alert')).toHaveText('The two new passwords don’t match.');
  await choosePassword(page, a.temp, 'password123');
  await expect(form.getByRole('alert')).toContainText('too common');

  await choosePassword(page, a.temp);
  await expect(page.getByRole('heading', { name: 'Board' })).toBeVisible();
  await expect(page.getByTestId('current-user')).toContainText(a.name);
  // Stays signed in: a reload (or closing and reopening the app) goes straight in.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Board' })).toBeVisible();
  const cookie = (await page.context().cookies()).find((c) => c.name === 'sid')!;
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.expires * 1000 - Date.now()).toBeGreaterThan(300 * 86_400_000);
});

test('[R01] Sign in › by email; wrong password; shared email asks for the username', async ({ page, api }) => {
  const tag = uid();
  const a = await account(api, 'rep', { email: `own${tag}@example.com` });
  await page.goto('/');
  await signInWith(page, `own${tag}@example.com`, 'definitely wrong');
  await expect(page.getByRole('alert')).toHaveText('That username/email and password don’t match.');
  await expect(page.getByRole('form', { name: 'Sign in' }).getByLabel('Password', { exact: true })).toHaveValue('');

  // Two accounts on one email (like Nicholas and David).
  await account(api, 'owner', { email: `shared${tag}@example.com` });
  await account(api, 'owner', { email: `shared${tag}@example.com` });
  await signInWith(page, `shared${tag}@example.com`, 'anything goes');
  await expect(page.getByRole('alert')).toHaveText('More than one person uses this email. Sign in with your username instead.');

  await signInWith(page, `own${tag}@example.com`, a.temp);
  await expect(page.getByRole('heading', { name: 'Welcome, Signin' })).toBeVisible();
});

test('[A02] Account menu › Change password, Sign out on my other devices, Sign out', async ({ page, api, browser, baseURL }) => {
  const a = await account(api);
  await page.goto('/');
  await signInWith(page, a.username, a.temp);
  await choosePassword(page, a.temp);
  await expect(page.getByRole('heading', { name: 'Board' })).toBeVisible();

  // A second device.
  const other = await browser.newContext({ baseURL, serviceWorkers: 'block' });
  const tablet = await other.newPage();
  await tablet.goto('/');
  await signInWith(tablet, a.username, NEW_PASSWORD);
  await expect(tablet.getByRole('heading', { name: 'Board' })).toBeVisible();

  await page.getByTestId('current-user').click();
  const menu = page.getByRole('dialog', { name: a.name });
  await expect(menu).toContainText(`Signed in as ${a.username}`);
  await menu.getByRole('button', { name: 'Sign out on my other devices' }).click();
  await expect(page.getByText('Signed out on 1 other device')).toBeVisible();
  await tablet.reload();
  await expect(tablet.getByRole('form', { name: 'Sign in' })).toBeVisible();
  await other.close();

  // Change password.
  await menu.getByRole('button', { name: 'Change password' }).click();
  const form = page.getByRole('form', { name: 'Change password' });
  await form.getByLabel('Current password').fill(NEW_PASSWORD);
  await form.getByLabel('New password', { exact: true }).fill('ridge vent morning');
  await form.getByLabel('New password again').fill('ridge vent morning');
  await form.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByText('Password changed.')).toBeVisible();

  // Sign out, then back in with the new password.
  await page.getByTestId('current-user').click();
  await page.getByRole('dialog', { name: a.name }).getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('form', { name: 'Sign in' })).toBeVisible();
  expect((await page.request.get('/api/contacts')).status()).toBe(401);
  await signInWith(page, a.username, NEW_PASSWORD);
  await expect(page.getByRole('alert')).toBeVisible();
  await signInWith(page, a.username, 'ridge vent morning');
  await expect(page.getByRole('heading', { name: 'Board' })).toBeVisible();
});

test('[A02] Account menu › Sign out waits until photos have uploaded', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  await page.route('**/api/jobs/*/photos', (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue()));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles(path.join(FIX, 'roof-4.jpg'));
  await expect(page.getByTestId('offline-badge')).toContainText('1 waiting');
  await page.getByTestId('current-user').click();
  const menu = page.getByRole('dialog', { name: 'Nicholas Falk' });
  await menu.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(menu.getByRole('alert')).toContainText('1 photo is still waiting to upload');
  await expect(page.getByRole('form', { name: 'Sign in' })).toHaveCount(0);
  // Once it has gone, signing out works.
  await page.unroute('**/api/jobs/*/photos');
  await menu.getByRole('button', { name: 'Close' }).click();
  await page.getByTestId('offline-badge').click();
  await page.getByRole('dialog', { name: 'Waiting uploads' }).getByRole('button', { name: 'Retry now' }).click();
  await expect(page.getByRole('dialog', { name: 'Waiting uploads' })).toContainText('Nothing is waiting to upload.');
  await page.getByRole('dialog', { name: 'Waiting uploads' }).getByRole('button', { name: 'Close' }).first().click();
  await page.getByTestId('current-user').click();
  await page.getByRole('dialog', { name: 'Nicholas Falk' }).getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('form', { name: 'Sign in' })).toBeVisible();
});

test('[A23] Settings › Reset password and Sign out everywhere (owner)', async ({ page, signIn, api, browser, baseURL }) => {
  const a = await account(api);
  // The person signs in on their phone and picks a password.
  const phoneCtx = await browser.newContext({ baseURL, serviceWorkers: 'block' });
  const phone = await phoneCtx.newPage();
  await phone.goto('/');
  await signInWith(phone, a.username, a.temp);
  await choosePassword(phone, a.temp);
  await expect(phone.getByRole('heading', { name: 'Board' })).toBeVisible();

  await signIn(OWNER);
  await page.goto('/settings');
  const row = page.getByRole('region', { name: 'Users' }).getByTestId('user-row').filter({ hasText: a.name });
  await expect(row).toContainText('Signed in on 1 device');

  // Lost phone: sign out everywhere.
  await row.getByRole('button', { name: 'Sign out everywhere' }).click();
  await page.getByRole('dialog', { name: `Sign ${a.name} out everywhere?` }).getByRole('button', { name: 'Sign out everywhere' }).click();
  await expect(page.getByText('Signed out on 1 device')).toBeVisible();
  await phone.reload();
  await expect(phone.getByRole('form', { name: 'Sign in' })).toBeVisible();

  // Forgotten password: reset gives a new temporary password; the old one stops working.
  await row.getByRole('button', { name: 'Reset password' }).click();
  await page.getByRole('dialog', { name: `Reset ${a.name}'s password?` }).getByRole('button', { name: 'Reset password' }).click();
  const dlg = page.getByRole('dialog', { name: `Temporary password for ${a.name}` });
  const temp = (await dlg.getByTestId('temp-password').textContent())!;
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(row).toContainText('Temporary password');
  await signInWith(phone, a.username, NEW_PASSWORD);
  await expect(phone.getByRole('alert')).toBeVisible();
  await signInWith(phone, a.username, temp);
  await expect(phone.getByRole('heading', { name: 'Welcome, Signin' })).toBeVisible();
  await phoneCtx.close();
});

test('[A24] Sign in › too many wrong passwords lock the account for a while', async ({ page, api }) => {
  const a = await account(api);
  await page.goto('/');
  for (let i = 0; i < 8; i++) {
    await signInWith(page, a.username, `wrong guess ${i}`);
    await expect(page.getByRole('alert')).toBeVisible();
  }
  await signInWith(page, a.username, a.temp);
  await expect(page.getByRole('alert')).toContainText('This account is locked for 15 more minutes');
  // An owner's reset unlocks it.
  const reset = await api.json('post', `/api/users/${a.id}/reset-password`);
  await signInWith(page, a.username, reset.temporaryPassword);
  await expect(page.getByRole('heading', { name: 'Welcome, Signin' })).toBeVisible();
});
