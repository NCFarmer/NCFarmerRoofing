import type { FastifyInstance, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { deposits, jobs, notes, users, type Deposit } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, notFound, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { loadJob } from '../lib/access';
import { today } from '../lib/jobs';
import { money } from '../lib/invoicePdf';
import { pushTo } from '../lib/push';
import { userNames } from '../lib/contacts';
import { stripeClient, stripeSettings } from '../lib/stripe';
import { siteOrigin } from './email';
import { fullSession, methodLabel, page } from './payments';

/*
 * Deposit pay links. Anyone who can edit the job types an amount and gets a link to send the
 * homeowner (text, email or copy). It opens a Stripe page for that amount, like an invoice's
 * "Pay now". When Stripe says it's paid, the job gets a note, the rep and owners are told, and the
 * job's deposit date is filled in (that's when its value starts counting toward revenue).
 * One link is one payment; make another link for another deposit.
 */

export const depositPayPath = (d: Pick<Deposit, 'token'>) => `/api/public/deposit/${d.token}/pay`;

export function serializeDeposit(db: DB, d: Deposit, origin?: string) {
  const creator = userNames(db, [d.createdById]).get(d.createdById) ?? '';
  return {
    id: d.id,
    jobId: d.jobId,
    amountCents: d.amountCents,
    description: d.description,
    status: d.status,
    method: d.method,
    methodLabel: d.method ? methodLabel(d.method) : null,
    paidAt: d.paidAt,
    createdAt: d.createdAt,
    createdByName: creator,
    payPath: depositPayPath(d),
    payUrl: origin ? `${origin}${depositPayPath(d)}` : null,
  };
}

/** What the homeowner sees on Stripe's page and their bank statement. */
const label = (d: Deposit, street: string) => `Deposit - ${street}${d.description ? ` (${d.description})` : ''}`.slice(0, 200);

/** Records a finished deposit checkout; `changed` says whether it just became paid, pending or failed (Stripe can repeat events). */
export function recordDepositSession(db: DB, session: Stripe.Checkout.Session, failed = false) {
  const id = Number(session.metadata?.depositId);
  const dep = Number.isInteger(id) ? db.select().from(deposits).where(eq(deposits.id, id)).get() : undefined;
  if (!dep) return null;
  const pi = typeof session.payment_intent === 'object' ? session.payment_intent : null;
  const pm = pi && typeof pi.payment_method === 'object' ? pi.payment_method : null;
  const method = pm?.type ?? (session.payment_method_types?.length === 1 ? session.payment_method_types[0] : null) ?? dep.method;
  const status: Deposit['status'] = failed ? 'failed' : session.payment_status === 'paid' ? 'paid' : 'pending';
  // Never step back from paid, and ignore repeats.
  if (dep.status === 'paid' || dep.status === 'canceled') return { deposit: dep, changed: null };
  if (dep.status === status && dep.sessionId === session.id) return { deposit: dep, changed: null };
  const now = new Date().toISOString();
  const updated = db
    .update(deposits)
    .set({ status, sessionId: session.id, method, paidAt: status === 'paid' ? now : null, amountCents: session.amount_total ?? dep.amountCents })
    .where(eq(deposits.id, dep.id))
    .returning()
    .get();
  const how = methodLabel(method);
  const amt = money(updated.amountCents);
  const body =
    status === 'paid'
      ? `Deposit paid online: ${amt} by ${how} (Stripe).`
      : status === 'pending'
        ? `Deposit payment started: ${amt} by ${how}. Bank transfers take a few business days to clear; it will be marked paid when Stripe confirms it.`
        : `Deposit payment FAILED: the ${how} of ${amt} did not go through. Contact the homeowner; the same link can be used to try again.`;
  db.insert(notes).values({ jobId: dep.jobId, authorId: dep.createdById, body }).run();
  if (status === 'paid') {
    // The deposit date: the job's value counts toward revenue from today (unless a date is already set).
    const job = db.select().from(jobs).where(eq(jobs.id, dep.jobId)).get();
    if (job && !job.soldAt) db.update(jobs).set({ soldAt: today() }).where(eq(jobs.id, job.id)).run();
  }
  return { deposit: updated, changed: status };
}

/** Tells the rep, the person who made the link, and the owners. */
export function notifyDeposit(ctx: Ctx, d: Deposit, log: (m: string) => void) {
  if (d.status !== 'paid' && d.status !== 'failed') return;
  const { db } = ctx;
  const { contact, property } = loadJob(db, d.jobId);
  const owners = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'owner'), eq(users.active, true)))
    .all();
  const who = `${contact.firstName} ${contact.lastName}`.trim();
  for (const id of new Set([contact.assignedRepId, d.createdById, ...owners.map((o) => o.id)])) {
    void pushTo(
      db,
      id,
      {
        title: d.status === 'paid' ? `Deposit received: ${money(d.amountCents)}` : 'Deposit payment failed',
        body: `${who} · ${property.street}: ${d.status === 'paid' ? `paid by ${methodLabel(d.method)}` : 'the bank transfer did not go through'}`,
        url: `/jobs/${d.jobId}?tab=invoices`,
        tag: `deposit-${d.id}`,
      },
      log,
    );
  }
}

