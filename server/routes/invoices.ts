import type { FastifyInstance, FastifyReply } from 'fastify';
import crypto from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { deposits, emailTemplates, invoices, users, type Invoice } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, notFound, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { formatAddress, loadJob } from '../lib/access';
import { today } from '../lib/jobs';
import { buildInvoicePdf, formatPhone, money } from '../lib/invoicePdf';
import { contentDisposition } from '../lib/multipart';
import { companyInfo } from './settings';
import { saveDocument } from './documents';
import { logEmail, sendFromCrm, sendFromOutlook, siteOrigin } from './email';
import { fillTemplate, mergeValues } from '../lib/mergeFields';
import { INVOICE_ITEMS } from '../../shared/constants';
import { amountDue, invoicePayments, payPath } from './payments';
import { payByText, stripeSettings } from '../lib/stripe';

/*
 * Invoices: owners, office, and the rep assigned to the job (the people who can edit the job).
 * Crew and other reps don't see them. Totals are always worked out here from the items.
 */

const FIRST_NUMBER = 1001;

function paidDeposits(db: DB, jobId: number) {
  const sum = db
    .select()
    .from(deposits)
    .where(eq(deposits.jobId, jobId))
    .all()
    .filter((d) => d.status === 'paid')
    .reduce((a, d) => a + d.amountCents, 0);
  return sum || null;
}
const SEND_VIA = ['myoutlook', 'crm', 'outlook365', 'outlookcom', 'outlookapp', 'gmail', 'mailapp', 'share'] as const;

export interface InvoiceItem {
  key: string;
  title: string;
  description: string;
  amountCents: number;
}

const parseItems = (json: string): InvoiceItem[] => {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** Dollars from the form ("12,500.50", 12500.5, "") to cents; null when empty. */
function cents(raw: unknown, label: string): number | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const n = Number(String(raw).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw badRequest(`Enter ${label} in dollars, like 12500 or 12,500.00`);
  return Math.round(n * 100);
}

export function totals(inv: Pick<Invoice, 'items' | 'depositCents' | 'finalCents'>) {
  const items = parseItems(inv.items);
  const totalCents = items.reduce((a, i) => a + (i.amountCents || 0), 0);
  // Final amount defaults to what's left after the deposit; it can be typed in instead.
  const finalCents = inv.finalCents ?? Math.max(0, totalCents - (inv.depositCents ?? 0));
  return { items, totalCents, finalCents, finalIsAuto: inv.finalCents === null };
}

function serialize(db: DB, inv: Invoice) {
  const t = totals(inv);
  const creator = db.select({ name: users.name }).from(users).where(eq(users.id, inv.createdById)).get();
  return {
    id: inv.id,
    jobId: inv.jobId,
    number: inv.number,
    issuedOn: inv.issuedOn,
    items: t.items,
    depositCents: inv.depositCents,
    finalKind: inv.finalKind,
    finalCents: t.finalCents,
    finalIsAuto: t.finalIsAuto,
    totalCents: t.totalCents,
    notes: inv.notes,
    createdByName: creator?.name ?? '',
    createdAt: inv.createdAt,
    updatedAt: inv.updatedAt,
    sentAt: inv.sentAt,
    sentVia: inv.sentVia,
    sentTo: inv.sentTo,
    publicPath: `/api/public/invoice/${inv.token}.pdf`,
    // Online payment (Stripe): the homeowner's "Pay now" link, shown when Stripe is connected and money is still due.
    amountDueCents: amountDue(inv),
    payPath: stripeSettings(db).secretKey && amountDue(inv) > 0 ? payPath(inv) : null,
    payMethods: stripeSettings(db).methods,
    payments: invoicePayments(db, inv.id),
  };
}

const longDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
};

async function renderPdf(ctx: Ctx, inv: Invoice) {
  const { db, storage } = ctx;
  const { job, property, contact } = loadJob(db, inv.jobId);
  const company = companyInfo(db);
  const t = totals(inv);
  const logoPng = company.logoKey && (await storage.exists(company.logoKey)) ? await storage.getBuffer(company.logoKey) : null;
  return buildInvoicePdf({
    company: { name: company.companyName, address: company.companyAddress, phone: company.companyPhone, website: company.companyWebsite, logoPng },
    number: inv.number,
    issuedOn: longDate(inv.issuedOn),
    billTo: { name: `${contact.firstName} ${contact.lastName}`.trim(), address: formatAddress(property), email: contact.email, phone: contact.phone },
    job: { id: job.id, claimNumber: job.claimNumber, insuranceCompany: job.insuranceCompany },
    items: t.items,
    totalCents: t.totalCents,
    depositCents: inv.depositCents,
    finalKind: inv.finalKind,
    finalCents: t.finalCents,
    notes: inv.notes,
  });
}

