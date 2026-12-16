import { test, expect, OWNER, OWNER2, REP, openDetails, isPhone } from './fixtures';
import { pdfText } from '../unit/pdf-utils';
import { STAGES, type Stage } from '../../shared/constants';

test('[R23] Job page › Stage dropdown moves the job to every stage and logs it', async ({ page, signIn, api }) => {
  test.slow();
  const c = await api.contact();
  await signIn(OWNER2);
  await page.goto(`/jobs/${c.jobId}?tab=history`);
  let current: Stage = 'new_lead';
  for (const target of [...STAGES.filter((s) => s !== 'new_lead'), 'new_lead' as Stage]) {
    await page.getByLabel('Job stage').selectOption(target);
    await expect.poll(async () => (await api.job(c.jobId)).stage).toBe(target);
    await expect(page.getByLabel('Job stage')).toHaveValue(target);
    const job = await api.job(c.jobId);
    expect(job.history[0]).toMatchObject({ fromStage: current, toStage: target, userName: 'David McPherson' });
    current = target;
  }
  await expect(page.getByTestId('history-row')).toHaveCount(STAGES.length + 1);
});

test('[R24] Job page › Insurance fields + Save saves and shows the saved state', async ({ page, signIn, api }) => {
  const c = await api.contact();
  const crew = await api.user(`Crew ${Date.now()}`, 'crew');
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  const form = page.getByRole('region', { name: 'Insurance details' });
  // Folded on phones, open on desktop; the toggle works both ways.
  const toggle = form.getByRole('button', { name: /Insurance and job details/ });
  await expect(toggle).toHaveAttribute('aria-expanded', isPhone(page) ? 'false' : 'true');
  await openDetails(page);
  await expect(form.getByRole('button', { name: 'Save' })).toBeDisabled();
  await form.getByLabel('Inspection date').fill('2026-06-01T09:30');
  await form.getByLabel('Insurance company').fill('State Farm');
  await form.getByLabel('Claim number').fill('SF-12345');
  await form.getByLabel('Date of loss').fill('2026-05-14');
  await form.getByLabel('Adjuster name').fill('Alex Adjuster');
  await form.getByLabel('Adjuster phone').fill('919-555-0000');
  await form.getByLabel('Adjuster meeting').fill('2026-06-10T14:00');
  await form.getByLabel('Claim decision').selectOption('approved');
  await form.getByLabel('Build date').fill('2026-07-01');
  await form.getByLabel(crew.name).check();
  await form.getByLabel('ACV check received').check();
  await form.getByLabel('Depreciation received').check();
  await form.getByLabel('Paid in full').check();
  await expect(form.getByTestId('save-state')).toHaveText('Unsaved changes');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByTestId('save-state')).toHaveText('Saved');
  await expect(form.getByRole('button', { name: 'Saved ✓' })).toBeVisible();
  const job = await api.job(c.jobId);
  expect(job).toMatchObject({
    insuranceCompany: 'State Farm',
    claimNumber: 'SF-12345',
    dateOfLoss: '2026-05-14',
    adjusterName: 'Alex Adjuster',
    adjusterPhone: '919-555-0000',
    claimDecision: 'approved',
    buildDate: '2026-07-01',
    crewUserIds: [crew.id],
    acvReceived: true,
    depreciationReceived: true,
    paidInFull: true,
  });
  // Times are entered in local time (New York in tests) and stored as UTC.
  expect(job.inspectionDate).toBe('2026-06-01T13:30:00.000Z');
  expect(job.adjusterMeetingDate).toBe('2026-06-10T18:00:00.000Z');
  await page.reload();
  await openDetails(page);
  await expect(form.getByLabel('Claim number')).toHaveValue('SF-12345');
  await expect(form.getByLabel('Inspection date')).toHaveValue('2026-06-01T09:30');
  // Folding shows a one-line summary.
  await toggle.click();
  await expect(toggle).toContainText('State Farm · Claim SF-12345 · Claim approved');
});

