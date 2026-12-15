import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, inArray } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { invoices, notes, payments, users, type Invoice, type Payment } from '../db/schema';
import { requireRole } from '../auth';
import { badRequest } from '../lib/http';
import { loadJob } from '../lib/access';
import { money } from '../lib/invoicePdf';
import { pushTo } from '../lib/push';
import { WEBHOOK_EVENTS, WEBHOOK_PATH, saveStripeSettings, stripeClient, stripeFactory, stripeSettings, verifyWebhook } from '../lib/stripe';
import { companyInfo, setSetting } from './settings';
import { siteOrigin } from './email';
import { totals } from './invoices';
import { notifyDeposit, recordDepositSession } from './deposits';

/*
 * "Pay now" on invoices (Stripe Checkout). The homeowner's link opens a Stripe-hosted page for the
 * amount still due; card and bank details are typed into Stripe, never into the CRM. Stripe then
 * tells the CRM (webhook, checked by its signature) and the invoice is marked paid.
 */

const METHOD_LABELS: Record<string, string> = { card: 'card', us_bank_account: 'bank transfer', link: 'card (Link)' };
export const methodLabel = (m: string | null) => (m ? (METHOD_LABELS[m] ?? m.replace(/_/g, ' ')) : 'online');

/** What the homeowner still owes on this invoice (the final amount, unless it is marked paid). */
export function amountDue(inv: Invoice) {
  return inv.finalKind === 'paid' ? 0 : totals(inv).finalCents;
}

export function invoicePayments(db: DB, invoiceId: number) {
  return db
    .select()
    .from(payments)
    .where(eq(payments.invoiceId, invoiceId))
    .all()
    .sort((a, b) => b.id - a.id)
    .map((p) => ({ id: p.id, amountCents: p.amountCents, method: p.method, methodLabel: methodLabel(p.method), status: p.status, paidAt: p.paidAt, createdAt: p.createdAt }));
}

export const payPath = (inv: Pick<Invoice, 'token'>) => `/api/public/invoice/${inv.token}/pay`;

/** A small page for the homeowner (pay link answers that aren't a redirect to Stripe). */
export function page(reply: FastifyReply, db: DB, title: string, message: string, status = 200) {
  const company = companyInfo(db);
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const contact = [company.companyPhone, company.companyWebsite].filter(Boolean).map(esc).join(' · ');
  reply.code(status).header('Cache-Control', 'no-store').type('text/html; charset=utf-8');
  return reply.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex">
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:24px}main{max-width:28rem;margin:10vh auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:24px}h1{font-size:1.25rem;margin:0 0 8px}p{line-height:1.5;color:#334155}small{color:#64748b}</style>
</head><body><main>${company.logoUrl ? `<img src="${esc(company.logoUrl)}" alt="" style="max-height:56px;margin-bottom:12px">` : ''}<h1>${esc(title)}</h1><p>${esc(message)}</p><small>${esc(company.companyName)}${contact ? ` · ${contact}` : ''}</small></main></body></html>`);
}

/**
 * Records a finished checkout. Returns the payment and whether it just became paid or failed,
 * so the people on the job are told once (Stripe can send the same event more than once).
 */
export function recordSession(db: DB, session: Stripe.Checkout.Session, failed = false) {
  const invoiceId = Number(session.metadata?.invoiceId ?? session.client_reference_id);
  const inv = Number.isInteger(invoiceId) ? db.select().from(invoices).where(eq(invoices.id, invoiceId)).get() : undefined;
  if (!inv) return null;
  const pi = typeof session.payment_intent === 'object' ? session.payment_intent : null;
  const pm = pi && typeof pi.payment_method === 'object' ? pi.payment_method : null;
  const method = pm?.type ?? (session.payment_method_types?.length === 1 ? session.payment_method_types[0] : null);
  const status: Payment['status'] = failed ? 'failed' : session.payment_status === 'paid' ? 'paid' : 'pending';
  const amountCents = session.amount_total ?? 0;
  const now = new Date().toISOString();

  const before = db.select().from(payments).where(eq(payments.sessionId, session.id)).get();
  // Never step back: a late "completed (processing)" event must not undo "paid" or "failed".
  if (before && before.status !== 'pending') return { inv, payment: before, changed: null };
  if (before && before.status === status && (before.method || !method)) return { inv, payment: before, changed: null };
  const payment = before
    ? db
        .update(payments)
        .set({ status, method: method ?? before.method, paidAt: status === 'paid' ? now : null })
        .where(eq(payments.id, before.id))
        .returning()
        .get()
    : db
        .insert(payments)
        .values({ invoiceId: inv.id, sessionId: session.id, amountCents, method, status, paidAt: status === 'paid' ? now : null })
        .returning()
        .get();
  if (before?.status === status) return { inv, payment, changed: null };

  // Paid in full: the invoice shows "Final amount paid".
  if (status === 'paid') {
    const paid = db
      .select()
      .from(payments)
      .where(and(eq(payments.invoiceId, inv.id), eq(payments.status, 'paid')))
      .all()
      .reduce((a, p) => a + p.amountCents, 0);
    if (inv.finalKind === 'due' && paid >= totals(inv).finalCents) db.update(invoices).set({ finalKind: 'paid' }).where(eq(invoices.id, inv.id)).run();
  }
  const how = methodLabel(payment.method);
  const body =
    status === 'paid'
      ? `Paid online: ${money(amountCents)} by ${how} for Invoice #${inv.number} (Stripe).`
      : status === 'pending'
        ? `Online payment started: ${money(amountCents)} by ${how} for Invoice #${inv.number}. Bank transfers take a few business days to clear; it will be marked paid when Stripe confirms it.`
        : `Online payment FAILED: the ${how} of ${money(amountCents)} for Invoice #${inv.number} did not go through. Contact the homeowner.`;
  db.insert(notes).values({ jobId: inv.jobId, authorId: inv.createdById, body }).run();
  return { inv, payment, changed: status };
}