const fileName = (inv: Invoice, street: string) => `Invoice ${inv.number} - ${street}.pdf`.replace(/[\\/:*?"<>|]/g, '');

export function invoiceRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  /** The invoice and its job, if this person may work with invoices on that job. */
  const load = (req: Parameters<typeof currentUser>[0], id: number) => {
    const me = currentUser(req);
    const inv = db.select().from(invoices).where(eq(invoices.id, id)).get();
    if (!inv) throw notFound('Invoice not found');
    const scope = loadJob(db, inv.jobId);
    if (!can.editJob(me, scope.contact)) throw forbidden('Only owners, office staff and the assigned rep can see invoices for this job.');
    return { me, inv, ...scope };
  };

  app.get('/api/invoice-items', async (req) => {
    currentUser(req);
    return INVOICE_ITEMS;
  });

  app.get('/api/jobs/:id/invoices', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can see invoices for this job.');
    return db
      .select()
      .from(invoices)
      .where(eq(invoices.jobId, job.id))
      .orderBy(desc(invoices.number))
      .all()
      .map((i) => serialize(db, i));
  });

  app.post('/api/jobs/:id/invoices', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can make invoices for this job.');
    const max = db.select({ n: sql<number | null>`max(${invoices.number})` }).from(invoices).get()?.n ?? null;
    const row = db
      .insert(invoices)
      .values({
        jobId: job.id,
        number: Math.max(FIRST_NUMBER, (max ?? 0) + 1),
        issuedOn: today(),
        items: '[]',
        // Deposits already paid online through a deposit link start out as the invoice's deposit.
        depositCents: paidDeposits(db, job.id),
        createdById: me.id,
        token: crypto.randomBytes(18).toString('base64url'),
      })
      .returning()
      .get();
    return serialize(db, row);
  });

  app.get('/api/invoices/:id', async (req) => serialize(db, load(req, toId((req.params as { id: string }).id)).inv));

  app.put('/api/invoices/:id', async (req) => {
    const { inv } = load(req, toId((req.params as { id: string }).id));
    const b = (req.body ?? {}) as {
      issuedOn?: unknown;
      items?: { key?: unknown; title?: unknown; description?: unknown; amount?: unknown }[];
      deposit?: unknown;
      finalKind?: unknown;
      finalAmount?: unknown;
      notes?: unknown;
    };
    const issuedOn = String(b.issuedOn ?? inv.issuedOn);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(issuedOn) || Number.isNaN(Date.parse(issuedOn))) throw badRequest('Invalid invoice date');
    const rawItems = Array.isArray(b.items) ? b.items : [];
    if (rawItems.length > 30) throw badRequest('An invoice can have up to 30 items.');
    const items: InvoiceItem[] = rawItems.map((it, i) => {
      const known = INVOICE_ITEMS.find((x) => x.key === it.key);
      if (!known) throw badRequest(`Item ${i + 1}: choose what it is from the list.`);
      const title = String(it.title ?? known.title).trim().slice(0, 200) || known.title;
      const amountCents = cents(it.amount, `the cost for item ${i + 1}`);
      if (amountCents === null) throw badRequest(`Enter a cost for item ${i + 1} (${title}).`);
      return { key: known.key, title, description: String(it.description ?? '').trim().slice(0, 1500), amountCents };
    });
    const finalKind = b.finalKind === 'paid' ? 'paid' : 'due';
    const notes = String(b.notes ?? '').trim().slice(0, 4000) || null;
    const row = db
      .update(invoices)
      .set({ issuedOn, items: JSON.stringify(items), depositCents: cents(b.deposit, 'the deposit'), finalKind, finalCents: cents(b.finalAmount, 'the final amount'), notes })
      .where(eq(invoices.id, inv.id))
      .returning()
      .get();
    return serialize(db, row);
  });

  app.delete('/api/invoices/:id', async (req) => {
    const { inv } = load(req, toId((req.params as { id: string }).id));
    db.delete(invoices).where(eq(invoices.id, inv.id)).run(); // its emailed link stops working too
    return { ok: true };
  });

  const sendPdf = async (reply: FastifyReply, inv: Invoice, street: string, download: boolean) => {
    const pdf = await renderPdf(ctx, inv);
    reply.header('Content-Type', 'application/pdf');
    reply.header('Cache-Control', 'no-store');
    reply.header('Content-Disposition', contentDisposition(download ? 'attachment' : 'inline', fileName(inv, street)));
    return reply.send(Buffer.from(pdf));
  };

  app.get('/api/invoices/:id/pdf', async (req, reply) => {
    const { inv, property } = load(req, toId((req.params as { id: string }).id));
    return sendPdf(reply, inv, property.street, (req.query as { download?: string }).download === '1');
  });

  // The link in the emailed invoice: opens without signing in, stops working if the invoice is deleted.
  app.get('/api/public/invoice/:file', async (req, reply) => {
    const token = String((req.params as { file: string }).file).replace(/\.pdf$/, '');
    const inv = db.select().from(invoices).where(eq(invoices.token, token)).get();
    if (!inv) return reply.code(404).type('text/plain').send('This invoice is no longer available.');
    const { property } = loadJob(db, inv.jobId);
    return sendPdf(reply, inv, property.street, false);
  });

  /**
   * "Send invoice": records who it went to and how, keeps a copy of the PDF in the job's Files,
   * and returns the email's subject and text. The email itself is written in the chosen email
   * program (Outlook, Gmail...), which the browser opens next.
   */
  app.post('/api/invoices/:id/send', async (req) => {
    const { me, inv, job, property, contact } = load(req, toId((req.params as { id: string }).id));
    const b = (req.body ?? {}) as { via?: unknown; to?: unknown; templateId?: unknown };
    const via = SEND_VIA.find((v) => v === b.via);
    if (!via) throw badRequest('Choose how to send it.');
    const to = String(b.to ?? '').trim();
    if (via !== 'share' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw badRequest('Enter the email address to send it to.');
    const t = totals(inv);
    if (!t.items.length) throw badRequest('Add at least one item before sending.');

    const pdf = await renderPdf(ctx, inv);
    const pdfName = fileName(inv, property.street);
    const payable = !!stripeSettings(db).secretKey && amountDue(inv) > 0;

    const company = companyInfo(db);
    const lines = [
      `Hi ${contact.firstName},`,
      '',
      `Here is your invoice from ${company.companyName} for ${formatAddress(property)}.`,
      '',
      `Invoice #${inv.number} · ${longDate(inv.issuedOn)}`,
      `Total: ${money(t.totalCents)}`,
      ...(inv.depositCents !== null ? [`Deposit made: ${money(inv.depositCents)}`] : []),
      `${inv.finalKind === 'paid' ? 'Final amount paid' : 'Final amount due'}: ${money(t.finalCents)}`,
      '',
      'View or download the invoice (PDF):',
      '{{LINK}}',
      '',
      ...(payable ? [`${payByText(stripeSettings(db).methods)}:`, '{{PAYLINK}}', ''] : []),
      'Thank you for your business!',
      '',
      me.name,
      company.companyName,
      [company.companyPhone && formatPhone(company.companyPhone), company.companyWebsite].filter(Boolean).join(' · '),
    ];
    let subject = `Invoice #${inv.number} from ${company.companyName} - ${property.street}`;
    let body = lines.join('\n');
    let attached = body.replace('View or download the invoice (PDF):\n{{LINK}}', 'Your invoice is attached as a PDF.');
    let templateName: string | null = null;
    // A template as the message (e.g. "Final invoice and Google review"), filled in for this homeowner.
    if (b.templateId !== undefined && b.templateId !== null && b.templateId !== '') {
      const tpl = db.select().from(emailTemplates).where(eq(emailTemplates.id, toId(b.templateId))).get();
      if (!tpl) throw notFound('Template not found');
      const rep = db.select({ name: users.name }).from(users).where(eq(users.id, contact.assignedRepId)).get() ?? null;
      const values = mergeValues({ contact, property, job, rep, me, company });
      subject = fillTemplate(tpl.subject, values).text;
      attached = fillTemplate(tpl.body, values).text;
      // Opened in Outlook/Gmail, the PDF can't be attached, so the link is added at the end.
      body = `${attached}\n\nYour invoice (PDF):\n{{LINK}}`;
      if (payable) {
        const line = `\n\n${payByText(stripeSettings(db).methods)}:\n{{PAYLINK}}`;
        attached += line;
        body += line;
      }
      templateName = tpl.name;
    }
    const payUrl = `${siteOrigin(req)}${payPath(inv)}`;
    attached = attached.replace('{{PAYLINK}}', payUrl);
    body = body.replace('{{PAYLINK}}', payUrl);
    const linked = body.replace('{{LINK}}', `${siteOrigin(req)}/api/public/invoice/${inv.token}.pdf`);

    if (via === 'crm' || via === 'myoutlook') {
      // Sent by the CRM itself (company mailbox, or the person's own Outlook): the PDF is attached.
      const mail = { to, subject, text: attached, replyTo: me.email ?? undefined, attachments: [{ filename: pdfName, content: Buffer.from(pdf), contentType: 'application/pdf' }] };
      if (via === 'crm') await sendFromCrm(ctx, mail);
      else await sendFromOutlook(ctx, me.id, mail);
      logEmail(db, { contactId: contact.id, jobId: job.id, to, subject, body: attached, via, templateName, attachment: pdfName, sentById: me.id });
    } else if (via !== 'share') {
      logEmail(db, { contactId: contact.id, jobId: job.id, to, subject, body: linked, via, templateName, attachment: null, sentById: me.id });
    }
    const doc = await saveDocument(ctx, job.id, 'invoice', pdfName, 'application/pdf', Buffer.from(pdf), me.id);
    const sentAt = new Date().toISOString();
    db.update(invoices).set({ sentAt, sentVia: via, sentTo: to || null }).where(eq(invoices.id, inv.id)).run();
    return {
      ...serialize(db, { ...inv, sentAt, sentVia: via, sentTo: to || null }),
      documentId: doc.id,
      email: { to, subject, body },
    };
  });
}
