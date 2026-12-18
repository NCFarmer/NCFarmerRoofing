import { test, expect, OWNER, REP, uid, openDetails } from './fixtures';

const year = new Date().getFullYear();

test('[R52] Job page › Job type, Total job value, Deposit date and Paid date save; Paid in full fills today', async ({ page, signIn, api }) => {
  const storm = `Value-${uid()}`;
  const c = await api.contact({ stormTag: storm });
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  await openDetails(page);
  const form = page.getByRole('region', { name: 'Insurance details' });
  await form.getByLabel('Job type').selectOption('retail');
  await form.getByLabel('Total job value ($)').fill('14,500');
  await expect(form.getByLabel('Paid date')).toHaveCount(0);
  await form.getByLabel('Paid in full').check();
  const today = await page.evaluate(() => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  });
  await expect(form.getByLabel('Paid date')).toHaveValue(today);
  await form.getByLabel('Paid date').fill(`${year}-02-14`);
  await form.getByLabel('Deposit date').fill(`${year}-01-20`);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByTestId('save-state')).toHaveText('Saved');
  expect(await api.job(c.jobId)).toMatchObject({ jobType: 'retail', totalValueCents: 1450000, paidInFull: true, paidAt: `${year}-02-14`, soldAt: `${year}-01-20` });
  // Shown on the job header, the board card and the contact page.
  await expect(page.getByTestId('job-value')).toContainText('Retail');
  await expect(page.getByTestId('job-value')).toContainText('$14,500');
  await expect(page.getByTestId('job-value')).toContainText('Paid Feb 14');
  await page.goto(`/contacts/${c.id}`);
  await expect(page.getByTestId('job-row')).toContainText('$14,500');
  await page.goto(`/?rep=all&storm=${storm}`);
  await expect(page.getByRole('button', { name: new RegExp(`^${c.name},`) })).toContainText('$14,500');
  // Unticking Paid in full clears the date.
  await page.goto(`/jobs/${c.jobId}`);
  await openDetails(page);
  await form.getByLabel('Paid in full').uncheck();
  await expect(form.getByLabel('Paid date')).toHaveCount(0);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect.poll(async () => (await api.job(c.jobId)).paidAt).toBeNull();
});

test('[R53] Revenue › wheels per rep and company total, insurance and retail, by year', async ({ page, signIn, api }) => {
  // Its own rep, so other tests' jobs don't change these numbers.
  const rep = await api.user(`Wheel Rep ${uid()}`, 'rep');
  const add = async (type: string, value: string, paidAt: string) => {
    const c = await api.contact({ assignedRepId: rep.id });
    await api.json('put', `/api/jobs/${c.jobId}`, { jobType: type, totalValue: value, paidInFull: true, paidAt });
  };
  await add('insurance', '18000', `${year}-01-01`);
  await add('insurance', '6000', `${year}-05-20`);
  await add('retail', '8000', `${year}-07-04`);
  await add('retail', '99000', `${year - 1}-12-31`); // last year
  const notPaid = await api.contact({ assignedRepId: rep.id });
  await api.json('put', `/api/jobs/${notPaid.jobId}`, { totalValue: '50000' });

  await signIn(OWNER);
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Revenue' }).click();
  await expect(page.getByRole('heading', { name: 'Revenue' })).toBeVisible();
  await expect(page.getByTestId('wheel-company')).toBeVisible();
  const wheel = page.getByTestId(`wheel-rep-${rep.id}`);
  await expect(wheel.getByTestId('wheel-total')).toHaveText('$32,000');
  await expect(wheel.getByTestId('legend-insurance')).toContainText('$24,000');
  await expect(wheel.getByTestId('legend-insurance')).toContainText('75%');
  await expect(wheel.getByTestId('legend-retail')).toContainText('$8,000');
  await expect(wheel).toContainText('3 jobs');
  // Two coloured parts, blue and orange.
  await expect(wheel.locator('[data-part="insurance"]')).toHaveAttribute('stroke', '#257de0');
  await expect(wheel.locator('[data-part="retail"]')).toHaveAttribute('stroke', '#f47230');
  // Hovering a part shows its own amount in the middle.
  await wheel.getByTestId('legend-retail').hover();
  await expect(wheel.getByTestId('wheel-total')).toHaveText('$8,000');

  await page.getByLabel('Year').selectOption(String(year - 1));
  await expect(wheel.getByTestId('wheel-total')).toHaveText('$99,000');
  await expect(wheel.getByTestId('legend-retail')).toContainText('100%');
  await expect(page.getByTestId('revenue-range')).toHaveText(`Jan 1 – Dec 31 ${year - 1}`);

  // Quarterly: Q1 has the Jan 1 job only; Q3 the Jul 4 one.
  const period = page.getByRole('group', { name: 'Show' });
  await period.getByRole('button', { name: 'Quarterly' }).click();
  await page.getByLabel('Year').selectOption(String(year));
  await page.getByLabel('Quarter').selectOption('1');
  await expect(page.getByTestId('revenue-range')).toHaveText(`Jan 1 – Mar 31 ${year}`);
  await expect(wheel.getByTestId('wheel-total')).toHaveText('$18,000');
  await expect(page.getByTestId('wheel-company').locator('figcaption')).toHaveText(`Company Q1 ${year}`);
  if (new Date().getMonth() >= 6) {
    await page.getByLabel('Quarter').selectOption('3');
    await expect(wheel.getByTestId('wheel-total')).toHaveText('$8,000');
  }
  // All time: every year together.
  await period.getByRole('button', { name: 'All time' }).click();
  await expect(page.getByLabel('Year')).toHaveCount(0);
  await expect(page.getByTestId('revenue-range')).toHaveText('every year');
  await expect(wheel.getByTestId('wheel-total')).toHaveText('$131,000');
  await expect(wheel.getByTestId('legend-retail')).toContainText('$107,000');
  await period.getByRole('button', { name: 'Year to date' }).click();
  await expect(wheel.getByTestId('wheel-total')).toHaveText('$32,000');

  // The rep sees only their own wheel.
  await signIn(rep.id);
  await page.goto('/revenue');
  await expect(page.getByTestId(`wheel-rep-${rep.id}`).getByTestId('wheel-total')).toHaveText('$32,000');
  await expect(page.getByTestId('wheel-company')).toHaveCount(0);
  await expect(page.locator('[data-testid^="wheel-rep-"]')).toHaveCount(1);
  // Everyone sees who is leading the current quarter (the name only).
  await expect(page.getByTestId('quarter-leader')).toContainText('Leading this quarter:');
});