export function depositRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  const forJob = (req: FastifyRequest) => {
    const me = currentUser(req);
    const scope = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, scope.contact)) throw forbidden('Only owners, office staff and the assigned rep can ask for deposits on this job.');
    return { me, ...scope };
  };

  app.get('/api/jobs/:id/deposits', async (req) => {
    const { job } = forJob(req);
    const origin = siteOrigin(req);
    return db
      .select()
      .from(deposits)
      .where(eq(deposits.jobId, job.id))
      .orderBy(desc(deposits.id))
      .all()
      .map((d) => serializeDeposit(db, d, origin));
  });

  app.post('/api/jobs/:id/deposits', async (req) => {
    const { me, job } = forJob(req);
    if (!stripeSettings(db).secretKey) throw badRequest('Online payments are not set up. An owner can connect Stripe in Settings → Online payments.');
    const b = (req.body ?? {}) as { amount?: unknown; description?: unknown };
    const n = Number(String(b.amount ?? '').replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n) || n < 1 || n > 999_999) throw badRequest('Enter the deposit in dollars, like 2500 or 2,500.00 (at least $1).');
    const description = String(b.description ?? '').trim().slice(0, 120) || null;
    const row = db
      .insert(deposits)
      .values({ jobId: job.id, token: crypto.randomBytes(18).toString('base64url'), amountCents: Math.round(n * 100), description, createdById: me.id })
      .returning()
      .get();
    return serializeDeposit(db, row, siteOrigin(req));
  });

  /** Turns a link off (a mistake, or the homeowner paid another way). Paid ones stay as a record. */
  app.post('/api/deposits/:id/cancel', async (req) => {
    const me = currentUser(req);
    const d = db.select().from(deposits).where(eq(deposits.id, toId((req.params as { id: string }).id))).get();
    if (!d) throw notFound('Deposit link not found');
    const { contact } = loadJob(db, d.jobId);
    if (!can.editJob(me, contact)) throw forbidden();
    if (d.status === 'paid' || d.status === 'pending') throw badRequest('This deposit has already been paid (or is clearing), so the link can’t be turned off.');
    const row = db.update(deposits).set({ status: 'canceled' }).where(eq(deposits.id, d.id)).returning().get();
    return serializeDeposit(db, row, siteOrigin(req));
  });

  // ---- The homeowner's link ----
  const byToken = (req: FastifyRequest) => {
    const token = String((req.params as { token: string }).token);
    return db.select().from(deposits).where(eq(deposits.token, token)).get();
  };

  app.get('/api/public/deposit/:token/pay', async (req, reply) => {
    const d = byToken(req);
    if (!d || d.status === 'canceled') return page(reply, db, 'Payment link not found', 'This payment link is no longer available. Please contact us.', 404);
    if (d.status === 'paid') return page(reply, db, 'Your deposit is paid', `We received your deposit of ${money(d.amountCents)}. Thank you!`);
    if (d.status === 'pending')
      return page(reply, db, 'Your deposit is processing', `Your ${methodLabel(d.method)} of ${money(d.amountCents)} is on its way. Bank transfers take a few business days to clear; you don't need to pay again.`);
    const stripe = stripeClient(db);
    if (!stripe) return page(reply, db, 'Online payment is not available', 'Online payment is not set up. Please contact us to pay your deposit.');
    const { property, contact } = loadJob(db, d.jobId);
    const origin = siteOrigin(req);
    const name = label(d, property.street);
    const meta = { depositId: String(d.id), jobId: String(d.jobId) };
    let session: { id: string; url: string | null };
    try {
      session = await stripe.checkout.sessions.create({
        mode: 'payment',
        ...(stripeSettings(db).methods === 'bank' ? { allowed_payment_method_types: ['us_bank_account' as const] } : {}),
        line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: d.amountCents, product_data: { name } } }],
        customer_email: contact.email || undefined,
        client_reference_id: `deposit-${d.id}`,
        metadata: meta,
        payment_intent_data: { description: name, metadata: meta },
        success_url: `${origin}/api/public/deposit/${d.token}/paid?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/api/public/deposit/${d.token}/canceled`,
      });
    } catch (err) {
      req.log.error(err);
      return page(reply, db, 'Online payment is not available right now', 'We could not open the payment page. Please try again in a few minutes or contact us.', 502);
    }
    if (!session.url) return page(reply, db, 'Online payment is not available right now', 'Please try again in a few minutes or contact us.', 502);
    return reply.header('Cache-Control', 'no-store').redirect(session.url, 303);
  });

  // "Back" on Stripe's page: nothing was paid.
  app.get('/api/public/deposit/:token/canceled', async (req, reply) => {
    const d = byToken(req);
    if (!d || d.status === 'canceled') return page(reply, db, 'Payment link not found', 'This payment link is no longer available. Please contact us.', 404);
    return page(reply, db, 'No payment was made', `Your deposit of ${money(d.amountCents)} wasn't paid. Open the same link again whenever you're ready.`);
  });

  app.get('/api/public/deposit/:token/paid', async (req, reply) => {
    let d = byToken(req);
    if (!d) return page(reply, db, 'Payment link not found', 'This payment link is no longer available. Please contact us.', 404);
    const sessionId = String((req.query as { session_id?: string }).session_id ?? '');
    if (/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
      try {
        const session = await fullSession(ctx, sessionId);
        if (Number(session.metadata?.depositId) === d.id) {
          const r = recordDepositSession(db, session);
          if (r) d = r.deposit;
          if (r?.changed) notifyDeposit(ctx, r.deposit, (m) => req.log.warn(m));
        }
      } catch (err) {
        req.log.warn(err);
      }
    }
    if (d.status === 'pending')
      return page(reply, db, 'Thank you! Your deposit is processing', `Your bank transfer of ${money(d.amountCents)} has started. It takes a few business days to clear; we'll take it from here.`);
    if (d.status === 'paid') return page(reply, db, 'Thank you! Deposit received', `We received your deposit of ${money(d.amountCents)}. A receipt is on its way by email.`);
    return page(reply, db, 'Thank you!', 'Your deposit is being confirmed. You’ll get a receipt by email.');
  });
}