/** Tells the assigned rep and the owners (on their phones) that money came in, or a bank transfer failed. */
function notify(ctx: Ctx, inv: Invoice, payment: Payment, log: (m: string) => void) {
  if (payment.status === 'pending') return;
  const { db } = ctx;
  const { contact, property } = loadJob(db, inv.jobId);
  const owners = db.select({ id: users.id }).from(users).where(and(eq(users.role, 'owner'), eq(users.active, true))).all();
  const ids = [...new Set([contact.assignedRepId, ...owners.map((o) => o.id)])];
  const who = `${contact.firstName} ${contact.lastName}`.trim();
  for (const id of ids) {
    void pushTo(
      db,
      id,
      {
        title: payment.status === 'paid' ? `Payment received: ${money(payment.amountCents)}` : 'Online payment failed',
        body: `${who} · ${property.street}: Invoice #${inv.number} ${payment.status === 'paid' ? `paid by ${methodLabel(payment.method)}` : 'bank transfer did not go through'}`,
        url: `/invoices/${inv.id}`,
        tag: `payment-${payment.id}`,
      },
      log,
    );
  }
}

/** The session with the payment method filled in, so we can say "card" or "bank transfer". */
export async function fullSession(ctx: Ctx, id: string, fallback?: Stripe.Checkout.Session) {
  const stripe = stripeClient(ctx.db);
  try {
    if (!stripe) throw new Error('not connected');
    return await stripe.checkout.sessions.retrieve(id, { expand: ['payment_intent.payment_method'] });
  } catch (err) {
    if (fallback) return fallback;
    throw err;
  }
}

