import { test, expect, OWNER, REP, uid, openDetails, type Api } from './fixtures';

/** One lead owned by Paxton (rep) and one owned by another rep, plus office and crew users. */
async function world(api: Api) {
  const office = await api.user(`Office ${uid()}`, 'office');
  const crew = await api.user(`Crew ${uid()}`, 'crew');
  const rep2 = await api.user(`Rep ${uid()}`, 'rep');
  const storm = `Perm-${uid()}`;
  const own = await api.contact({ assignedRepId: REP, stormTag: storm });
  const other = await api.contact({ assignedRepId: rep2.id, stormTag: storm });
  return { office, crew, rep2, own, other, storm };
}

test('[PERM] Owner › sees and edits everything, has Photos feed and Settings', async ({ page, signIn, api }) => {
  const w = await world(api);
  await signIn(OWNER);
  await page.goto(`/jobs/${w.other.jobId}`);
  await expect(page.getByLabel('Job stage')).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Take photo' })).toBeVisible();
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByRole('button', { name: 'Upload file' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: /Photos/ })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Settings' })).toBeVisible();
  expect(await api.as(OWNER).status('get', '/api/feed')).toBe(200);
});

test('[PERM] Sales rep › own leads editable; other leads view-only; no Settings or feed', async ({ page, signIn, api }) => {
  const w = await world(api);
  await signIn(REP);
  // Own lead: full control.
  await page.goto(`/jobs/${w.own.jobId}`);
  await expect(page.getByLabel('Job stage')).toBeEnabled();
  await openDetails(page);
  await expect(page.getByRole('region', { name: 'Insurance details' }).getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take photo' })).toBeVisible();
  // Another rep's lead: visible, read-only.
  await page.goto(`/jobs/${w.other.jobId}`);
  await expect(page.getByRole('heading', { name: w.other.name })).toBeVisible();
  await expect(page.getByLabel('Job stage')).toBeDisabled();
  await openDetails(page);
  await expect(page.getByRole('region', { name: 'Insurance details' }).getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(page.getByLabel('Claim number')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Take photo' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByRole('button', { name: 'Upload file' })).toHaveCount(0);
  await page.goto(`/contacts/${w.other.id}`);
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Archive' })).toHaveCount(0);
  // Board: only their own cards, and no rep filter.
  await page.goto(`/?storm=${w.storm}`);
  await expect(page.getByLabel(`Stage for ${w.own.name}`)).toBeEnabled();
  await expect(page.getByLabel(`Stage for ${w.other.name}`)).toHaveCount(0);
  await expect(page.getByLabel('Filter by rep')).toHaveCount(0);
  // API agrees.
  const rep = api.as(REP);
  expect(await rep.status('post', `/api/jobs/${w.other.jobId}/stage`, { stage: 'claim_filed' })).toBe(403);
  expect(await rep.status('post', `/api/jobs/${w.own.jobId}/stage`, { stage: 'claim_filed' })).toBe(200);
  expect(await rep.status('put', `/api/contacts/${w.other.id}`, { firstName: 'x' })).toBe(403);
  expect(await rep.status('get', '/api/feed')).toBe(403);
  expect(await rep.status('put', '/api/settings', { companyName: 'x' })).toBe(403);
  expect(await rep.status('post', '/api/users', { name: 'x', role: 'owner' })).toBe(403);
});

test('[PERM] Office › sees and edits all, moves any lead, uploads documents; no Settings or feed', async ({ page, signIn, api }) => {
  const w = await world(api);
  await signIn(w.office.id);
  await page.goto(`/jobs/${w.other.jobId}`);
  await page.getByLabel('Job stage').selectOption('claim_filed');
  await expect.poll(async () => (await api.job(w.other.jobId)).stage).toBe('claim_filed');
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByRole('button', { name: 'Upload file' })).toBeVisible();
  await page.goto(`/contacts/${w.other.id}`);
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: /Photos/ })).toHaveCount(0);
  const office = api.as(w.office.id);
  expect(await office.status('get', '/api/feed')).toBe(403);
  expect(await office.status('put', '/api/settings', { companyName: 'x' })).toBe(403);
  expect(await office.status('put', `/api/jobs/${w.own.jobId}`, { claimNumber: 'OFF-1' })).toBe(200);
});

test('[PERM] Crew › only Builds and Needs attention; their builds read-only except Mark build complete; photos on their builds', async ({ page, signIn, api }) => {
  const w = await world(api);
  await api.json('post', `/api/jobs/${w.other.jobId}/stage`, { stage: 'job_scheduled' });
  await signIn(w.crew.id);
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' }).first();
  await expect(nav.getByRole('link')).toHaveText([/Builds$/, /Needs attention/]);
  await page.goto(`/jobs/${w.other.jobId}`);
  await expect(page.getByRole('heading', { name: w.other.street })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Insurance details' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Files' })).toHaveCount(0);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles('tests/fixtures/roof-4.jpg');
  await expect(page.getByTestId('photo-thumb')).toHaveCount(1);
  expect((await api.photos(w.other.jobId))[0].takenByName).toBe(w.crew.name);
  // Anything else: refused (the board, contacts, a job that isn't a build).
  await page.goto('/contacts');
  await expect(page.getByText('Page not found.')).toBeVisible();
  const crew = api.as(w.crew.id);
  expect(await crew.status('get', '/api/jobs')).toBe(403);
  expect(await crew.status('get', '/api/contacts')).toBe(403);
  expect(await crew.status('get', `/api/jobs/${w.own.jobId}`)).toBe(403);
  expect(await crew.status('post', `/api/jobs/${w.other.jobId}/stage`, { stage: 'claim_filed' })).toBe(403);
  expect(await crew.status('put', `/api/jobs/${w.other.jobId}`, { claimNumber: 'x' })).toBe(403);
  expect(await crew.status('post', '/api/contacts', { firstName: 'x' })).toBe(403);
  expect(await crew.status('get', '/api/feed')).toBe(403);
});
