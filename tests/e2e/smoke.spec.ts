import { test, expect, OWNER } from './fixtures';

test('smoke: board loads', async ({ page, signIn, api }) => {
  await api.contact();
  await signIn(OWNER);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Board' })).toBeVisible();
  await page.screenshot({ path: `test-results/smoke-${test.info().project.name}.png`, fullPage: false });
});
