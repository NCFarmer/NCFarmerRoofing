import type { FastifyInstance } from 'fastify';
import { and, desc, eq, lte, ne } from 'drizzle-orm';
import type { Ctx } from '../context';
import { autoEmails, emailTemplates, jobs, notes, users, type AutoEmail } from '../db/schema';
import { requireRole } from '../auth';
import { badRequest } from '../lib/http';
import { formatAddress, loadJob } from '../lib/access';
import { stageListeners } from '../lib/jobs';
import { fillTemplate, mergeValues } from '../lib/mergeFields';
import { mailTransport, type MailConfig } from '../lib/mail';
import { companyInfo, getSetting, setSetting } from './settings';
import { logEmail, mailConfig } from './email';
import { saveDocument } from './documents';
import { warrantyFor } from './warranty';
import { warrantyPdf } from '../lib/warrantyPdf';
import { ROOF_SYSTEMS, STAGES, STAGE_LABELS, type Stage } from '../../shared/constants';

/*
 * Settings → Email sending (owners).
 *
 * 1. The company mailbox: the address and password the CRM signs in with to send (IONOS by default:
 *    smtp.ionos.com, port 587). The password is checked with the mail server before it's saved,
 *    kept on the server, and never sent back to the browser.
 * 2. Automatic emails: an email template for any stage. When a job moves into that stage, its
 *    homeowner gets that email, from the company mailbox, signed by (and replies going to) the
 *    job's rep. It waits a few minutes first, so a card dragged to the wrong column by mistake
 *    sends nothing if it's moved back. Each job gets each stage's email once (one that wasn't sent tries again the next time the job moves into the stage). Every one is
 *    noted on the job and kept in the contact's email history. Nothing is sent when the homeowner
 *    has no email, the contact is archived, or a detail the email uses (like the build date) is
 *    still empty: the job gets a note saying so instead.
 */

/** Tests set this to 0. */
export const autoEmailTiming = { delayMs: 5 * 60_000 };