export function paymentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  // ---- Settings → Payments (owners) ----
  const status = () => {
    const s = stripeSettings(db);
    return { connected: !!s.secretKey, live: s.live, accountName: s.accountName, keyEnd: s.secretKey ? s.secretKey.slice(-4) : null, connectedAt: s.connectedAt, webhook: !!s.webhookSecret, methods: s.methods };
  };

  app.get('/api/settings/payments', async (req) => {
    requireRole(req, 'owner');
    return status();
  });

  app.put('/api/settings/payments', async (req) => {
    requireRole(req, 'owner');
    const key = String((req.body as { secretKey?: unknown })?.secretKey ?? '').trim();
    if (/^pk_/.test(key)) throw badRequest('That is the publishable key. Copy the Secret key (it starts with sk_live_ or sk_test_).');
    if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/.test(key)) throw badRequest('Paste the Secret key from Stripe (Developers → API keys). It starts with sk_live_ or sk_test_.');
    const stripe = stripeFactory.make(key);
    let accountName = '';
    try {
      const acct = await stripe.accounts.retrieve();
      accountName = acct.settings?.dashboard?.display_name || acct.business_profile?.name || acct.id;
    } catch (err) {
      throw badRequest(`Stripe did not accept that key: ${(err as Error).message}`);
    }
    // Replace the old webhook (if this account had one from the CRM), then make a new one for this site.
    const old = stripeSettings(db);
    if (old.webhookId && old.secretKey) {
      try {
        await stripeFactory.make(old.secretKey).webhookEndpoints.del(old.webhookId);
      } catch {
        /* already gone, or a different account */
      }
    }
    let hook: { id: string; secret?: string };
    try {
      hook = await stripe.webhookEndpoints.create({
        url: `${siteOrigin(req)}${WEBHOOK_PATH}`,
        enabled_events: WEBHOOK_EVENTS,
        description: 'NC Farmer Roofing CRM: marks invoices and deposits paid',
      });
    } catch (err) {
      throw badRequest(`The key works, but Stripe would not set up payment notifications: ${(err as Error).message}`);
    }
    saveStripeSettings(db, { secretKey: key, webhookSecret: hook.secret ?? null, webhookId: hook.id, accountName });
    return status();
  });

  app.put('/api/settings/payments/methods', async (req) => {
    requireRole(req, 'owner');
    const m = (req.body as { methods?: unknown })?.methods;
    if (m !== 'bank' && m !== 'bank_card') throw badRequest('Choose bank transfer only, or bank transfer and cards.');
    setSetting(db, 'stripeMethods', m);
    return status();
  });

  app.delete('/api/settings/payments', async (req) => {
    requireRole(req, 'owner');
    const s = stripeSettings(db);
    if (s.webhookId) {
      try {
        await stripeClient(db)?.webhookEndpoints.del(s.webhookId);
      } catch {
        /* ignore */
      }
    }
    saveStripeSettings(db, { secretKey: null, webhookSecret: null, webhookId: null, accountName: null });
    return status();
  });

  // ---- The homeowner's pay link ----
  const byToken = (req: FastifyRequest) => {
    const token = String((req.params as { token: string }).token);
    return db.select().from(invoices).where(eq(invoices.token, token)).get();
  };

  app.get('/api/public/invoice/:token/pay', async (req, reply) => {
    const inv = byToken(req);
    if (!inv) return page(reply, db, 'Invoice not found', 'This invoice is no longer available. Please contact us.', 404);
    const due = amountDue(inv);
    const mine = db.select().from(payments).where(eq(payments.invoiceId, inv.id)).all();
    if (due <= 0) return page(reply, db, `Invoice #${inv.number} is paid`, 'There is nothing left to pay on this invoice. Thank you!');
    const pending = mine.find((p) => p.status === 'pending');
    if (pending)
      return page(reply, db, 'Your payment is processing', `Your ${methodLabel(pending.method)} of ${money(pending.amountCents)} for Invoice #${inv.number} is on its way. Bank transfers take a few business days to clear; you don't need to pay again.`);
    const stripe = stripeClient(db);
    if (!stripe) return page(reply, db, 'Online payment is not available', 'Online payment is not set up for this invoice. Please contact us to pay.');
    const { property, contact } = loadJob(db, inv.jobId);
    const origin = siteOrigin(req);
    const description = `Invoice #${inv.number} - ${property.street}`;
    let session: { id: string; url: string | null };
    try {
      session = await stripe.checkout.sessions.create({
        mode: 'payment',
        // Bank transfer only (the default) keeps Stripe's fee to $5 at most; otherwise the methods turned on in Stripe.
        ...(stripeSettings(db).methods === 'bank' ? { allowed_payment_method_types: ['us_bank_account' as const] } : {}),
        line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: due, product_data: { name: description } } }],
        customer_email: contact.email || undefined,
        client_reference_id: String(inv.id),
        metadata: { invoiceId: String(inv.id), invoiceNumber: String(inv.number) },
        payment_intent_data: { description, metadata: { invoiceId: String(inv.id), invoiceNumber: String(inv.number) } },
        success_url: `${origin}/api/public/invoice/${inv.token}/paid?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/api/public/invoice/${inv.token}.pdf`,
      });
    } catch (err) {
      req.log.error(err);
      return page(reply, db, 'Online payment is not available right now', 'We could not open the payment page. Please try again in a few minutes or contact us.', 502);
    }
    if (!session.url) return page(reply, db, 'Online payment is not available right now', 'Please try again in a few minutes or contact us.', 502);
    return reply.header('Cache-Control', 'no-store').redirect(session.url, 303);
  });

  // Stripe sends the homeowner back here after paying. The webhook normally records it first;
  // this records it too in case the webhook is slow, then says thank you.
  app.get('/api/public/invoice/:token/paid', async (req, reply) => {
    const inv = byToken(req);
    if (!inv) return page(reply, db, 'Invoice not found', 'This invoice is no longer available. Please contact us.', 404);
    const sessionId = String((req.query as { session_id?: string }).session_id ?? '');
    let result: ReturnType<typeof recordSession> = null;
    if (/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
      try {
        const session = await fullSession(ctx, sessionId);
        if (Number(session.metadata?.invoiceId) === inv.id) {
          result = recordSession(db, session);
          if (result?.changed) notify(ctx, result.inv, result.payment, (m) => req.log.warn(m));
        }
      } catch (err) {
        req.log.warn(err);
      }
    }
    const p = result?.payment ?? db.select().from(payments).where(and(eq(payments.invoiceId, inv.id), inArray(payments.status, ['paid', 'pending']))).all().pop();
    if (p?.status === 'pending')
      return page(reply, db, 'Thank you! Your payment is processing', `Your bank transfer of ${money(p.amountCents)} for Invoice #${inv.number} has started. It takes a few business days to clear; we'll take it from here.`);
    if (p?.status === 'paid') return page(reply, db, 'Thank you! Payment received', `We received ${money(p.amountCents)} for Invoice #${inv.number}. A receipt is on its way by email.`);
    return page(reply, db, 'Thank you!', `Your payment for Invoice #${inv.number} is being confirmed. You'll get a receipt by email.`);
  });

  // ---- Stripe's notifications (raw body needed to check the signature) ----
  app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post(WEBHOOK_PATH, async (req, reply) => {
      const secret = stripeSettings(db).webhookSecret;
      const sig = req.headers['stripe-signature'];
      if (!secret || typeof sig !== 'string' || !Buffer.isBuffer(req.body)) return reply.code(400).send({ message: 'Not configured' });
      let event: Stripe.Event;
      try {
        event = verifyWebhook(req.body, sig, secret);
      } catch {
        return reply.code(400).send({ message: 'Bad signature' });
      }
      if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded' || event.type === 'checkout.session.async_payment_failed') {
        const s = event.data.object as Stripe.Checkout.Session;
        const failed = event.type === 'checkout.session.async_payment_failed';
        const session = await fullSession(ctx, s.id, s);
        const marked = failed ? { ...session, payment_status: 'unpaid' as const } : session;
        // Deposit links carry a depositId; invoice pay links an invoiceId.
        if (session.metadata?.depositId) {
          const dep = recordDepositSession(db, marked, failed);
          if (dep?.changed) notifyDeposit(ctx, dep.deposit, (m) => req.log.warn(m));
        } else {
          const result = recordSession(db, marked, failed);
          if (result?.changed) notify(ctx, result.inv, result.payment, (m) => req.log.warn(m));
        }
      }
      return { received: true };
    });
  });
}
