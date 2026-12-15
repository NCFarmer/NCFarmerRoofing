import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactBody, makeApp, OWNER, REP } from './helpers';
import { pdfImageCount, pdfText } from './pdf-utils';
import { formatPhone } from '../../server/lib/invoicePdf';

let t: Awaited<ReturnType<typeof makeApp>>;
let crew: number;
let rep2: number;
let job: { id: number; jobId: number };
beforeAll(async () => {
  t = await makeApp();
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
  rep2 = (await t.as(OWNER).post('/api/users', { name: 'Rita Rep', role: 'rep' })).json.id;
  job = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Ivy', lastName: 'Invoice', email: 'ivy@example.com', street: '12 Ledger Ln', assignedRepId: REP }))).json;
  await t.as(OWNER).put(`/api/jobs/${job.jobId}`, { claimNumber: 'CLM-42', insuranceCompany: 'State Farm' });
});
afterAll(() => t.close());

const pdfOf = async (url: string, userId: number | null = OWNER) => {
  const res = userId ? await t.as(userId).raw(userId, 'GET', url) : await t.as(null).get(url);
  return { status: res.status, buf: res.raw.rawPayload, headers: res.raw.headers };
};

describe('company details and branding', () => {
  it('start with the company address, phone and website', async () => {
    expect((await t.as(REP).get('/api/settings')).json).toMatchObject({
      companyName: 'NC Farmer Roofing',
      companyAddress: '801 Hadley Rd, Raleigh, NC 27610',
      companyPhone: '919-691-5444',
      companyWebsite: 'NCFarmerRoofing.com',
      logoUrl: null,
    });
    expect(formatPhone('9196915444')).toBe('(919) 691-5444');
  });

  it('the logo is trimmed, public, and becomes the Home Screen icon', async () => {
    expect((await t.as(null).get('/api/public/icon/192.png')).raw.headers.location).toBe('/icon-192.png'); // no logo yet
    const fd = new FormData();
    fd.append('file', new File([fs.readFileSync('tests/fixtures/logo.png')], 'logo.png', { type: 'image/png' }));
    expect((await t.as(REP).post('/api/settings/logo', fd)).status).toBe(403);
    const up = await t.as(OWNER).post('/api/settings/logo', fd);
    expect(up.json.logoUrl).toMatch(/^\/api\/public\/logo\?v=/);
    expect((await t.as(null).get('/api/bootstrap')).json.logoUrl).toBe(up.json.logoUrl);
    const logo = await t.as(null).get('/api/public/logo');
    expect(logo.raw.headers['content-type']).toBe('image/png');
    const icon = await t.as(null).get('/api/public/icon/512.png');
    expect(icon.raw.headers['content-type']).toBe('image/png');
    const sharp = (await import('sharp')).default;
    expect(await sharp(icon.raw.rawPayload).metadata()).toMatchObject({ width: 512, height: 512 });
    const manifest = (await t.as(null).get('/api/public/manifest.webmanifest')).json;
    expect(manifest).toMatchObject({ name: 'NC Farmer Roofing', display: 'standalone' });
    expect(manifest.icons.map((i: { src: string }) => i.src)).toContain('/api/public/icon/192.png');
  });

  it('owners can change phone and website', async () => {
    await t.as(OWNER).put('/api/settings', { companyName: 'NC Farmer Roofing', companyAddress: '801 Hadley Rd, Raleigh, NC 27610', companyPhone: '9196915444', companyWebsite: 'NCFarmerRoofing.com' });
    expect((await t.as(OWNER).get('/api/settings')).json.companyPhone).toBe('9196915444');
  });
});

