import type { Locator, Page } from '@playwright/test';
import { test, expect, OWNER, OWNER2, REP, uid, isPhone, type Api } from './fixtures';
import { STAGES, STAGE_LABELS, type Stage } from '../../shared/constants';

/** A job on its own storm tag, so the filtered board shows only it. */
async function isolatedJob(api: Api, over: Record<string, unknown> = {}) {
  const storm = `Storm-${uid()}`;
  const c = await api.contact({ stormTag: storm, ...over });
  return { ...c, storm };
}

const card = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name},`) });
const column = (page: Page, s: Stage) => page.getByTestId(`column-${s}`);

async function lastMove(api: Api, jobId: number) {
  const job = await api.job(jobId);
  return job.history[0];
}

async function dragTo(page: Page, from: Locator, to: Locator) {
  await from.evaluate((el) => el.scrollIntoView({ inline: 'center', block: 'nearest' }));
  await page.waitForTimeout(250); // let scroll-snap settle before measuring
  const a = (await from.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + 20);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 12, a.y + 28, { steps: 4 });
  // Park the pointer mid-board (outside the auto-scroll edge zones), then bring the target column into view.
  const board = (await page.getByTestId('board-columns').boundingBox())!;
  await page.mouse.move(board.x + board.width / 2, a.y + 28, { steps: 6 });
  await to.evaluate((el) => el.scrollIntoView({ inline: 'center', block: 'nearest' }));
  await page.waitForTimeout(150);
  const b = (await to.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + 60, { steps: 10 });
  await page.mouse.move(b.x + b.width / 2 + 2, b.y + 62, { steps: 2 });
  await page.mouse.up();
}

test('[R02] Board › Card drag moves the job to every stage and logs each move', async ({ page, signIn, api }) => {
  test.slow();
  const j = await isolatedJob(api);
  await signIn(OWNER2);
  await page.goto(`/?rep=all&storm=${encodeURIComponent(j.storm)}`);
  let current: Stage = 'new_lead';
  // Every other stage, then back to New lead.
  for (const target of [...STAGES.filter((s) => s !== 'new_lead'), 'new_lead' as Stage]) {
    await dragTo(page, card(page, j.name), column(page, target));
    await expect(column(page, target).getByTestId('job-card')).toHaveCount(1);
    await expect(column(page, target).getByTestId('column-count')).toHaveText('1');
    await expect(column(page, current).getByTestId('column-count')).toHaveText('0');
    await expect.poll(async () => (await lastMove(api, j.jobId)).toStage).toBe(target);
    const move = await lastMove(api, j.jobId);
    expect(move).toMatchObject({ fromStage: current, toStage: target, userName: 'David McPherson' });
    current = target;
  }
});

test('[R02] Board › Card drag by touch (long-press and drag)', async ({ page, signIn, api }) => {
  test.skip(!isPhone(page), 'touch drag is checked at phone size');
  const j = await isolatedJob(api);
  await signIn(OWNER);
  await page.goto(`/?rep=all&storm=${encodeURIComponent(j.storm)}`);
  const from = (await card(page, j.name).boundingBox())!;
  const target = column(page, 'follow_up_soon');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: string, x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] } as never);
  const sx = from.x + from.width / 2;
  const sy = from.y + 20;
  await touch('touchStart', sx, sy); // long-press picks the card up
  await page.waitForTimeout(400);
  for (let i = 1; i <= 6; i++) await touch('touchMove', sx, sy + (40 * i) / 6);
  // While held, the board scrolls to the next column (as auto-scroll does near the edge).
  await target.evaluate((el) => el.scrollIntoView({ inline: 'center', block: 'nearest' }));
  await page.waitForTimeout(200);
  const to = (await target.boundingBox())!;
  const tx = to.x + to.width / 2;
  for (let i = 1; i <= 4; i++) await touch('touchMove', tx + i, sy + 40);
  await touch('touchEnd', tx, sy + 40);
  await expect.poll(async () => (await api.job(j.jobId)).stage).toBe('follow_up_soon');
  expect((await lastMove(api, j.jobId)).userName).toBe('Nicholas Falk');
});

test('[R03] Board › Stage dropdown on card moves the job to every stage and logs it', async ({ page, signIn, api }) => {
  test.slow();
  const j = await isolatedJob(api);
  await signIn(OWNER);
  await page.goto(`/?rep=all&storm=${encodeURIComponent(j.storm)}`);
  let current: Stage = 'new_lead';
  for (const target of [...STAGES.filter((s) => s !== 'new_lead'), 'new_lead' as Stage]) {
    await page.getByLabel(`Stage for ${j.name}`).selectOption(target);
    await expect(column(page, target).getByTestId('column-count')).toHaveText('1');
    await expect(column(page, current).getByTestId('column-count')).toHaveText('0');
    await expect.poll(async () => (await lastMove(api, j.jobId)).toStage).toBe(target);
    expect(await lastMove(api, j.jobId)).toMatchObject({ fromStage: current, toStage: target, userName: 'Nicholas Falk' });
    current = target;
  }
});

test('[R04] Board › Board / List toggle switches views', async ({ page, signIn, api }) => {
  const j = await isolatedJob(api);
  await api.json('post', `/api/jobs/${j.jobId}/stage`, { stage: 'claim_filed' });
  await signIn(OWNER);
  await page.goto(`/?rep=all&storm=${encodeURIComponent(j.storm)}`);
  await expect(page.getByTestId('board-columns')).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'List' }).click();
  await expect(page.getByTestId('board-columns')).toBeHidden();
  const group = page.getByRole('region', { name: `${STAGE_LABELS.claim_filed} group` });
  await expect(group.getByTestId('list-row')).toHaveCount(1);
  await expect(group.getByTestId('list-row')).toContainText(j.name);
  await expect(group.getByTestId('group-count')).toHaveText('1');
  // The list also moves jobs.
  await group.getByLabel(`Stage for ${j.name}`).selectOption('scope_received');
  await expect(page.getByRole('region', { name: `${STAGE_LABELS.scope_received} group` }).getByTestId('list-row')).toHaveCount(1);
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Board' }).click();
  await expect(column(page, 'scope_received').getByTestId('job-card')).toHaveCount(1);
});

test('[R05] Board › Opens on my own jobs; Rep (All reps), storm tag and lead source filters, and Clear', async ({ page, signIn, api }) => {
  const storm = `Storm-${uid()}`;
  const rep2 = await api.user(`Rep ${uid()}`, 'rep');
  const a = await api.contact({ stormTag: storm, leadSource: 'door_knock', assignedRepId: REP });
  const b = await api.contact({ stormTag: storm, leadSource: 'online', assignedRepId: rep2.id });
  const other = await api.contact({ stormTag: `Other-${uid()}`, leadSource: 'online', assignedRepId: rep2.id });
  const mine = await api.contact({ stormTag: storm, leadSource: 'online', assignedRepId: OWNER });
  await signIn(OWNER);
  await page.goto('/');
  const filters = page.getByRole('group', { name: 'Board filters' });
  // The board opens on the signed-in person's own jobs.
  await expect(filters.getByLabel('Filter by rep')).toHaveValue(String(OWNER));
  await filters.getByLabel('Filter by storm tag').selectOption(storm);
  await expect(page.getByTestId('job-card')).toHaveCount(1);
  await expect(card(page, mine.name)).toBeVisible();
  await filters.getByLabel('Filter by rep').selectOption('all');
  await expect(page.getByTestId('job-card')).toHaveCount(3);
  await expect(column(page, 'new_lead').getByTestId('column-count')).toHaveText('3');
  await filters.getByLabel('Filter by rep').selectOption(String(rep2.id));
  await expect(page.getByTestId('job-card')).toHaveCount(1);
  await expect(card(page, b.name)).toBeVisible();
  await filters.getByLabel('Filter by rep').selectOption('all');
  await filters.getByLabel('Filter by lead source').selectOption('door_knock');
  await expect(page.getByTestId('job-card')).toHaveCount(1);
  await expect(card(page, a.name)).toBeVisible();
  await filters.getByRole('button', { name: 'Clear' }).click();
  // Clear goes back to the default: this person's own jobs.
  await expect(filters.getByLabel('Filter by rep')).toHaveValue(String(OWNER));
  await expect(card(page, mine.name)).toBeVisible();
  await expect(card(page, a.name)).toHaveCount(0);
  await expect(card(page, other.name)).toHaveCount(0);
  await expect(filters.getByLabel('Filter by storm tag')).toHaveValue('');
});

test('[R06] Board › Card tap opens the job page', async ({ page, signIn, api }) => {
  const j = await isolatedJob(api);
  await signIn(OWNER);
  await page.goto(`/?rep=all&storm=${encodeURIComponent(j.storm)}`);
  await card(page, j.name).click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${j.jobId}`));
  await expect(page.getByRole('heading', { name: j.name })).toBeVisible();
});

