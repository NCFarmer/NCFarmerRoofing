import { test, expect, REP } from './fixtures';
import { pdfText } from '../unit/pdf-utils';

test('[A38] Estimates › New estimate from a template, change the price, Copy signing link; the homeowner signs on the link; the signed copy is in Files', async ({ page, signIn, api, browser }) => {
  const c = await api.contact({ assignedRepId: REP, firstName: 'Erin', lastName: 'Estimate', email: 'erin@example.com' });
  await signIn(REP);
  await page.goto(`/jobs/${c.jobId}?tab=estimates`);
  await page.getByLabel('New estimate from').selectOption({ label: 'CertainTeed Landmark Pro (Max Def)' });
  await page.getByRole('button', { name: '+ New estimate' }).click();
  await expect(page.getByRole('heading', { name: /^Estimate #\d+$/ })).toBeVisible();
  const items = page.getByTestId('estimate-item');
  await expect(items).toHaveCount(1);
  await expect(items.first().getByLabel('Item 1', { exact: true })).toHaveValue('CertainTeed Landmark® Pro Lifetime Architectural Shingle Roof');
  await expect(items.first().getByLabel('Scope and details')).toHaveValue(/Perma-Boot/);
  await items.first().getByLabel('Price ($)').fill('18,950');
  await page.getByRole('button', { name: '+ Add item' }).click();
  await items.nth(1).getByLabel('Item 2', { exact: true }).fill('Seamless gutters');
  await items.nth(1).getByLabel('Price ($)').fill('1,200');
  await expect(page.getByTestId('estimate-total')).toHaveText('$20,150');
  await page.getByLabel('Color', { exact: true }).selectOption('Max Def Pewter');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('estimate-save-state')).toHaveText('Saved');

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
  await page.getByRole('button', { name: 'Copy signing link' }).click();
  await expect(page.getByText('Signing link copied. Paste it into a text to the homeowner.')).toBeVisible();
  await expect(page.getByText('Sent, waiting for signature')).toBeVisible();
  const id = Number(page.url().split('/').pop());
  const est = await api.json<{ signPath: string; number: number }>('get', `/api/estimates/${id}`);

  // The homeowner: no account, just the link.
  const home = await browser.newContext({ viewport: page.viewportSize() ?? undefined, hasTouch: true });
  const hp = await home.newPage();
  await hp.goto(est.signPath);
  await expect(hp.getByRole('heading', { name: 'Landmark Pro Shingle Roof estimate' })).toBeVisible();
  await expect(hp.getByText('$20,150.00').first()).toBeVisible();
  await expect(hp.getByLabel('Color')).toHaveValue('Max Def Pewter');
  await hp.getByRole('button', { name: 'Sign estimate' }).click();
  await expect(hp.getByRole('alert')).toHaveText('Draw your signature in the box.');
  const pad = hp.getByLabel('Signature box');
  await pad.scrollIntoViewIfNeeded();
  const b = (await pad.boundingBox())!;
  await hp.mouse.move(b.x + 30, b.y + 110);
  await hp.mouse.down();
  for (let i = 1; i <= 12; i++) await hp.mouse.move(b.x + 30 + i * 22, b.y + 110 - Math.sin(i / 2) * 50);
  await hp.mouse.up();
  await hp.getByLabel(/I agree to sign this estimate electronically/).check();
  await hp.getByRole('button', { name: 'Sign estimate' }).click();
  await expect(hp.getByRole('heading', { name: 'Signed. Thank you!' })).toBeVisible();
  await home.close();

  // Back in the CRM.
  await page.reload();
  await expect(page.getByTestId('estimate-status')).toContainText('Signed by Erin Estimate');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  const docs = await api.json<{ type: string; fileName: string; id: number }[]>('get', `/api/jobs/${c.jobId}/documents`);
  const signed = docs.find((d) => d.type === 'signed_agreement')!;
  expect(signed.fileName).toBe(`Signed Estimate ${est.number} - ${c.street}.pdf`);
  const res = await page.request.get(`/api/estimates/${id}/pdf`);
  const text = (await pdfText(Buffer.from(await res.body()))).replace(/\s+/g, ' ');
  expect(text).toContain('Signature Certificate');
  expect(text).toContain('Erin Estimate');
  expect(text).toContain('Color: Max Def Pewter');
  await page.goto(`/jobs/${c.jobId}?tab=estimates`);
  await expect(page.getByTestId('estimate-row').first()).toContainText('Signed');
});

test('[A42] Work order › Filled in from the job; Sign here now opens it for the homeowner to sign on this device; the signed copy is in Files', async ({ page, signIn, api }) => {
  const c = await api.contact({ assignedRepId: REP, firstName: 'Wanda', lastName: 'Order', email: 'wanda@example.com' });
  await api.json('put', `/api/jobs/${c.jobId}`, { insuranceCompany: 'Allstate' });
  await signIn(REP);
  await page.goto(`/jobs/${c.jobId}?tab=estimates`);
  const card = page.getByTestId('work-order');
  await card.getByRole('button', { name: '+ Work order' }).click();
  await expect(card.getByLabel('Owner Name')).toHaveValue('Wanda Order');
  await expect(card.getByLabel('Insurance Company')).toHaveValue('Allstate');
  await expect(card.getByLabel('Email')).toHaveValue('wanda@example.com');
  await expect(card.getByLabel('Claim #')).toHaveValue(''); // not on the job yet: left blank
  await card.getByLabel('Claim #').fill('AS-4242');

  const [hp] = await Promise.all([page.context().waitForEvent('page'), card.getByTestId('work-order-sign-here').click()]);
  await hp.waitForLoadState();
  await expect(hp.getByRole('heading', { name: 'Work Order Agreement' })).toBeVisible();
  await expect(hp.getByText('AS-4242')).toBeVisible();
  await hp.getByLabel(/Policy #/).fill('POL-1');
  const pad = hp.getByLabel('Signature box');
  await pad.scrollIntoViewIfNeeded();
  const b = (await pad.boundingBox())!;
  await hp.mouse.move(b.x + 30, b.y + 110);
  await hp.mouse.down();
  for (let i = 1; i <= 12; i++) await hp.mouse.move(b.x + 30 + i * 22, b.y + 110 - Math.sin(i / 2) * 50);
  await hp.mouse.up();
  await hp.getByLabel(/I agree to sign this Work Order Agreement electronically/).check();
  await hp.getByRole('button', { name: 'Sign work order' }).click();
  await expect(hp.getByRole('heading', { name: 'Signed. Thank you!' })).toBeVisible();
  await hp.close();

  await page.reload();
  await expect(card.getByText(/^Signed /)).toBeVisible();
  await expect(card.getByText('by Wanda Order')).toBeVisible();
  await expect(card.getByRole('button', { name: '+ Work order' })).toBeVisible();
  const docs = await api.json<{ type: string; fileName: string }[]>('get', `/api/jobs/${c.jobId}/documents`);
  expect(docs.find((d) => d.type === 'signed_agreement')?.fileName).toBe(`Signed Work Order - ${c.street}.pdf`);
  const job = await api.json<{ claimNumber: string }>('get', `/api/jobs/${c.jobId}`);
  expect(job.claimNumber).toBe('AS-4242');
});