describe('invoices', () => {
  let invId: number;

  it('are numbered from 1001 and only owners, office and the assigned rep can use them', async () => {
    const first = await t.as(REP).post(`/api/jobs/${job.jobId}/invoices`);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ number: 1001, items: [], totalCents: 0, finalKind: 'due', sentAt: null });
    invId = first.json.id;
    expect((await t.as(OWNER).post(`/api/jobs/${job.jobId}/invoices`)).json.number).toBe(1002);
    for (const who of [crew, rep2]) {
      expect((await t.as(who).get(`/api/jobs/${job.jobId}/invoices`)).status).toBe(403);
      expect((await t.as(who).get(`/api/invoices/${invId}`)).status).toBe(403);
      expect((await t.as(who).post(`/api/jobs/${job.jobId}/invoices`)).status).toBe(403);
    }
    // Crew can't open this job at all (it isn't one of their builds).
    expect((await t.as(crew).get(`/api/jobs/${job.jobId}`)).status).toBe(403);
    expect((await t.as(REP).get(`/api/jobs/${job.jobId}`)).json.permissions.invoices).toBe(true);
  });

  it('total adds every item; final amount is total minus deposit unless typed in', async () => {
    const one = await t.as(REP).put(`/api/invoices/${invId}`, { issuedOn: '2026-12-03', items: [{ key: 'roof_repair', amount: '850' }] });
    expect(one.json).toMatchObject({ totalCents: 85000, finalCents: 85000, finalIsAuto: true });
    expect(one.json.items[0]).toMatchObject({ key: 'roof_repair', title: 'Roof repair', description: '' });

    const res = await t.as(REP).put(`/api/invoices/${invId}`, {
      issuedOn: '2026-12-03',
      items: [
        { key: 'roof_replacement', amount: '$14,500', description: 'Tear-off and new GAF shingles.' },
        { key: 'gutters', amount: '1850.50' },
        { key: 'other', title: 'Skylight replacement', amount: '700' },
      ],
      deposit: '5,000',
      finalKind: 'due',
      notes: 'Payment due within 30 days.',
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ totalCents: 1705050, depositCents: 500000, finalCents: 1205050, finalIsAuto: true });
    expect(res.json.items.map((i: { title: string }) => i.title)).toEqual(['Full roof replacement, tear-off, disposal and site protection', 'Gutters / downspouts', 'Skylight replacement']);

    const paid = await t.as(REP).put(`/api/invoices/${invId}`, { ...res.json, items: res.json.items.map((i: { key: string; title: string; description: string; amountCents: number }) => ({ ...i, amount: String(i.amountCents / 100) })), deposit: '5000', finalKind: 'paid', finalAmount: '12050.50' });
    expect(paid.json).toMatchObject({ finalKind: 'paid', finalCents: 1205050, finalIsAuto: false });
  });

  it('explains what is missing', async () => {
    const bad = async (items: unknown[]) => (await t.as(REP).put(`/api/invoices/${invId}`, { issuedOn: '2026-12-03', items })).json.message;
    expect(await bad([{ key: 'nope', amount: '1' }])).toMatch(/choose what it is/);
    expect(await bad([{ key: 'siding' }])).toMatch(/Enter a cost for item 1 \(Siding replacement\)/);
    expect(await bad([{ key: 'siding', amount: 'lots' }])).toMatch(/dollars/);
    expect((await t.as(REP).put(`/api/invoices/${invId}`, { issuedOn: 'Tuesday', items: [] })).status).toBe(400);
  });

  it('the PDF has the logo, company details, bill-to, items, totals and notes', async () => {
    await t.as(REP).put(`/api/invoices/${invId}`, {
      issuedOn: '2026-12-03',
      items: [
        { key: 'roof_replacement', amount: '14500', description: 'Tear-off and new GAF shingles.' },
        { key: 'gutters', amount: '1850.50', description: 'Seamless 6" gutters.' },
      ],
      deposit: '5000',
      finalKind: 'due',
      notes: 'Payment due within 30 days. Thank you!',
    });
    const { status, buf, headers } = await pdfOf(`/api/invoices/${invId}/pdf?download=1`, REP);
    expect(status).toBe(200);
    expect(headers['content-type']).toBe('application/pdf');
    expect(String(headers['content-disposition'])).toMatch(/attachment; filename="Invoice 1001 - 12 Ledger Ln.pdf"/);
    const text = await pdfText(buf);
    for (const s of [
      'INVOICE',
      'Invoice #1001',
      'Date: December 3, 2026',
      '801 Hadley Rd, Raleigh, NC 27610',
      '(919) 691-5444',
      'NCFarmerRoofing.com',
      'Ivy Invoice',
      '12 Ledger Ln, Raleigh, NC 27601',
      'ivy@example.com',
      'Claim #: CLM-42',
      'Insurance: State Farm',
      'Full roof replacement, tear-off, disposal and site protection',
      'Tear-off and new GAF shingles.',
      '$14,500.00',
      '$1,850.50',
      'Total',
      '$16,350.50',
      'Deposit Made',
      '-$5,000.00',
      'Final Amount Due',
      '$11,350.50',
      'NOTES',
      'Payment due within 30 days. Thank you!',
    ]) {
      expect(text).toContain(s);
    }
    expect(await pdfImageCount(buf)).toBe(1); // the logo
  });

  it('Send records it, keeps the PDF in Files, and gives the email text with a link that works without signing in', async () => {
    expect((await t.as(REP).post(`/api/invoices/${invId}/send`, { via: 'carrier pigeon', to: 'ivy@example.com' })).status).toBe(400);
    expect((await t.as(REP).post(`/api/invoices/${invId}/send`, { via: 'gmail', to: 'not an email' })).status).toBe(400);
    const res = await t.as(REP).post(`/api/invoices/${invId}/send`, { via: 'outlook365', to: 'ivy@example.com' });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ sentVia: 'outlook365', sentTo: 'ivy@example.com', sentAt: expect.any(String) });
    expect(res.json.email.subject).toBe('Invoice #1001 from NC Farmer Roofing - 12 Ledger Ln');
    expect(res.json.email.body).toContain('Hi Ivy,');
    expect(res.json.email.body).toContain('Final amount due: $11,350.50');
    expect(res.json.email.body).toContain('{{LINK}}');
    expect(res.json.email.body).toContain('(919) 691-5444 · NCFarmerRoofing.com');
    const docs = (await t.as(REP).get(`/api/jobs/${job.jobId}/documents`)).json;
    expect(docs.find((d: { id: number }) => d.id === res.json.documentId)).toMatchObject({ type: 'invoice', fileName: 'Invoice 1001 - 12 Ledger Ln.pdf' });

    const pub = await pdfOf(res.json.publicPath, null);
    expect(pub.status).toBe(200);
    expect(pub.headers['content-type']).toBe('application/pdf');
    expect(await pdfText(pub.buf)).toContain('Invoice #1001');
    // An empty invoice can't be sent.
    const empty = (await t.as(REP).post(`/api/jobs/${job.jobId}/invoices`)).json;
    expect((await t.as(REP).post(`/api/invoices/${empty.id}/send`, { via: 'gmail', to: 'ivy@example.com' })).json.message).toMatch(/at least one item/);
  });

  it('deleting an invoice stops its emailed link', async () => {
    const inv = (await t.as(REP).get(`/api/invoices/${invId}`)).json;
    expect((await t.as(rep2).del(`/api/invoices/${invId}`)).status).toBe(403);
    expect((await t.as(REP).del(`/api/invoices/${invId}`)).status).toBe(200);
    expect((await t.as(null).get(inv.publicPath)).status).toBe(404);
    expect((await t.as(REP).get(`/api/invoices/${invId}`)).status).toBe(404);
  });
});