test('[R53] Revenue › a rep with no paid jobs gets an empty $0 wheel; crew have no Revenue page', async ({ page, signIn, api }) => {
  const rep = await api.user(`Empty Rep ${uid()}`, 'rep');
  const crew = await api.user(`Crew ${uid()}`, 'crew');
  await signIn(rep.id);
  await page.goto('/revenue');
  const wheel = page.getByTestId(`wheel-rep-${rep.id}`);
  await expect(wheel.getByTestId('wheel-total')).toHaveText('$0');
  await expect(wheel.getByTestId('wheel-empty')).toBeVisible();
  await signIn(crew.id);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Revenue' })).toHaveCount(0);
});

test('[R54] Job page › Delete this job (with confirm) removes an extra job; the only job has no Delete', async ({ page, signIn, api }) => {
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}`);
  await expect(page.getByRole('button', { name: 'Delete this job' })).toHaveCount(0);
  const extra = await api.json('post', `/api/properties/${c.propertyId}/jobs`);
  await api.photo(extra.jobId);
  await page.goto(`/jobs/${extra.jobId}`);
  await page.getByRole('button', { name: 'Delete this job' }).click();
  const dlg = page.getByRole('dialog', { name: `Delete job #${extra.jobId}?` });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  expect((await api.job(extra.jobId)).id).toBe(extra.jobId);
  await page.getByRole('button', { name: 'Delete this job' }).click();
  await dlg.getByRole('button', { name: 'Delete job' }).click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${c.id}$`));
  await expect(page.getByTestId('job-row')).toHaveCount(1);
  expect(await api.status('get', `/api/jobs/${extra.jobId}`)).toBe(404);
});

test('[R02] Board › a homeowner with two jobs shows the job number on each card', async ({ page, signIn, api }) => {
  const storm = `Two-${uid()}`;
  const c = await api.contact({ stormTag: storm });
  const second = await api.json('post', `/api/properties/${c.propertyId}/jobs`);
  await signIn(REP);
  await page.goto(`/?rep=all&storm=${storm}`);
  const cards = page.getByTestId('job-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: `Job #${c.jobId}` })).toHaveCount(1);
  await expect(cards.filter({ hasText: `Job #${second.jobId}` })).toHaveCount(1);
});
