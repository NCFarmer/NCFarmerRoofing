import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactBody, makeApp, OWNER, REP } from './helpers';
import { stripeFactory, testSignature, type StripeLike } from '../../server/lib/stripe';
import { pushTransport } from '../../server/lib/push';

/*
 * Online invoice payments, with a stand-in for Stripe: it records what the CRM asks for and
 * answers like Stripe would. Webhooks are signed with the real Stripe signing code.
 */

const WHSEC = 'whsec_test_secret_123';
const calls: { what: string; args: any }[] = [];
const sessions = new Map<string, any>();
let sessionCount = 0;
let rejectKey = false;
const fake: StripeLike = {
  accounts: {
    retrieve: async () => {
      if (rejectKey) throw new Error('Invalid API Key provided');
      return { id: 'acct_1', settings: { dashboard: { display_name: 'NC Farmer Roofing' } } };
    },
  },
  webhookEndpoints: {
    create: async (p) => (calls.push({ what: 'webhook.create', args: p }), { id: 'we_1', secret: WHSEC }),
    del: async (id) => (calls.push({ what: 'webhook.del', args: id }), {}),
  },
  checkout: {
    sessions: {
      create: async (p) => {
        calls.push({ what: 'session.create', args: p });
        const id = `cs_test_${++sessionCount}`;
        sessions.set(id, { id, metadata: p.metadata, client_reference_id: p.client_reference_id, amount_total: p.line_items![0].price_data!.unit_amount, payment_status: 'unpaid', payment_intent: null });
        return { id, url: `https://checkout.stripe.com/c/pay/${id}` };
      },
      retrieve: async (id) => sessions.get(id),
    },
  },
};

let t: Awaited<ReturnType<typeof makeApp>>;
let job: { id: number; jobId: number };
const realMake = stripeFactory.make;
const realSend = pushTransport.send;

beforeAll(async () => {
  stripeFactory.make = () => fake;
  pushTransport.send = (async () => {
    return { statusCode: 201, body: '', headers: {} };
  }) as typeof pushTransport.send;
  t = await makeApp();
  job = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Pam', lastName: 'Payer', email: 'pam@example.com', street: '5 Checkout Ct', assignedRepId: REP }))).json;
});
afterAll(async () => {
  stripeFactory.make = realMake;
  pushTransport.send = realSend;
  await t.close();
});

async function newInvoice(amount: string, deposit = '') {
  const inv = (await t.as(OWNER).post(`/api/jobs/${job.jobId}/invoices`)).json;
  return (await t.as(OWNER).put(`/api/invoices/${inv.id}`, { issuedOn: '2026-12-14', items: [{ key: 'roof_replacement', amount }], deposit })).json;
}

/** Stripe telling the CRM about a checkout. */
async function webhook(type: string, sessionId: string, secret = WHSEC) {
  const payload = JSON.stringify({ id: `evt_${Math.random()}`, object: 'event', type, data: { object: sessions.get(sessionId) } });
  const res = await t.app.inject({ method: 'POST', url: '/api/public/stripe/webhook', payload, headers: { 'content-type': 'application/json', 'stripe-signature': testSignature(payload, secret) } });
  return res.statusCode;
}

const payPathOf = (inv: { token?: string; payPath: string | null }) => inv.payPath!;

describe('connecting Stripe (Settings → Payments)', () => {
  it('starts disconnected; invoices have no pay link', async () => {
    expect((await t.as(OWNER).get('/api/settings/payments')).json).toMatchObject({ connected: false });
    const inv = await newInvoice('1000');
    expect(inv.payPath).toBeNull();
  });

  it('only owners can see or change it', async () => {
    expect((await t.as(REP).get('/api/settings/payments')).status).toBe(403);
    expect((await t.as(REP).put('/api/settings/payments', { secretKey: 'sk_test_abcdefghijklmnop' })).status).toBe(403);
  });

  it('rejects the publishable key, junk, and keys Stripe refuses', async () => {
    expect((await t.as(OWNER).put('/api/settings/payments', { secretKey: 'pk_test_abcdefghijklmnop' })).json.message).toContain('publishable key');
    expect((await t.as(OWNER).put('/api/settings/payments', { secretKey: 'hello' })).status).toBe(400);
    rejectKey = true;
    expect((await t.as(OWNER).put('/api/settings/payments', { secretKey: 'sk_test_abcdefghijklmnop' })).json.message).toContain('Stripe did not accept that key');
    rejectKey = false;
  });

  it('connects with a secret key, sets up the webhook, and never sends the key back', async () => {
    const res = await t.as(OWNER).put('/api/settings/payments', { secretKey: 'sk_test_abcdefghijklmnop' });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ connected: true, live: false, accountName: 'NC Farmer Roofing', keyEnd: 'mnop', webhook: true });
    expect(JSON.stringify(res.json)).not.toContain('sk_test_');
    const hook = calls.find((c) => c.what === 'webhook.create')!.args;
    expect(hook.url).toMatch(/\/api\/public\/stripe\/webhook$/);
    expect(hook.enabled_events).toEqual(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed']);
  });
});

