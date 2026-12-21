import fs from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect, OWNER, REP, FIX, uid, withLock, authCookie } from './fixtures';
import { pdfText } from '../unit/pdf-utils';

async function newInvoice(page: Page, jobId: number) {
  await page.goto(`/jobs/${jobId}?tab=invoices`);
  await page.getByRole('button', { name: '+ New invoice' }).click();
  await expect(page.getByRole('heading', { name: /^Invoice #\d+$/ })).toBeVisible();
  return Number((await page.getByRole('heading', { name: /^Invoice #\d+$/ }).textContent())!.replace(/\D/g, ''));
}

const item = (page: Page, n: number) => page.getByTestId('invoice-item').nth(n);

test('[R60] Job page › Invoices: + New invoice, items from the list, costs, live total, deposit, final due/paid, notes, Save', async ({ page, signIn, api }) => {
  const c = await api.contact({ email: `inv${uid()}@example.com` });
  await signIn(OWNER);
  const number = await newInvoice(page, c.jobId);
  expect(number).toBeGreaterThanOrEqual(1001);

  // One empty line to start; choosing an item fills in its standard details.
  await expect(page.getByTestId('invoice-item')).toHaveCount(1);
  await item(page, 0).getByLabel('Item 1', { exact: true }).selectOption('roof_replacement');
  await expect(item(page, 0)).toContainText('Tear-off of existing roofing to the deck');
  await item(page, 0).getByLabel('Cost ($)').fill('14,500');
  await expect(page.getByTestId('invoice-total')).toHaveText('$14,500'); // one item: total = that item

  await page.getByRole('button', { name: '+ Add item' }).click();
  await item(page, 1).getByLabel('Item 2', { exact: true }).selectOption('gutters');
  await item(page, 1).getByLabel('Cost ($)').fill('1850.50');
  await page.getByRole('button', { name: '+ Add item' }).click();
  await item(page, 2).getByLabel('Item 3', { exact: true }).selectOption('other');
  await item(page, 2).getByLabel('Item name').fill('Skylight replacement');
  await item(page, 2).getByLabel('Details (shown under the item)').fill('Remove and replace one skylight.');
  await item(page, 2).getByLabel('Cost ($)').fill('700');
  await expect(page.getByTestId('invoice-total')).toHaveText('$17,050.50');

  // Edit details of a standard item.
  await item(page, 1).getByRole('button', { name: 'Edit details' }).click();
  await item(page, 1).getByLabel('Details (shown under the item)').fill('Seamless 6" gutters, 4 downspouts.');

  // Remove an item.
  await page.getByRole('button', { name: '+ Add item' }).click();
  await item(page, 3).getByLabel('Item 4', { exact: true }).selectOption('interior');
  await item(page, 3).getByLabel('Cost ($)').fill('999');
  await page.getByRole('button', { name: 'Remove item 4' }).click();
  await expect(page.getByTestId('invoice-item')).toHaveCount(3);

  await page.getByLabel('Deposit Made ($)').fill('5000');
  await expect(page.getByTestId('final-hint')).toContainText('$12,050.50');
  await page.getByLabel('Final amount', { exact: true }).selectOption('paid');
  await page.getByLabel('Final amount ($)').fill('12050.50');
  await expect(page.getByTestId('final-hint')).toHaveText('Typed in.');
  await page.getByLabel('Notes (optional, printed at the bottom)').fill('Thank you for choosing us!');
  await expect(page.getByTestId('invoice-save-state')).toHaveText('Unsaved changes');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Invoice saved')).toBeVisible();
  await expect(page.getByTestId('invoice-save-state')).toHaveText('Saved');

  const list = await api.json<any[]>('get', `/api/jobs/${c.jobId}/invoices`);
  expect(list[0]).toMatchObject({ number, totalCents: 1705050, depositCents: 500000, finalKind: 'paid', finalCents: 1205050, notes: 'Thank you for choosing us!' });
  expect(list[0].items.map((i: { title: string }) => i.title)).toEqual(['Full roof replacement, tear-off, disposal and site protection', 'Gutters / downspouts', 'Skylight replacement']);
  expect(list[0].items[1].description).toBe('Seamless 6" gutters, 4 downspouts.');

  // Back on the job, the invoice is listed.
  await page.getByTestId('back-button').click();
  const row = page.getByTestId('invoice-row');
  await expect(row).toContainText(`Invoice #${number}`);
  await expect(row).toContainText('$17,050.50');
  await expect(row).toContainText('Draft');
  await expect(row).toContainText('Paid');
  await row.click();
  await expect(page.getByLabel('Deposit Made ($)')).toHaveValue('5000');
});

test('[R61] Invoice › a missing cost is explained; Preview PDF and Download PDF', async ({ page, signIn, api }) => {
  // Checks the company address on the PDF, so it waits for any test that changes it.
  await withLock('company-settings', () => r61(page, signIn, api));
});

async function r61(page: Page, signIn: (id: number) => Promise<void>, api: import('./fixtures').Api) {
  const c = await api.contact({ firstName: 'Pia', lastName: `Pdf${uid()}` });
  await signIn(OWNER);
  const number = await newInvoice(page, c.jobId);
  await item(page, 0).getByLabel('Item 1', { exact: true }).selectOption('siding');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Enter a cost for "Siding replacement".');
  await item(page, 0).getByLabel('Cost ($)').fill('8200');

  // Preview shows the PDF inside the app (no new tab to get stuck on), and Close comes back to the invoice.
  await page.getByRole('button', { name: 'Preview PDF' }).click();
  const preview = page.getByRole('dialog', { name: `Invoice #${number}` });
  await expect(preview.getByTestId('pdf-pages')).toHaveAttribute('data-pages', '1');
  await preview.getByRole('button', { name: 'Close' }).last().click();
  await expect(preview).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `Invoice #${number}` })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download PDF' }).click()]);
  expect(download.suggestedFilename()).toBe(`Invoice ${number} - ${c.street}.pdf`);
  const text = await pdfText(fs.readFileSync((await download.path())!));
  for (const s of [`Invoice #${number}`, 'Siding replacement', '$8,200.00', 'Final Amount Due', '801 Hadley Rd, Raleigh, NC 27610', '(919) 691-5444', 'NCFarmerRoofing.com', `Pia ${c.lastName}`]) expect(text).toContain(s);
}

test('[R62] Invoice › Send invoice asks which email to use and opens Outlook or Gmail with it filled in', async ({ page, signIn, api, context }) => {
  const email = `homeowner${uid()}@example.com`;
  const c = await api.contact({ firstName: 'Sam', email });
  // Tests stay off the real Outlook/Gmail sites.
  await context.route(/https:\/\/(outlook\.office\.com|outlook\.live\.com|mail\.google\.com)\/.*/, (r) => r.fulfill({ contentType: 'text/html', body: '<title>mail</title>' }));
  await signIn(REP);
  const number = await newInvoice(page, c.jobId);
  await item(page, 0).getByLabel('Item 1', { exact: true }).selectOption('roof_repair');
  await item(page, 0).getByLabel('Cost ($)').fill('650');
  await page.getByRole('button', { name: 'Send invoice' }).click();

  const dlg = page.getByRole('dialog', { name: `Send invoice #${number}` });
  await expect(dlg.getByLabel('To')).toHaveValue(email);
  await dlg.getByLabel('Message').selectOption({ label: 'Standard invoice message' }); // the template message is covered in email.spec
  const group = dlg.getByRole('radiogroup', { name: 'Send with' });
  for (const name of ['Outlook (Microsoft 365 / work email)', 'Outlook.com / Hotmail', 'Gmail', 'Mail app on this device']) await expect(group.getByText(name, { exact: true })).toBeVisible();
  await expect(group.getByText('Outlook app on this phone')).toHaveCount(0); // desktop browser in this test

  // Outlook (work email): a new tab with a new email to the homeowner.
  const [tab] = await Promise.all([page.waitForEvent('popup'), dlg.getByRole('button', { name: 'Open in Outlook' }).click()]);
  await expect.poll(() => tab.url()).toContain('https://outlook.office.com/mail/deeplink/compose?');
  const url = new URL(tab.url());
  expect(url.searchParams.get('to')).toBe(email);
  expect(url.searchParams.get('subject')).toBe(`Invoice #${number} from NC Farmer Roofing - ${c.street}`);
  const body = url.searchParams.get('body')!;
  expect(body).toContain('Hi Sam,');
  expect(body).toContain('Final amount due: $650.00');
  const link = body.match(/http:\/\/localhost:\d+\/api\/public\/invoice\/[\w-]+\.pdf/)![0];
  await tab.close();
  await expect(page.getByText('Opened in Outlook.')).toBeVisible();
  await expect(page.getByText(/^Sent .* via Outlook to /)).toBeVisible();

  // The link in the email opens the PDF without signing in.
  const res = await (await import('@playwright/test')).request.newContext().then((r) => r.get(link));
  expect(res.headers()['content-type']).toBe('application/pdf');

  // A copy is in the job's Files as an Invoice; the invoice is marked sent.
  const inv = (await api.json<any[]>('get', `/api/jobs/${c.jobId}/invoices`))[0];
  expect(inv).toMatchObject({ sentVia: 'outlook365', sentTo: email });
  expect((await api.json<any[]>('get', `/api/jobs/${c.jobId}/documents`)).map((d) => d.type)).toContain('invoice');

  // The choice is remembered; Gmail works the same way.
  await page.getByRole('button', { name: 'Send invoice' }).click();
  await expect(dlg.getByLabel('Outlook (Microsoft 365 / work email)')).toBeChecked();
  await dlg.getByLabel('Message').selectOption({ label: 'Standard invoice message' });
  await dlg.getByLabel('Gmail').check();
  const [gmail] = await Promise.all([page.waitForEvent('popup'), dlg.getByRole('button', { name: 'Open in Gmail' }).click()]);
  await expect.poll(() => gmail.url()).toContain('https://mail.google.com/mail/?view=cm');
  expect(new URL(gmail.url()).searchParams.get('to')).toBe(email);
  expect(new URL(gmail.url()).searchParams.get('su')).toContain(`Invoice #${number}`);
});

test('[R62] Invoice › no email on the contact: type one in; on a phone, Share PDF attaches it', async ({ page, signIn, api }) => {
  await page.addInitScript(() => {
    (window as unknown as { __shared: unknown[] }).__shared = [];
    (navigator as unknown as Record<string, unknown>).canShare = (d: { files?: File[] }) => !!d?.files;
    (navigator as unknown as Record<string, unknown>).share = async (d: { files: File[] }) => {
      (window as unknown as { __shared: unknown[] }).__shared.push(d.files.map((f) => ({ name: f.name, type: f.type, size: f.size })));
    };
  });
  const c = await api.contact({ firstName: 'Nomail' });
  await signIn(OWNER);
  const number = await newInvoice(page, c.jobId);
  await item(page, 0).getByLabel('Item 1', { exact: true }).selectOption('soffit_fascia');
  await item(page, 0).getByLabel('Cost ($)').fill('1200');
  await page.getByRole('button', { name: 'Send invoice' }).click();
  const dlg = page.getByRole('dialog', { name: `Send invoice #${number}` });
  await expect(dlg.getByLabel('To')).toHaveValue('');
  await expect(dlg).toContainText('This homeowner has no email on file. Type it here.');
  await expect(dlg.getByRole('button', { name: 'Open in Outlook' })).toBeDisabled();

  await dlg.getByLabel(/Share PDF/).check();
  await expect(dlg).toContainText('Opens the share sheet with the PDF attached');
  await dlg.getByRole('button', { name: 'Share PDF' }).click();
  await expect(page.getByText('Invoice shared')).toBeVisible();
  const shared = await page.evaluate(() => (window as unknown as { __shared: { name: string; type: string; size: number }[][] }).__shared);
  expect(shared[0][0]).toMatchObject({ name: `Invoice ${number}.pdf`, type: 'application/pdf' });
  expect(shared[0][0].size).toBeGreaterThan(1000);
  expect((await api.json<any[]>('get', `/api/jobs/${c.jobId}/invoices`))[0].sentVia).toBe('share');
});

test('[R63] Invoice › Delete (with confirm); crew and other reps have no Invoices tab', async ({ page, signIn, api }) => {
  const c = await api.contact({ assignedRepId: REP });
  const inv = await api.json('post', `/api/jobs/${c.jobId}/invoices`);
  await signIn(OWNER);
  await page.goto(`/jobs/${c.jobId}/invoices/${inv.id}`);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: `Delete invoice #${inv.number}?` });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await dlg.getByRole('button', { name: 'Delete invoice' }).click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${c.jobId}\\?tab=invoices$`));
  await expect(page.getByText('No invoices yet.')).toBeVisible();

  // Another rep sees the job without an Invoices tab; crew only see their builds, which have none.
  const rep2 = await api.user(`Rep ${uid()}`, 'rep');
  await signIn(rep2.id);
  await page.goto(`/jobs/${c.jobId}?tab=invoices`);
  await expect(page.getByRole('tab', { name: 'Notes' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Invoices' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Photos' })).toHaveAttribute('aria-selected', 'true');
  await api.json('post', `/api/jobs/${c.jobId}/stage`, { stage: 'job_scheduled' });
  const crew = await api.user(`Crew ${uid()}`, 'crew');
  await signIn(crew.id);
  await page.goto(`/jobs/${c.jobId}?tab=invoices`);
  await expect(page.getByRole('tab', { name: 'Notes' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Invoices' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Photos' })).toHaveAttribute('aria-selected', 'true');
});

test('[A26] Branding › the logo replaces the company name in the header, sidebar and sign-in screen; Settings has phone and website', async ({ page, signIn, api, browser, baseURL }) => {
  await withLock('company-settings', async () => {
    await signIn(OWNER);
    await page.goto('/settings');
    const company = page.getByRole('region', { name: 'Company' });
    await expect(company.getByLabel('Company address')).toHaveValue('801 Hadley Rd, Raleigh, NC 27610');
    await expect(company.getByLabel('Company phone')).toHaveValue('919-691-5444');
    await expect(company.getByLabel('Company website')).toHaveValue('NCFarmerRoofing.com');
    await company.getByLabel('Logo').setInputFiles(`${FIX}/logo.png`);
    await company.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Company details saved')).toBeVisible();
    await page.goto('/');
    const logo = page.getByTestId(test.info().project.name === 'phone' ? 'header-logo' : 'sidebar-logo');
    await expect(logo).toHaveAttribute('alt', 'NC Farmer Roofing');
    await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator('header').getByText('NC Farmer Roofing', { exact: true })).toHaveCount(0);
    // Signed out: the sign-in screen shows the logo too.
    const guest = await browser.newContext({ baseURL, serviceWorkers: 'block' });
    const g = await guest.newPage();
    await g.goto('/');
    await expect.poll(() => g.getByTestId('login-logo').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await guest.close();
    // The Home Screen icon is made from it.
    const manifest = await (await api.ctx.get('/api/public/manifest.webmanifest', { headers: { cookie: authCookie(OWNER) } })).json();
    expect(manifest.icons[0].src).toBe('/api/public/icon/192.png');
  });
});

test.describe('on an iPhone', () => {
  // The installed app on iPhone has no Back button, so a download must not open the bare PDF.
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });

  test('[A40] Invoice › Download PDF opens the share sheet (Save to Files) and stays on the invoice', async ({ page, signIn, api }) => {
    await page.addInitScript(() => {
      const shared: string[] = [];
      (window as unknown as { __shared: string[] }).__shared = shared;
      Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
      Object.defineProperty(navigator, 'share', { value: async (d: { files: File[] }) => void shared.push(...d.files.map((f) => `${f.name}|${f.type}|${f.size}`)), configurable: true });
    });
    const c = await api.contact({ firstName: 'Ivy', lastName: `Phone${uid()}` });
    await signIn(OWNER);
    const number = await newInvoice(page, c.jobId);
    await item(page, 0).getByLabel('Item 1', { exact: true }).selectOption('siding');
    await item(page, 0).getByLabel('Cost ($)').fill('4100');
    const url = page.url();
    // Unsaved changes are saved first, then the PDF goes to the share sheet.
    await page.getByTestId('invoice-download').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __shared: string[] }).__shared)).toHaveLength(1);
    const [name, type, size] = (await page.evaluate(() => (window as unknown as { __shared: string[] }).__shared))[0].split('|');
    expect(name).toBe(`Invoice ${number} - ${c.street}.pdf`);
    expect(type).toBe('application/pdf');
    expect(Number(size)).toBeGreaterThan(1000);
    expect(page.url()).toBe(url);
    await expect(page.getByRole('heading', { name: `Invoice #${number}` })).toBeVisible();
    await expect(page.getByTestId('invoice-save-state')).toHaveText('Saved');
  });
});