test('[R06] Board › Back from a job returns to the same stage, not the first column', async ({ page, signIn, api }) => {
  const j = await isolatedJob(api);
  await api.json('post', `/api/jobs/${j.jobId}/stage`, { stage: 'depreciation_received' });
  await signIn(OWNER);
  await page.goto(`/?rep=all&storm=${encodeURIComponent(j.storm)}`);
  const cols = page.getByTestId('board-columns');
  await card(page, j.name).evaluate((el) => el.scrollIntoView({ inline: 'start', block: 'nearest' }));
  await page.waitForTimeout(300); // let scroll-snap settle
  const before = await cols.evaluate((el) => el.scrollLeft);
  expect(before).toBeGreaterThan(0);
  await card(page, j.name).click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${j.jobId}`));
  await page.getByTestId('back-button').click();
  await expect(card(page, j.name)).toBeInViewport();
  expect(Math.abs((await cols.evaluate((el) => el.scrollLeft)) - before)).toBeLessThan(5);
});

test('[R07] Board › + New lead opens the new contact form', async ({ page, signIn }) => {
  await signIn(OWNER);
  await page.goto('/');
  await page.getByRole('link', { name: '+ New lead' }).click();
  await expect(page).toHaveURL(/\/contacts\/new$/);
  await expect(page.getByRole('heading', { name: 'New contact' })).toBeVisible();
});

test('[R02] Board › cards show homeowner, address, rep and days in stage', async ({ page, signIn, api }) => {
  const j = await isolatedJob(api);
  await signIn(OWNER);
  await page.goto(`/?rep=all&storm=${encodeURIComponent(j.storm)}`);
  const c = card(page, j.name);
  await expect(c).toContainText(j.name);
  await expect(c).toContainText(`${j.street}, Raleigh, NC 27601`);
  await expect(c).toContainText('Paxton Merriss');
  await expect(c.getByTestId('days-in-stage')).toHaveText('Today in stage');
});
