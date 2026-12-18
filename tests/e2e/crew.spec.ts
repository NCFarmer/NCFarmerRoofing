import path from 'node:path';
import Database from 'better-sqlite3';
import { test, expect, OWNER, REP, TEST_DATA_DIR, uid, withLock } from './fixtures';

test('[A32] Crew app › Builds: open a build, call or text the homeowner, Mark build complete, Undo', async ({ page, signIn, api }) => {
  const crew = await api.user(`Crew ${uid()}`, 'crew');
  const c = await api.contact({ assignedRepId: REP, firstName: 'Bea', phone: '9195550142' });
  await api.json('post', `/api/jobs/${c.jobId}/stage`, { stage: 'job_scheduled' });
  await api.json('put', `/api/jobs/${c.jobId}`, { buildDate: '2027-02-03', crewUserIds: [crew.id], insuranceCompany: 'Secret Mutual', totalValue: '18000' });

  await signIn(crew.id);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Builds' })).toBeVisible();
  const card = page.getByTestId('build-card').filter({ hasText: c.street });
  await expect(card).toContainText('Build Feb 3, 2027');
  await expect(card.getByRole('link', { name: '(919) 555-0142' })).toHaveAttribute('href', 'tel:9195550142');
  await expect(card.getByRole('link', { name: 'Text' })).toHaveAttribute('href', 'sms:9195550142');
  await card.getByRole('link', { name: new RegExp(c.street) }).click();

  await expect(page.getByRole('heading', { name: new RegExp(c.street) })).toBeVisible();
  await expect(page.getByText('Secret Mutual')).toHaveCount(0);
  await expect(page.getByText('$18,000')).toHaveCount(0);
  await page.getByRole('button', { name: '✓ Mark build complete' }).click();
  await expect(page.getByText('Build complete ✓')).toBeVisible();
  await expect.poll(async () => (await api.job(c.jobId)).stage).toBe('build_complete');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: '✓ Mark build complete' })).toBeVisible();
  await expect.poll(async () => (await api.job(c.jobId)).stage).toBe('job_scheduled');

  // Back to Builds: still under To build. Mark it complete again: it moves to Completed.
  await page.getByRole('button', { name: '✓ Mark build complete' }).click();
  await expect(page.getByText('Build complete ✓')).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Builds' }).click();
  await expect(page.getByRole('region', { name: 'Completed' }).getByTestId('build-card').filter({ hasText: c.street })).toBeVisible();
});

test('[A33] Needs attention › the office reports a leak, the crew marks it fixed, the board shows it until then', async ({ page, signIn, api }) => {
  const crew = await api.user(`Crew ${uid()}`, 'crew');
  const storm = `Leak-${uid()}`;
  const what = `Drip by the chimney flashing ${uid()}`;
  const c = await api.contact({ assignedRepId: REP, firstName: 'Lee', stormTag: storm });
  await api.json('post', `/api/jobs/${c.jobId}/stage`, { stage: 'paid_in_full' });

  await api.json('put', `/api/jobs/${c.jobId}`, { crewUserIds: [crew.id] });
  await signIn(OWNER);
  // The contact shows who installed the job.
  await page.goto(`/contacts/${c.id}`);
  await expect(page.getByTestId('job-crew')).toHaveText(`Installed by: ${crew.name}`);
  await page.goto(`/jobs/${c.jobId}`);
  await expect(page.getByTestId('job-crew')).toHaveText(`Installed by: ${crew.name}`);
  const panel = page.getByRole('region', { name: 'Needs attention' });
  await expect(panel).toContainText('Nothing open');
  await panel.getByRole('button', { name: 'Report a problem' }).click();
  const dlg = page.getByRole('dialog', { name: 'Report a problem' });
  await dlg.getByLabel('Leak').check();
  await dlg.getByLabel("What's wrong").fill(what);
  // It starts out going to the crew that installed the job.
  await expect(dlg.getByLabel('Who fixes it')).toHaveValue(String(crew.id));
  await dlg.getByRole('button', { name: 'Send to crew' }).click();
  await expect(panel.getByTestId('issue-card')).toContainText(what);
  await expect(panel).toContainText('1 open');

  // The board: the job stays Paid in full, with a badge and a link to the list.
  await page.goto(`/?rep=all&storm=${storm}`);
  await expect(page.getByTestId('job-card').filter({ hasText: c.name })).toContainText('1 open issue');
  await expect(page.getByTestId('attention-link')).toBeVisible();

  await signIn(crew.id);
  await page.goto('/attention');
  const nav = page.getByRole('navigation', { name: 'Main' }).first();
  await expect(nav.getByTestId('attention-count')).toBeVisible();
  const issue = page.getByTestId('issue-card').filter({ hasText: what });
  await expect(issue).toContainText(c.street);
  await issue.getByRole('button', { name: 'Mark fixed' }).click();
  const fix = page.getByRole('dialog', { name: 'Mark fixed: Leak' });
  await fix.getByLabel('What was done (optional)').fill('Re-sealed the step flashing');
  await fix.getByRole('button', { name: 'Mark fixed' }).click();
  await expect(issue).toHaveCount(0);

  await signIn(OWNER);
  await page.goto('/attention?show=fixed');
  await expect(page.getByTestId('issue-card').filter({ hasText: what })).toContainText('Re-sealed the step flashing');
  const notes = await api.json<{ body: string }[]>('get', `/api/jobs/${c.jobId}/notes`);
  expect(notes.map((n) => n.body).join('\n')).toContain('What was done: Re-sealed the step flashing');
  expect((await api.job(c.jobId)).stage).toBe('paid_in_full');
});

