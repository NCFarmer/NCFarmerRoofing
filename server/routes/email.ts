import type { FastifyInstance, FastifyRequest } from 'fastify';
import { asc, desc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { contacts, emailLog, emailTemplates, users } from '../db/schema';
import { currentUser, requireRole } from '../auth';
import { badRequest, forbidden, HttpError, notFound, str, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { loadJob } from '../lib/access';
import { fillTemplate, mergeValues } from '../lib/mergeFields';
import { mailTransport, type MailConfig, type OutgoingMail } from '../lib/mail';
import { sendAsUser } from '../lib/microsoft';
import { companyInfo, getSetting } from './settings';
import { EMAIL_FIELDS } from '../../shared/constants';

/*
 * Customer emails from templates. Owners write templates in Settings; owners, office and the
 * assigned rep can email a job's homeowner. An email is either sent by the CRM itself (when the
 * company mailbox is set up with SMTP_* in .env) or opened, filled in, in Outlook/Gmail/etc.,
 * or copied. Every one is kept in the contact's email history.
 */

export const EMAIL_VIA = ['myoutlook', 'crm', 'outlook365', 'outlookcom', 'outlookapp', 'gmail', 'mailapp', 'copy'] as const;
export type EmailVia = (typeof EMAIL_VIA)[number];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function logEmail(
  db: DB,
  e: { contactId: number; jobId: number | null; to: string | null; subject: string; body: string; via: string; templateName?: string | null; attachment?: string | null; sentById: number },
) {
  return db
    .insert(emailLog)
    .values({
      contactId: e.contactId,
      jobId: e.jobId,
      toAddress: e.to,
      subject: e.subject.slice(0, 300),
      body: e.body.slice(0, 20000),
      via: e.via,
      templateName: e.templateName ?? null,
      attachment: e.attachment ?? null,
      sentById: e.sentById,
    })
    .returning()
    .get();
}

/**
 * The company mailbox the CRM sends from: the one an owner connected in Settings → Email sending,
 * or else the one in the server's .env (SMTP_*).
 */
export function mailConfig(ctx: Ctx): MailConfig | undefined {
  const get = (k: string) => getSetting(ctx.db, k);
  const user = get('mailboxUser');
  if (user && get('mailboxPass')) {
    const port = Number(get('mailboxPort') || 587);
    const name = get('mailboxName');
    return { host: get('mailboxHost') || 'smtp.ionos.com', port, secure: port === 465, user, pass: get('mailboxPass')!, from: name ? `"${name.replace(/"/g, '')}" <${user}>` : user };
  }
  return ctx.config.mail;
}

/** Sends through the company mailbox; replies go to the person who sent it when they have an email. */
export async function sendFromCrm(ctx: Ctx, mail: OutgoingMail) {
  const config = mailConfig(ctx);
  if (!config) throw new HttpError(400, 'Sending from the CRM isn’t set up. Open the email in Outlook or Gmail instead.', { code: 'mail_not_configured' });
  try {
    await mailTransport.send(config, mail);
  } catch (err) {
    throw new HttpError(502, `The email server didn’t accept it: ${(err as Error).message}. Nothing was sent; try again, or open it in Outlook instead.`, { code: 'mail_failed' });
  }
}

/** Sends from the person's own connected Outlook (Microsoft 365); a copy lands in their Sent Items. */
export async function sendFromOutlook(ctx: Ctx, userId: number, mail: OutgoingMail) {
  if (!ctx.config.microsoft) throw new HttpError(400, 'Outlook isn’t connected to the CRM yet.', { code: 'outlook_not_configured' });
  await sendAsUser(ctx.db, ctx.config.microsoft, userId, mail);
}

/** The site's own address, for links in emails (https://crm.yourcompany.com). */
export const siteOrigin = (req: FastifyRequest) => `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;

export function emailRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  const forJob = (req: FastifyRequest) => {
    const me = currentUser(req);
    const scope = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editContact(me, scope.contact)) throw forbidden('Only owners, office staff and the assigned rep can email this homeowner.');
    return { me, ...scope };
  };

  app.get('/api/email-fields', async (req) => {
    currentUser(req);
    return EMAIL_FIELDS;
  });

  // ---- Templates (owners manage them; everyone who emails customers can use them) ----
  app.get('/api/email-templates', async (req) => {
    const me = currentUser(req);
    if (me.role === 'crew') throw forbidden();
    return db.select().from(emailTemplates).orderBy(asc(emailTemplates.name)).all();
  });

  const readTemplate = (b: unknown) => {
    const t = (b ?? {}) as { name?: unknown; subject?: unknown; body?: unknown };
    const name = str(t.name, 100);
    const subject = str(t.subject, 300);
    const body = String(t.body ?? '').trim().slice(0, 20000);
    if (!name || !subject || !body) throw badRequest('A template needs a name, a subject and a message.');
    return { name, subject, body };
  };

  app.post('/api/email-templates', async (req) => {
    requireRole(req, 'owner');
    return db.insert(emailTemplates).values(readTemplate(req.body)).returning().get();
  });

  app.put('/api/email-templates/:id', async (req) => {
    requireRole(req, 'owner');
    const id = toId((req.params as { id: string }).id);
    const row = db.update(emailTemplates).set(readTemplate(req.body)).where(eq(emailTemplates.id, id)).returning().get();
    if (!row) throw notFound('Template not found');
    return row;
  });

  app.delete('/api/email-templates/:id', async (req) => {
    requireRole(req, 'owner');
    db.delete(emailTemplates).where(eq(emailTemplates.id, toId((req.params as { id: string }).id))).run();
    return { ok: true };
  });

  // ---- Writing and sending ----
  app.post('/api/jobs/:id/email/fill', async (req) => {
    const { me, job, property, contact } = forJob(req);
    const templateId = toId((req.body as { templateId?: unknown })?.templateId);
    const tpl = db.select().from(emailTemplates).where(eq(emailTemplates.id, templateId)).get();
    if (!tpl) throw notFound('Template not found');
    const rep = db.select({ name: users.name }).from(users).where(eq(users.id, contact.assignedRepId)).get() ?? null;
    const values = mergeValues({ contact, property, job, rep, me, company: companyInfo(db) });
    const subject = fillTemplate(tpl.subject, values);
    const body = fillTemplate(tpl.body, values);
    return {
      to: contact.email ?? '',
      subject: subject.text,
      body: body.text,
      templateName: tpl.name,
      missing: [...new Set([...subject.missing, ...body.missing])],
    };
  });

  app.post('/api/jobs/:id/email/send', async (req) => {
    const { me, job, contact } = forJob(req);
    const b = (req.body ?? {}) as { to?: unknown; subject?: unknown; body?: unknown; via?: unknown; templateName?: unknown };
    const via = EMAIL_VIA.find((v) => v === b.via);
    if (!via) throw badRequest('Choose how to send it.');
    const to = String(b.to ?? '').trim();
    const subject = String(b.subject ?? '').trim();
    const body = String(b.body ?? '').trim();
    if (via !== 'copy' && !EMAIL_RE.test(to)) throw badRequest('Enter the email address to send it to.');
    if (!subject || !body) throw badRequest('Write a subject and a message.');
    if (via === 'crm') await sendFromCrm(ctx, { to, subject, text: body, replyTo: me.email ?? undefined });
    if (via === 'myoutlook') await sendFromOutlook(ctx, me.id, { to, subject, text: body });
    const row = logEmail(db, { contactId: contact.id, jobId: job.id, to: to || null, subject, body, via, templateName: str(b.templateName, 100), sentById: me.id });
    return { ok: true, id: row.id, sentAt: row.createdAt };
  });

  app.get('/api/contacts/:id/emails', async (req) => {
    const me = currentUser(req);
    const contact = db.select().from(contacts).where(eq(contacts.id, toId((req.params as { id: string }).id))).get();
    if (!contact) throw notFound('Contact not found');
    if (!can.editContact(me, contact)) throw forbidden();
    const names = new Map(
      db
        .select({ id: users.id, name: users.name })
        .from(users)
        .all()
        .map((u) => [u.id, u.name]),
    );
    return db
      .select()
      .from(emailLog)
      .where(eq(emailLog.contactId, contact.id))
      .orderBy(desc(emailLog.createdAt), desc(emailLog.id))
      .all()
      .map((e) => ({ ...e, sentByName: names.get(e.sentById) ?? '' }));
  });

  app.get('/api/email/status', async (req) => {
    currentUser(req);
    const m = mailConfig(ctx);
    return { canSend: !!m, from: m?.from ?? null };
  });
}