test('[R25] Job page › Denied actions: Request re-inspection, Appeal, Close as lost', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await api.json('post', `/api/jobs/${c.jobId}/stage`, { stage: 'denied' });
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  const actions = page.getByRole('group', { name: 'Denied actions' });

  await actions.getByRole('button', { name: 'Appeal' }).click();
  await expect(page.getByText('Appealing', { exact: true })).toBeVisible();
  await expect.poll(async () => (await api.job(c.jobId)).deniedAction).toBe('appeal');
  expect((await api.job(c.jobId)).stage).toBe('denied');

  await actions.getByRole('button', { name: 'Request re-inspection' }).click();
  await expect(page.getByLabel('Job stage')).toHaveValue('adjuster_meeting_scheduled');
  await expect(actions).toBeHidden();
  const j1 = await api.job(c.jobId);
  expect(j1.history[0]).toMatchObject({ fromStage: 'denied', toStage: 'adjuster_meeting_scheduled', userName: 'Nicholas Falk' });

  await page.getByLabel('Job stage').selectOption('denied');
  await expect(actions).toBeVisible();
  await actions.getByRole('button', { name: 'Close as lost' }).click();
  await expect(page.getByLabel('Job stage')).toHaveValue('closed_lost');
  expect((await api.job(c.jobId)).deniedAction).toBe('lost');
});

test('[R26] Job page › Reopen (Closed: no damage only) moves the job to New lead', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  await expect(page.getByRole('button', { name: 'Reopen' })).toHaveCount(0);
  await page.getByLabel('Job stage').selectOption('closed_no_damage');
  await page.getByRole('button', { name: 'Reopen' }).click();
  await expect(page.getByLabel('Job stage')).toHaveValue('new_lead');
  await expect(page.getByRole('button', { name: 'Reopen' })).toHaveCount(0);
  expect((await api.job(c.jobId)).history[0]).toMatchObject({ fromStage: 'closed_no_damage', toStage: 'new_lead' });
});

test('[R27] Job page › Photos tab / Files tab / History tab show that list', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await api.photo(c.jobId);
  await api.document(c.jobId, 'permit');
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  const tabs = page.getByRole('tablist', { name: 'Job sections' });
  await expect(tabs.getByRole('tab', { name: 'Photos' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('photo-thumb')).toHaveCount(1);
  await tabs.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByTestId('file-row')).toHaveCount(1);
  await expect(page.getByTestId('photo-thumb')).toHaveCount(0);
  await tabs.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByTestId('history-row')).toHaveCount(1);
  await expect(page.getByTestId('history-row')).toContainText('Created in New lead');
  await tabs.getByRole('tab', { name: 'Photos' }).click();
  await expect(page.getByTestId('photo-thumb')).toHaveCount(1);
});

test('[A17] Job page › homeowner link, phone link and Directions', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  // Shown as (919) 555-0101; the link still dials the plain number.
  await expect(page.getByRole('link', { name: `(${c.phone.slice(0, 3)}) ${c.phone.slice(3, 6)}-${c.phone.slice(6)}` })).toHaveAttribute('href', `tel:${c.phone}`);
  await expect(page.getByRole('link', { name: 'Directions' })).toHaveAttribute('href', `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${c.street}, Raleigh, NC 27601`)}`);
  await page.getByRole('link', { name: c.name }).click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${c.id}$`));
});

test('[A37] Job page › Roof system, View warranty certificate opens the filled-in, signed warranty', async ({ page, signIn, api }) => {
  const c = await api.contact({ assignedRepId: REP, firstName: 'Wendy', lastName: 'Warranty' });
  await signIn(REP);
  await page.goto(`/jobs/${c.jobId}`);
  await openDetails(page);
  const form = page.getByRole('region', { name: 'Insurance details' });
  await form.getByLabel('Roof system', { exact: true }).selectOption('JD Metal Standing Seam Metal Roof System');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByTestId('save-state')).toHaveText('Saved');
  expect((await api.job(c.jobId)).roofSystem).toBe('JD Metal Standing Seam Metal Roof System');
  const link = form.getByTestId('warranty-link');
  await expect(link).toHaveAttribute('href', `/api/jobs/${c.jobId}/warranty.pdf`);
  await expect(link).toHaveAttribute('target', '_blank');
  const res = await page.request.get(`/api/jobs/${c.jobId}/warranty.pdf`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('application/pdf');
  const text = (await pdfText(Buffer.from(await res.body()))).replace(/\s+/g, ' ');
  expect(text).toContain('Wendy Warranty');
  expect(text).toContain('JD Metal Standing Seam Metal Roof System');
  expect(text).toContain('Niko F');
});