/** Moving into New lead never emails (that's also where new and imported jobs start). */
export const AUTO_STAGES = STAGES.filter((s) => s !== 'new_lead');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function stageEmailMap(ctx: Ctx): Partial<Record<Stage, number>> {
  try {
    const v = JSON.parse(getSetting(ctx.db, 'stageEmails') ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** Stages whose automatic email carries the warranty certificate. Paid in full / Closed unless changed. */
export function warrantyStages(ctx: Ctx): Stage[] {
  try {
    const v = JSON.parse(getSetting(ctx.db, 'warrantyStages') ?? '["paid_in_full"]');
    return Array.isArray(v) ? v.filter((s): s is Stage => AUTO_STAGES.includes(s)) : [];
  } catch {
    return ['paid_in_full'];
  }
}

export function registerAutoEmails(app: FastifyInstance, ctx: Ctx) {
  const listener = (db: unknown, job: { id: number; stage: Stage }, _from: Stage, userId: number) => {
    if (db !== ctx.db) return; // another app in the same process (tests)
    const templateId = stageEmailMap(ctx)[job.stage];
    if (!templateId || !mailConfig(ctx)) return;
    const row = { templateId, sendAfter: new Date(Date.now() + autoEmailTiming.delayMs).toISOString(), movedById: userId };
    // Once sent, never again for this job and stage. One that wasn't sent (skipped, failed, or still
    // waiting) tries again on this move, 5 minutes from now, with the details as they are then.
    ctx.db
      .insert(autoEmails)
      .values({ jobId: job.id, stage: job.stage, ...row })
      .onConflictDoUpdate({ target: [autoEmails.jobId, autoEmails.stage], set: { ...row, status: 'pending', detail: null }, setWhere: ne(autoEmails.status, 'sent') })
      .run();
  };
  stageListeners.push(listener);
  app.addHook('onClose', async () => {
    const i = stageListeners.indexOf(listener);
    if (i >= 0) stageListeners.splice(i, 1);
  });
}

/** Sends the automatic emails whose wait is over. Returns what happened to each. */
export async function sendDueAutoEmails(ctx: Ctx, now = new Date()) {
  const { db } = ctx;
  const due = db
    .select()
    .from(autoEmails)
    .where(and(eq(autoEmails.status, 'pending'), lte(autoEmails.sendAfter, now.toISOString())))
    .all();
  const results: { id: number; status: AutoEmail['status']; detail: string }[] = [];
  for (const row of due) {
    const r = await sendOne(ctx, row);
    db.update(autoEmails).set({ status: r.status, detail: r.detail }).where(eq(autoEmails.id, row.id)).run();
    results.push({ id: row.id, ...r });
  }
  return results;
}

async function sendOne(ctx: Ctx, row: AutoEmail): Promise<{ status: AutoEmail['status']; detail: string }> {
  const { db } = ctx;
  const job = db.select().from(jobs).where(eq(jobs.id, row.jobId)).get();
  if (!job) return { status: 'skipped', detail: 'The job was deleted.' };
  const { property, contact } = loadJob(db, job.id);
  const rep = db.select().from(users).where(eq(users.id, contact.assignedRepId)).get() ?? null;
  const note = (body: string) => db.insert(notes).values({ jobId: job.id, authorId: rep?.id ?? row.movedById, body }).run();
  const label = STAGE_LABELS[row.stage];
  const skip = (why: string, tell = true) => {
    if (tell) note(`Automatic "${label}" email not sent: ${why}`);
    return { status: 'skipped' as const, detail: why };
  };

  if (job.stage !== row.stage) return skip(`the job moved on to ${STAGE_LABELS[job.stage]} before it went out.`, false);
  if (contact.archived) return skip('the contact is archived.', false);
  const to = (contact.email ?? '').trim();
  if (!EMAIL_RE.test(to)) return skip('the homeowner has no email address on file. Add it and send it from the job if you want.');
  const tpl = db.select().from(emailTemplates).where(eq(emailTemplates.id, row.templateId)).get();
  if (!tpl) return skip('its email template was deleted.');
  const config: MailConfig | undefined = mailConfig(ctx);
  if (!config) return skip('the company mailbox is disconnected (Settings → Email sending).');

  const values = mergeValues({ contact, property, job, rep, me: { name: rep?.name ?? companyInfo(db).companyName, email: rep?.email ?? null }, company: companyInfo(db) });
  const subject = fillTemplate(tpl.subject, values);
  const body = fillTemplate(tpl.body, values);
  const missing = [...new Set([...subject.missing, ...body.missing])];
  if (missing.length) return skip(`"${tpl.name}" uses ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} empty on this job. Fill ${missing.length === 1 ? 'it' : 'them'} in and send the email from the job.`);

  let warranty: { fileName: string; pdf: Buffer } | null = null;
  if (warrantyStages(ctx).includes(row.stage)) {
    const w = warrantyFor(db, job.id);
    if (w.missing.length) return skip(`the warranty certificate needs ${w.missing.join(' and ')}. Fill that in, then send the warranty from the job.`);
    warranty = { fileName: w.fileName, pdf: await warrantyPdf(w.data) };
  }

  try {
    await mailTransport.send(config, {
      to,
      subject: subject.text,
      text: body.text,
      replyTo: rep?.email ?? undefined,
      attachments: warranty ? [{ filename: warranty.fileName, content: warranty.pdf, contentType: 'application/pdf' }] : undefined,
    });
  } catch (err) {
    const why = `the mail server didn't accept it (${(err as Error).message}).`;
    note(`Automatic "${label}" email FAILED: ${why} Send it from the job instead.`);
    return { status: 'failed', detail: why };
  }
  logEmail(db, { contactId: contact.id, jobId: job.id, to, subject: subject.text, body: body.text, via: 'auto', templateName: tpl.name, sentById: rep?.id ?? row.movedById });
  if (warranty) await saveDocument(ctx, job.id, 'warranty', warranty.fileName, 'application/pdf', warranty.pdf, rep?.id ?? row.movedById);
  note(`Automatic email sent to ${to}: "${subject.text}" (${tpl.name})${warranty ? ', with the warranty certificate attached (saved in Files)' : ''}.`);
  return { status: 'sent', detail: `Sent to ${to}` };
}

export function startAutoEmailSchedule(ctx: Ctx, log: (m: string) => void) {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    sendDueAutoEmails(ctx)
      .then((r) => r.length && log(`Automatic emails: ${r.map((x) => `${x.id} ${x.status}`).join(', ')}`))
      .catch((err) => log(`Automatic emails failed: ${(err as Error).message}`))
      .finally(() => (running = false));
  }, 30_000);
  timer.unref();
  return () => clearInterval(timer);
}

export function autoEmailRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  registerAutoEmails(app, ctx);

  const status = () => {
    const fromSettings = !!getSetting(db, 'mailboxUser') && !!getSetting(db, 'mailboxPass');
    const m = mailConfig(ctx);
    const map = stageEmailMap(ctx);
    const warranties = warrantyStages(ctx);
    const recent = db.select().from(autoEmails).orderBy(desc(autoEmails.id)).limit(15).all();
    return {
      mailbox: {
        connected: !!m,
        email: m?.user ?? null,
        from: m?.from ?? null,
        name: fromSettings ? getSetting(db, 'mailboxName') : null,
        host: m?.host ?? null,
        port: m?.port ?? null,
        // Set up on the server (.env) rather than here: can't be changed from Settings.
        fromServer: !!m && !fromSettings,
      },
      templates: db
        .select({ id: emailTemplates.id, name: emailTemplates.name })
        .from(emailTemplates)
        .all()
        .sort((a, b) => a.name.localeCompare(b.name)),
      stages: AUTO_STAGES.map((s) => ({ stage: s, label: STAGE_LABELS[s], templateId: map[s] ?? null, warranty: warranties.includes(s) })),
      warrantyRoofSystem: companyInfo(db).roofSystemDefault,
      roofSystems: ROOF_SYSTEMS,
      recent: recent.map((r) => {
        let where = '';
        try {
          const { property, contact } = loadJob(db, r.jobId);
          where = `${`${contact.firstName} ${contact.lastName}`.trim()} · ${formatAddress(property)}`;
        } catch {
          /* job deleted */
        }
        return { id: r.id, jobId: r.jobId, stage: r.stage, stageLabel: STAGE_LABELS[r.stage], status: r.status, detail: r.detail, sendAfter: r.sendAfter, where };
      }),
    };
  };

  app.get('/api/settings/email-sending', async (req) => {
    requireRole(req, 'owner');
    return status();
  });

  app.put('/api/settings/mailbox', async (req) => {
    requireRole(req, 'owner');
    const b = (req.body ?? {}) as { email?: unknown; password?: unknown; name?: unknown; host?: unknown; port?: unknown };
    const email = String(b.email ?? '').trim().toLowerCase();
    const password = String(b.password ?? '');
    const name = String(b.name ?? '').trim().slice(0, 80);
    const host = String(b.host ?? '').trim() || 'smtp.ionos.com';
    const port = Number(b.port || 587);
    if (!EMAIL_RE.test(email)) throw badRequest('Enter the email address to send from, like info@ncfarmerroofing.com.');
    if (!password) throw badRequest("Enter that mailbox's password.");
    if (!/^[a-z0-9.-]+$/i.test(host) || !(Number.isInteger(port) && port > 0 && port < 65536)) throw badRequest('Check the mail server and port (IONOS: smtp.ionos.com, port 587).');
    const config: MailConfig = { host, port, secure: port === 465, user: email, pass: password, from: email };
    try {
      await mailTransport.verify(config);
    } catch (err) {
      throw badRequest(`The mail server didn't accept that address and password: ${(err as Error).message}. Check the password (the one you use to sign in to this mailbox at IONOS webmail).`);
    }
    setSetting(db, 'mailboxUser', email);
    setSetting(db, 'mailboxPass', password);
    setSetting(db, 'mailboxName', name || companyInfo(db).companyName);
    setSetting(db, 'mailboxHost', host);
    setSetting(db, 'mailboxPort', String(port));
    return status();
  });

  app.delete('/api/settings/mailbox', async (req) => {
    requireRole(req, 'owner');
    for (const k of ['mailboxUser', 'mailboxPass', 'mailboxName', 'mailboxHost', 'mailboxPort']) setSetting(db, k, null);
    return status();
  });

  app.put('/api/settings/warranty', async (req) => {
    requireRole(req, 'owner');
    const roofSystem = String(((req.body ?? {}) as { roofSystem?: unknown }).roofSystem ?? '').trim();
    if (!(ROOF_SYSTEMS as readonly string[]).includes(roofSystem)) throw badRequest(`Pick one of: ${ROOF_SYSTEMS.join(', ')}.`);
    setSetting(db, 'warrantyRoofSystem', roofSystem);
    return status();
  });

  app.put('/api/settings/stage-emails', async (req) => {
    requireRole(req, 'owner');
    const b = (req.body ?? {}) as { stage?: unknown; templateId?: unknown; warranty?: unknown };
    const stage = AUTO_STAGES.find((s) => s === b.stage);
    if (!stage) throw badRequest('Pick a stage.');
    if ('warranty' in b) {
      const set = new Set(warrantyStages(ctx));
      if (b.warranty) set.add(stage);
      else set.delete(stage);
      setSetting(db, 'warrantyStages', JSON.stringify([...set]));
      if (!('templateId' in b)) return status();
    }
    const map = stageEmailMap(ctx);
    if (b.templateId === null || b.templateId === '' || b.templateId === undefined) delete map[stage];
    else {
      const id = Number(b.templateId);
      if (!db.select({ id: emailTemplates.id }).from(emailTemplates).where(eq(emailTemplates.id, id)).get()) throw badRequest('That email template no longer exists.');
      map[stage] = id;
    }
    setSetting(db, 'stageEmails', JSON.stringify(map));
    return status();
  });
}