describe('paying an invoice', () => {
  it('a card payment: pay link opens Stripe for the amount due, then the invoice is marked paid', async () => {
    const inv = await newInvoice('15000', '5000');
    expect(inv.amountDueCents).toBe(1_000_000);
    const res = await t.as(null).get(payPathOf(inv)); // the homeowner, not signed in
    expect(res.status).toBe(303);
    expect(res.raw.headers.location).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const create = calls.filter((c) => c.what === 'session.create').pop()!.args;
    expect(create).toMatchObject({ mode: 'payment', customer_email: 'pam@example.com', metadata: { invoiceId: String(inv.id) } });
    expect(create.line_items[0].price_data).toMatchObject({ currency: 'usd', unit_amount: 1_000_000 });
    expect(create.line_items[0].price_data.product_data.name).toBe(`Invoice #${inv.number} - 5 Checkout Ct`);

    const sid = `cs_test_${sessionCount}`;
    Object.assign(sessions.get(sid), { payment_status: 'paid', payment_intent: { payment_method: { type: 'card' } } });
    expect(await webhook('checkout.session.completed', sid)).toBe(200);
    const after = (await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json;
    expect(after.finalKind).toBe('paid');
    expect(after.payPath).toBeNull();
    expect(after.payments).toEqual([expect.objectContaining({ amountCents: 1_000_000, status: 'paid', methodLabel: 'card' })]);
    const notes = (await t.as(OWNER).get(`/api/jobs/${job.jobId}/notes`)).json;
    expect(JSON.stringify(notes)).toContain(`Paid online: $10,000.00 by card for Invoice #${inv.number}`);

    // Stripe may send the same event twice: still one payment, one note.
    expect(await webhook('checkout.session.completed', sid)).toBe(200);
    expect((await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json.payments).toHaveLength(1);
    const again = (await t.as(OWNER).get(`/api/jobs/${job.jobId}/notes`)).json;
    expect(JSON.stringify(again).split('Paid online').length - 1).toBe(1);

    // The link now just says it's paid.
    const paidPage = await t.as(null).get(`/api/public/invoice/${after.publicPath.split('/').pop().replace('.pdf', '')}/pay`);
    expect(paidPage.status).toBe(200);
    expect(paidPage.raw.body).toContain('is paid');
  });

  it('a bank transfer: processing first (no second payment possible), then paid when it clears', async () => {
    const inv = await newInvoice('8200');
    await t.as(null).get(payPathOf(inv));
    const sid = `cs_test_${sessionCount}`;
    Object.assign(sessions.get(sid), { payment_status: 'unpaid', payment_intent: { payment_method: { type: 'us_bank_account' } } });
    await webhook('checkout.session.completed', sid);
    let now = (await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json;
    expect(now.finalKind).toBe('due');
    expect(now.payments[0]).toMatchObject({ status: 'pending', methodLabel: 'bank transfer' });
    const again = await t.as(null).get(payPathOf(inv));
    expect(again.status).toBe(200);
    expect(again.raw.body).toContain('processing');

    // The thank-you page after Stripe says the same.
    const thanks = await t.as(null).get(`${payPathOf(inv).replace('/pay', '/paid')}?session_id=${sid}`);
    expect(thanks.raw.body).toContain('processing');

    sessions.get(sid).payment_status = 'paid';
    await webhook('checkout.session.async_payment_succeeded', sid);
    now = (await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json;
    expect(now.finalKind).toBe('paid');
    expect(now.payments[0]).toMatchObject({ status: 'paid', methodLabel: 'bank transfer' });
    // A late "completed" event can't undo it.
    sessions.get(sid).payment_status = 'unpaid';
    await webhook('checkout.session.completed', sid);
    expect((await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json.payments[0].status).toBe('paid');
  });

  it('a bank transfer that fails: marked failed, a note says so, and the homeowner can pay again', async () => {
    const inv = await newInvoice('3000');
    await t.as(null).get(payPathOf(inv));
    const sid = `cs_test_${sessionCount}`;
    Object.assign(sessions.get(sid), { payment_status: 'unpaid', payment_intent: { payment_method: { type: 'us_bank_account' } } });
    await webhook('checkout.session.completed', sid);
    await webhook('checkout.session.async_payment_failed', sid);
    const now = (await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json;
    expect(now.finalKind).toBe('due');
    expect(now.payments[0].status).toBe('failed');
    expect(JSON.stringify((await t.as(OWNER).get(`/api/jobs/${job.jobId}/notes`)).json)).toContain('Online payment FAILED');
    expect((await t.as(null).get(payPathOf(inv))).status).toBe(303);
  });

  it('the thank-you page records a card payment even before the webhook arrives', async () => {
    const inv = await newInvoice('500');
    await t.as(null).get(payPathOf(inv));
    const sid = `cs_test_${sessionCount}`;
    Object.assign(sessions.get(sid), { payment_status: 'paid', payment_intent: { payment_method: { type: 'card' } } });
    const thanks = await t.as(null).get(`${payPathOf(inv).replace('/pay', '/paid')}?session_id=${sid}`);
    expect(thanks.raw.body).toContain('Payment received');
    expect((await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json.finalKind).toBe('paid');
  });

  it('ignores webhooks that are not signed by Stripe, and pay links for unknown invoices', async () => {
    const inv = await newInvoice('700');
    await t.as(null).get(payPathOf(inv));
    const sid = `cs_test_${sessionCount}`;
    sessions.get(sid).payment_status = 'paid';
    expect(await webhook('checkout.session.completed', sid, 'whsec_wrong')).toBe(400);
    expect((await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json.finalKind).toBe('due');
    expect((await t.as(null).get('/api/public/invoice/nope/pay')).status).toBe(404);
  });

  it('the invoice email includes the pay link', async () => {
    const inv = await newInvoice('1200');
    const res = await t.as(OWNER).post(`/api/invoices/${inv.id}/send`, { via: 'gmail', to: 'pam@example.com' });
    expect(res.json.email.body).toContain('Pay online by bank transfer:');
    expect(res.json.email.body).toContain(`/api/public/invoice/`);
    expect(res.json.email.body).toMatch(/\/pay$/m);
  });

  it('bank transfer only by default; owners can allow cards too', async () => {
    expect((await t.as(OWNER).get('/api/settings/payments')).json.methods).toBe('bank');
    let inv = await newInvoice('400');
    await t.as(null).get(payPathOf(inv));
    expect(calls.filter((c) => c.what === 'session.create').pop()!.args.allowed_payment_method_types).toEqual(['us_bank_account']);
    expect((await t.as(REP).put('/api/settings/payments/methods', { methods: 'bank_card' })).status).toBe(403);
    expect((await t.as(OWNER).put('/api/settings/payments/methods', { methods: 'cash' })).status).toBe(400);
    expect((await t.as(OWNER).put('/api/settings/payments/methods', { methods: 'bank_card' })).json.methods).toBe('bank_card');
    inv = await newInvoice('400');
    await t.as(null).get(payPathOf(inv));
    expect(calls.filter((c) => c.what === 'session.create').pop()!.args.allowed_payment_method_types).toBeUndefined(); // whatever is on in Stripe
    const sent = await t.as(OWNER).post(`/api/invoices/${inv.id}/send`, { via: 'gmail', to: 'pam@example.com' });
    expect(sent.json.email.body).toContain('Pay online by card or bank transfer:');
    await t.as(OWNER).put('/api/settings/payments/methods', { methods: 'bank' });
  });

  it('disconnecting removes the webhook and the pay links', async () => {
    const inv = await newInvoice('900');
    expect((await t.as(OWNER).del('/api/settings/payments')).json.connected).toBe(false);
    expect(calls.some((c) => c.what === 'webhook.del' && c.args === 'we_1')).toBe(true);
    expect((await t.as(OWNER).get(`/api/invoices/${inv.id}`)).json.payPath).toBeNull();
    const page = await t.as(null).get(`/api/public/invoice/${(inv.publicPath as string).split('/').pop()!.replace('.pdf', '')}/pay`);
    expect(page.raw.body).toContain('not set up');
  });
});

describe('deposit links', () => {
  beforeAll(async () => {
    // Connected, bank transfer only (an earlier test may have disconnected Stripe).
    await t.as(OWNER).put('/api/settings/payments', { secretKey: 'sk_test_abcdefghijklmnop' });
    await t.as(OWNER).put('/api/settings/payments/methods', { methods: 'bank' });
  });

  it('only people who can edit the job make them; the amount is checked', async () => {
    const crew = (await t.as(OWNER).post('/api/users', { name: 'Dee Crew', role: 'crew' })).json.id;
    expect((await t.as(crew).post(`/api/jobs/${job.jobId}/deposits`, { amount: '500' })).status).toBe(403);
    expect((await t.as(REP).post(`/api/jobs/${job.jobId}/deposits`, { amount: 'abc' })).status).toBe(400);
    expect((await t.as(REP).post(`/api/jobs/${job.jobId}/deposits`, { amount: '0.50' })).status).toBe(400);
  });

  it('a deposit is paid by bank transfer: processing, then paid; the job gets its deposit date and the next invoice starts with it', async () => {
    const job2 = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Dana', lastName: 'Deposit', street: '9 Down Payment Dr', assignedRepId: REP }))).json;
    const dep = await t.as(REP).post(`/api/jobs/${job2.jobId}/deposits`, { amount: '2,500', description: '50% to order materials' });
    expect(dep.status).toBe(200);
    expect(dep.json).toMatchObject({ amountCents: 250_000, status: 'open', description: '50% to order materials' });
    expect(dep.json.payUrl).toMatch(/\/api\/public\/deposit\/[\w-]+\/pay$/);

    const open = await t.as(null).get(dep.json.payPath);
    expect(open.status).toBe(303);
    const create = calls.filter((c) => c.what === 'session.create').pop()!.args;
    expect(create).toMatchObject({ mode: 'payment', metadata: { depositId: String(dep.json.id) }, allowed_payment_method_types: ['us_bank_account'] });
    expect(create.line_items[0].price_data).toMatchObject({ unit_amount: 250_000, product_data: { name: 'Deposit - 9 Down Payment Dr (50% to order materials)' } });
    expect(create.cancel_url).toMatch(/\/canceled$/);

    const sid = `cs_test_${sessionCount}`;
    Object.assign(sessions.get(sid), { payment_status: 'unpaid', payment_intent: { payment_method: { type: 'us_bank_account' } } });
    expect(await webhook('checkout.session.completed', sid)).toBe(200);
    expect((await t.as(REP).get(`/api/jobs/${job2.jobId}/deposits`)).json[0]).toMatchObject({ status: 'pending', methodLabel: 'bank transfer' });
    // While it clears, the link says so instead of opening Stripe again.
    const again = await t.as(null).get(dep.json.payPath);
    expect(again.status).toBe(200);
    expect(again.raw.body).toContain('processing');
    expect((await t.as(REP).post(`/api/deposits/${dep.json.id}/cancel`)).status).toBe(400);

    Object.assign(sessions.get(sid), { payment_status: 'paid' });
    expect(await webhook('checkout.session.async_payment_succeeded', sid)).toBe(200);
    expect(await webhook('checkout.session.async_payment_succeeded', sid)).toBe(200); // repeated: no second note
    expect((await t.as(REP).get(`/api/jobs/${job2.jobId}/deposits`)).json[0]).toMatchObject({ status: 'paid' });
    const j = (await t.as(OWNER).get(`/api/jobs/${job2.jobId}`)).json;
    expect(j.soldAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const notes = JSON.stringify((await t.as(OWNER).get(`/api/jobs/${job2.jobId}/notes`)).json);
    expect(notes).toContain('Deposit payment started: $2,500.00 by bank transfer');
    expect(notes.split('Deposit paid online: $2,500.00 by bank transfer').length - 1).toBe(1);
    expect((await t.as(null).get(dep.json.payPath)).raw.body).toContain('deposit is paid');

    const inv = (await t.as(REP).post(`/api/jobs/${job2.jobId}/invoices`)).json;
    expect(inv.depositCents).toBe(250_000);
  });

  it('an unpaid link can be turned off; a failed one can be tried again', async () => {
    const dep = (await t.as(OWNER).post(`/api/jobs/${job.jobId}/deposits`, { amount: '100' })).json;
    await t.as(null).get(dep.payPath);
    const sid = `cs_test_${sessionCount}`;
    expect(await webhook('checkout.session.async_payment_failed', sid)).toBe(200);
    expect((await t.as(OWNER).get(`/api/jobs/${job.jobId}/deposits`)).json[0]).toMatchObject({ status: 'failed' });
    expect((await t.as(null).get(dep.payPath)).status).toBe(303);
    expect((await t.as(OWNER).post(`/api/deposits/${dep.id}/cancel`)).json.status).toBe('canceled');
    expect((await t.as(null).get(dep.payPath)).status).toBe(404);
    expect((await t.as(null).get(`/api/public/deposit/${dep.payPath.split('/')[4]}/canceled`)).status).toBe(404);
  });
});