/** Pretends Stripe is connected (no Stripe call is made to create a deposit link), then puts it back. */
async function withStripeKey<T>(fn: () => Promise<T>) {
  return withLock('stripe', async () => {
    const db = new Database(path.join(TEST_DATA_DIR, 'crm.db'));
    db.pragma('busy_timeout = 10000');
    const now = new Date().toISOString();
    db.prepare("insert into settings (created_at, updated_at, key, value) values (?, ?, 'stripeSecretKey', 'sk_test_e2estandin123') on conflict(key) do update set value = excluded.value").run(now, now);
    try {
      return await fn();
    } finally {
      db.prepare("delete from settings where key = 'stripeSecretKey'").run();
      db.close();
    }
  });
}

test('[A34] Deposits › Request deposit, Create link, Copy link, Email link, Turn off', async ({ page, signIn, api, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
  const c = await api.contact({ assignedRepId: REP, firstName: 'Dot', email: 'dot@example.com' });
  await withStripeKey(async () => {
    await signIn(REP);
    await page.goto(`/jobs/${c.jobId}?tab=invoices`);
    const section = page.getByRole('region', { name: 'Deposits' });
    await section.getByRole('button', { name: '+ Request deposit' }).click();
    await section.getByLabel('Deposit amount ($)').fill('2,500');
    await section.getByLabel("What it's for (optional)").fill('Materials deposit');
    await section.getByRole('button', { name: 'Create link' }).click();
    const row = section.getByTestId('deposit-row');
    await expect(row).toContainText('$2,500');
    await expect(row).toContainText('Materials deposit');
    await expect(row).toContainText('Not paid yet');
    await expect(row.getByRole('link', { name: 'Text link' })).toHaveAttribute('href', /^sms:\d+\?&body=.*%2Fapi%2Fpublic%2Fdeposit%2F/);

    await row.getByRole('button', { name: 'Email link' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByLabel('Subject')).toHaveValue(`Your deposit for ${c.street}`);
    await expect(dlg.getByLabel('Message')).toHaveValue(/\$2,500 deposit .*\n.*\/api\/public\/deposit\/[\w-]+\/pay/);
    await dlg.getByRole('button', { name: 'Close' }).click();

    await row.getByRole('button', { name: 'Turn off' }).click();
    await page.getByRole('dialog', { name: 'Turn off this deposit link?' }).getByRole('button', { name: 'Turn off' }).click();
    await expect(section.getByTestId('deposit-row')).toHaveCount(0);
    await section.getByRole('button', { name: 'Show 1 turned-off link' }).click();
    await expect(section.getByTestId('deposit-row')).toContainText('Turned off');
    const [d] = await api.json<{ payPath: string }[]>('get', `/api/jobs/${c.jobId}/deposits`);
    expect(await api.as(OWNER).status('get', d.payPath)).toBe(404);
  });
});
