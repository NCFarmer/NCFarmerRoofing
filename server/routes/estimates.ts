import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, desc, eq, max } from 'drizzle-orm';
import type { Ctx } from '../context';
import { documents, estimates, notes, users, type Estimate } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, notFound, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { loadJob } from '../lib/access';
import { today } from '../lib/jobs';
import { contentDisposition } from '../lib/multipart';
import { formatPhone, money } from '../lib/invoicePdf';
import { estimatePdf, type EstimatePdfData } from '../lib/estimatePdf';
import { pushTo } from '../lib/push';
import { ESTIMATE_TEMPLATES, parseDescription, templateOf, type EstimateItem } from '../../shared/estimates';
import { companyInfo } from './settings';
import { saveDocument } from './documents';
import { logEmail, mailConfig, sendFromCrm, siteOrigin } from './email';

/*
 * Estimates (job page → Estimates). A rep starts one from a template (CertainTeed Landmark,
 * Landmark Pro, JD Metal standing seam), changes the line items and price as needed, and sends it:
 * the homeowner gets an email with a private link, reads it on their phone or computer, picks a
 * color, and signs with their finger or mouse. The rep's side is signed automatically.
 *
 * When the homeowner signs: the signed PDF (with a signature certificate page: name, email, time,
 * IP address, browser) is saved in the job's Files as a Signed agreement, both sides get a copy by
 * email, the rep and the owners get a phone notification, and the job gets a note. The job's stage
 * isn't changed (owner's decision).
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const longDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
};
const dayOf = (iso: string) => longDate(today(new Date(iso)));
export const signPath = (e: Pick<Estimate, 'token'>) => `/api/public/estimate/${e.token}`;

const itemsOf = (e: Estimate): EstimateItem[] => {
  try {
    const v = JSON.parse(e.items);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const totalOf = (items: EstimateItem[]) => items.reduce((s, i) => s + (i.amountCents ?? 0), 0);

/** The page frame for the homeowner's signing pages (estimates, work orders). */
export function signingShell(db: Ctx['db'], title: string, body: string, script = '') {
  const company = companyInfo(db);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
*{box-sizing:border-box}body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f1f5f9;color:#1e293b;margin:0;padding:16px}
main{max-width:44rem;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:20px}
h1{font-size:1.35rem;margin:0 0 4px}h2{font-size:1.05rem;margin:22px 0 8px}p{line-height:1.5;color:#334155}small,.muted{color:#64748b}
.item{border-top:1px solid #e2e8f0;padding:14px 0}.item h3{display:flex;justify-content:space-between;gap:12px;font-size:1rem;margin:0 0 8px}
.item p,.item li{font-size:.92rem;line-height:1.45}.item ul{padding-left:20px;margin:6px 0 10px}.callout{font-weight:700;text-decoration:underline}
.total{display:flex;justify-content:space-between;font-size:1.15rem;font-weight:700;border-top:2px solid #1e293b;padding-top:12px;margin-top:4px}
label{display:block;font-weight:600;font-size:.92rem;margin:14px 0 6px}input[type=text],select,textarea{width:100%;font:inherit;padding:10px;border:1px solid #cbd5e1;border-radius:10px;background:#fff}
canvas{width:100%;height:170px;border:2px dashed #94a3b8;border-radius:12px;touch-action:none;background:#fff;display:block}
.row{display:flex;justify-content:space-between;align-items:center;gap:8px}.check{display:flex;gap:10px;align-items:flex-start;font-weight:400;line-height:1.4}.check input{margin-top:3px;width:20px;height:20px;flex:none}
button{font:inherit;font-weight:700;border:0;border-radius:12px;padding:14px 18px;cursor:pointer}.primary{background:#28373e;color:#fff;width:100%;font-size:1.05rem;margin-top:16px}.link{background:none;color:#334155;text-decoration:underline;padding:4px}
.err{color:#b91c1c;font-weight:600}.pdf{display:inline-block;margin:6px 0 2px;font-weight:600;color:#28373e}
</style></head><body><main>
${company.logoUrl ? `<img src="${esc(company.logoUrl)}" alt="${esc(company.companyName)}" style="max-height:60px;margin-bottom:10px">` : ''}
${body}
<p><small>${esc(company.companyName)}${company.companyPhone ? ` · ${esc(formatPhone(company.companyPhone))}` : ''}${company.companyWebsite ? ` · ${esc(company.companyWebsite)}` : ''}</small></p>
</main>${script}</body></html>`;
}

export function estimateRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, storage } = ctx;

  const serialize = (e: Estimate) => {
    const items = itemsOf(e);
    const rep = e.repId ? db.select({ name: users.name }).from(users).where(eq(users.id, e.repId)).get() : null;
    const { signature: _sig, token: _t, ...rest } = e;
    return { ...rest, items, totalCents: totalOf(items), repName: rep?.name ?? null, templateName: templateOf(e.template)?.name ?? e.template, signPath: signPath(e) };
  };

  const scope = (req: FastifyRequest, id: number) => {
    const me = currentUser(req);
    const e = db.select().from(estimates).where(eq(estimates.id, id)).get();
    if (!e) throw notFound('Estimate not found');
    const job = loadJob(db, e.jobId);
    if (!can.editJob(me, job.contact)) throw forbidden('Only owners, office staff and the assigned rep can see estimates for this job.');
    return { me, e, ...job };
  };

  const pdfData = (e: Estimate, signed?: EstimatePdfData['signed']): EstimatePdfData => {
    const { contact, property } = loadJob(db, e.jobId);
    const t = templateOf(e.template) ?? ESTIMATE_TEMPLATES[0];
    const company = companyInfo(db);
    const rep = db.select().from(users).where(eq(users.id, e.repId ?? e.createdById)).get();
    const items = itemsOf(e);
    const dated = dayOf(e.sentAt ?? e.createdAt);
    return {
      number: e.number,
      template: t,
      title: e.title,
      preparedOn: dated,
      homeowner: {
        name: `${contact.firstName} ${contact.lastName}`.trim(),
        email: contact.email ?? '',
        phone: contact.phone ? formatPhone(contact.phone) : '',
        street: property.street,
        cityLine: [property.city, [property.state, property.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      },
      rep: { name: rep?.name ?? company.companyName, signedOn: dated },
      company: {
        name: company.companyName,
        address: company.companyAddress,
        phone: company.companyPhone ? formatPhone(company.companyPhone).replace(/^\((\d{3})\) (\d{3})-/, '$1-$2-') : '',
        website: company.companyWebsite,
        email: mailConfig(ctx)?.user ?? '',
      },
      items,
      totalCents: totalOf(items),
      notes: [e.color ? `Color: ${e.color}` : '', e.notes ?? ''].filter(Boolean).join('\n'),
      signed,
    };
  };

  const fileName = (e: Estimate, signed: boolean) => {
    const { property } = loadJob(db, e.jobId);
    return `${signed ? 'Signed ' : ''}Estimate ${e.number} - ${property.street || 'job'}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
  };

  const sendPdf = async (reply: FastifyReply, e: Estimate, download: boolean) => {
    let pdf: Buffer;
    if (e.status === 'signed' && e.signedDocumentId) {
      const doc = db.select().from(documents).where(eq(documents.id, e.signedDocumentId)).get();
      pdf = doc ? await storage.getBuffer(doc.fileKey) : await estimatePdf(pdfData(e));
    } else pdf = await estimatePdf(pdfData(e));
    reply.header('Content-Type', 'application/pdf');
    reply.header('Cache-Control', 'no-store');
    reply.header('Content-Disposition', contentDisposition(download ? 'attachment' : 'inline', fileName(e, e.status === 'signed')));
    return reply.send(pdf);
  };

  const note = (jobId: number, authorId: number, body: string) => db.insert(notes).values({ jobId, authorId, body }).run();
  const editable = (e: Estimate) => {
    if (e.status === 'signed') throw badRequest('This estimate is signed, so it can’t be changed. Make a new estimate instead.');
    if (e.status === 'void') throw badRequest('This estimate was voided.');
  };

  app.get('/api/estimate-templates', async (req) => {
    currentUser(req);
    return ESTIMATE_TEMPLATES.map((t) => ({ key: t.key, name: t.name, coverTitle: t.coverTitle, colors: t.colors }));
  });

  app.get('/api/jobs/:id/estimates', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can see estimates for this job.');
    return db.select().from(estimates).where(eq(estimates.jobId, job.id)).orderBy(desc(estimates.number)).all().map(serialize);
  });

  app.post('/api/jobs/:id/estimates', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can make estimates for this job.');
    const t = templateOf(String(((req.body ?? {}) as { template?: unknown }).template ?? ''));
    if (!t) throw badRequest('Pick a template.');
    const last = db.select({ n: max(estimates.number) }).from(estimates).get()?.n ?? 1000;
    const row = db
      .insert(estimates)
      .values({
        jobId: job.id,
        number: last + 1,
        template: t.key,
        title: t.coverTitle,
        items: JSON.stringify(t.items),
        repId: contact.assignedRepId,
        createdById: me.id,
        token: crypto.randomBytes(18).toString('base64url'),
      })
      .returning()
      .get();
    return serialize(row);
  });

  app.get('/api/estimates/:id', async (req) => serialize(scope(req, toId((req.params as { id: string }).id)).e));

  app.put('/api/estimates/:id', async (req) => {
    const { e } = scope(req, toId((req.params as { id: string }).id));
    editable(e);
    const b = (req.body ?? {}) as { title?: unknown; items?: unknown; notes?: unknown; color?: unknown };
    const title = String(b.title ?? e.title).trim().slice(0, 60);
    if (!title) throw badRequest('Give the estimate a title for its cover, like "Architectural Shingle Roof".');
    if (!Array.isArray(b.items) || b.items.length === 0) throw badRequest('Add at least one line item.');
    if (b.items.length > 30) throw badRequest('That’s a lot of line items: 30 at most.');
    const items: EstimateItem[] = b.items.map((raw, i) => {
      const it = (raw ?? {}) as { title?: unknown; description?: unknown; amount?: unknown };
      const itemTitle = String(it.title ?? '').trim().slice(0, 150);
      if (!itemTitle) throw badRequest(`Line item ${i + 1} needs a title.`);
      let amountCents: number | null = null;
      if (it.amount !== null && it.amount !== undefined && String(it.amount).trim() !== '') {
        const n = Number(String(it.amount).replace(/[$,\s]/g, ''));
        if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw badRequest(`Check the price of "${itemTitle}" (dollars, like 16,480 or 16480.00).`);
        amountCents = Math.round(n * 100);
      }
      return { title: itemTitle, description: String(it.description ?? '').slice(0, 8000), amountCents };
    });
    const notesText = String(b.notes ?? '').trim().slice(0, 1500) || null;
    const color = String(b.color ?? '').trim().slice(0, 80) || null;
    const row = db.update(estimates).set({ title, items: JSON.stringify(items), notes: notesText, color }).where(eq(estimates.id, e.id)).returning().get();
    return serialize(row);
  });

  app.delete('/api/estimates/:id', async (req) => {
    const { e } = scope(req, toId((req.params as { id: string }).id));
    if (e.status === 'signed') throw badRequest('A signed estimate can’t be deleted (its signed copy is in the job’s Files).');
    db.delete(estimates).where(eq(estimates.id, e.id)).run(); // its link stops working too
    return { ok: true };
  });

  app.post('/api/estimates/:id/void', async (req) => {
    const { e, me } = scope(req, toId((req.params as { id: string }).id));
    editable(e);
    const row = db.update(estimates).set({ status: 'void' }).where(eq(estimates.id, e.id)).returning().get();
    note(e.jobId, me.id, `Estimate #${e.number} voided: its signing link no longer works.`);
    return serialize(row);
  });

  app.get('/api/estimates/:id/pdf', async (req, reply) => {
    const { e } = scope(req, toId((req.params as { id: string }).id));
    return sendPdf(reply, e, (req.query as { download?: string }).download === '1');
  });

  const ready = (e: Estimate) => {
    editable(e);
    const items = itemsOf(e);
    if (!items.length) throw badRequest('Add at least one line item first.');
    if (totalOf(items) <= 0) throw badRequest('Put the price in before sending.');
  };

  // Emails the signing link from the company mailbox.
  app.post('/api/estimates/:id/send', async (req) => {
    const { e, me, contact } = scope(req, toId((req.params as { id: string }).id));
    ready(e);
    const b = (req.body ?? {}) as { to?: unknown; subject?: unknown; body?: unknown };
    const to = String(b.to ?? '').trim();
    if (!EMAIL_RE.test(to)) throw badRequest('Enter the homeowner’s email address.');
    const subject = String(b.subject ?? '').trim().slice(0, 200) || `Your estimate from ${companyInfo(db).companyName}`;
    const link = `${siteOrigin(req)}${signPath(e)}`;
    const body = String(b.body ?? '').trim();
    const text = body.includes('{{link}}') ? body.replaceAll('{{link}}', link) : `${body}\n\nReview and sign your estimate here:\n${link}`;
    await sendFromCrm(ctx, { to, subject, text, replyTo: me.email ?? undefined });
    const now = new Date().toISOString();
    const row = db.update(estimates).set({ status: 'sent', sentAt: e.sentAt ?? now, sentTo: to }).where(eq(estimates.id, e.id)).returning().get();
    logEmail(db, { contactId: contact.id, jobId: e.jobId, to, subject, body: text, via: 'crm', templateName: `Estimate #${e.number}`, sentById: me.id });
    note(e.jobId, me.id, `Estimate #${e.number} (${money(totalOf(itemsOf(e)))}) emailed to ${to} to sign.`);
    return serialize(row);
  });

  // For texting the link: marks it sent and gives the link.
  app.post('/api/estimates/:id/link', async (req) => {
    const { e, me } = scope(req, toId((req.params as { id: string }).id));
    ready(e);
    const row = e.status === 'draft' ? db.update(estimates).set({ status: 'sent', sentAt: new Date().toISOString() }).where(eq(estimates.id, e.id)).returning().get() : e;
    if (e.status === 'draft') note(e.jobId, me.id, `Estimate #${e.number} (${money(totalOf(itemsOf(e)))}) signing link copied to send to the homeowner.`);
    return { ...serialize(row), url: `${siteOrigin(req)}${signPath(e)}` };
  });

  /* ---------- The homeowner's side (no sign-in: the link is the key) ---------- */

  const byToken = (req: FastifyRequest) => db.select().from(estimates).where(eq(estimates.token, String((req.params as { token: string }).token))).get();

  app.get('/api/public/estimate/:token/pdf', async (req, reply) => {
    const e = byToken(req);
    if (!e || e.status === 'draft' || e.status === 'void') return reply.code(404).type('text/plain').send('This estimate is no longer available.');
    return sendPdf(reply, e, false);
  });

  app.get('/api/public/estimate/:token', async (req, reply) => {
    const e = byToken(req);
    reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex').type('text/html; charset=utf-8');
    if (!e || e.status === 'draft') return reply.code(404).send(shell('Estimate not found', `<p>This link isn’t working. Please contact us and we’ll send you a new one.</p>`));
    if (e.status === 'void') return reply.send(shell('This estimate was replaced', `<p>This estimate is no longer active. Please contact your NC Farmer Roofing rep for the latest one.</p>`));
    if (!e.viewedAt) {
      db.update(estimates).set({ viewedAt: new Date().toISOString() }).where(eq(estimates.id, e.id)).run();
      note(e.jobId, e.repId ?? e.createdById, `Estimate #${e.number} opened by the homeowner.`);
    }
    return reply.send(signPage(e));
  });

  app.post('/api/public/estimate/:token/sign', async (req) => {
    const e = byToken(req);
    if (!e || e.status === 'draft' || e.status === 'void') throw notFound('This estimate is no longer available.');
    if (e.status === 'signed') throw badRequest('This estimate is already signed. Thank you!');
    const b = (req.body ?? {}) as { name?: unknown; signature?: unknown; color?: unknown; notes?: unknown; agree?: unknown };
    const name = String(b.name ?? '').trim().slice(0, 120);
    if (name.length < 2) throw badRequest('Type your full name.');
    if (b.agree !== true) throw badRequest('Check the box to agree to sign electronically.');
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.signature ?? ''));
    const png = m ? Buffer.from(m[1], 'base64') : null;
    if (!png || png.length < 200 || png.length > 600_000 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw badRequest('Draw your signature in the box.');
    const t = templateOf(e.template);
    const color = String(b.color ?? '').trim();
    if (color && t && !t.colors.includes(color)) throw badRequest('Pick a color from the list.');
    const extra = String(b.notes ?? '').trim().slice(0, 1000);

    const { contact, property } = loadJob(db, e.jobId);
    const now = new Date();
    const ip = String(req.headers['x-forwarded-for'] ?? req.ip).split(',')[0].trim();
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300);
    const when = now.toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'long', timeZone: process.env.TZ || 'America/New_York' });
    const updated: Estimate = {
      ...e,
      color: color || e.color,
      notes: [e.notes, extra && `From the homeowner: ${extra}`].filter(Boolean).join('\n') || null,
    };
    const data = pdfData(updated);
    const pdf = await estimatePdf({
      ...data,
      signed: {
        name,
        signedOn: longDate(today(now)),
        signaturePng: png,
        certificate: [
          ['Estimate', `#${e.number} · ${money(data.totalCents)} · ${templateOf(e.template)?.name ?? e.template}`],
          ['Property', `${property.street}, ${data.homeowner.cityLine}`],
          ['Signed by', name],
          ['Sent to', e.sentTo ?? contact.email ?? 'Link sent by the rep'],
          ['Signed on', when],
          ['IP address', ip],
          ['Device', ua || 'Unknown'],
          ['Agreement', 'The signer checked: "I agree to sign this estimate electronically, and to its scope of work, price, and Terms and Conditions (including the Three-Day Right to Cancel and Binding Arbitration)."'],
          ['Company signature', `Signed automatically for ${data.company.name} by ${data.rep.name} on ${data.rep.signedOn}.`],
          ['Reference', crypto.createHash('sha256').update(`${e.token}:${e.id}:${now.toISOString()}`).digest('hex').slice(0, 16).toUpperCase()],
        ],
      },
    });
    const fname = fileName(e, true);
    const signer = e.repId ?? e.createdById;
    const doc = await saveDocument(ctx, e.jobId, 'signed_agreement', fname, 'application/pdf', pdf, signer);
    const row = db
      .update(estimates)
      .set({
        status: 'signed',
        signedAt: now.toISOString(),
        signedName: name,
        signedEmail: contact.email,
        signedIp: ip,
        signedUa: ua,
        signature: png.toString('base64'),
        signedDocumentId: doc.id,
        color: updated.color,
        notes: updated.notes,
      })
      .where(and(eq(estimates.id, e.id), eq(estimates.status, 'sent')))
      .returning()
      .get();
    if (!row) throw badRequest('This estimate is already signed. Thank you!');

    note(e.jobId, signer, `Estimate #${e.number} signed by ${name} (${money(data.totalCents)})${updated.color ? `. Color: ${updated.color}` : ''}${extra ? `\nHomeowner's note: ${extra}` : ''}\nThe signed copy is in Files.`);
    const owners = db.select({ id: users.id }).from(users).where(and(eq(users.role, 'owner'), eq(users.active, true))).all();
    for (const id of new Set([signer, ...owners.map((o) => o.id)]))
      void pushTo(db, id, { title: `Estimate signed: ${money(data.totalCents)}`, body: `${name} · ${property.street}`, url: `/jobs/${e.jobId}?tab=estimates`, tag: `estimate-${e.id}` }, (msg) => req.log.warn(msg));

    // Copies by email (when the company mailbox is connected); a failure here doesn't undo the signing.
    if (mailConfig(ctx)) {
      const attachments = [{ filename: fname, content: pdf, contentType: 'application/pdf' }];
      const rep = db.select().from(users).where(eq(users.id, signer)).get();
      const homeownerTo = (contact.email ?? e.sentTo ?? '').trim();
      if (EMAIL_RE.test(homeownerTo)) {
        const subject = `Your signed estimate from ${data.company.name}`;
        const text = `Hi ${contact.firstName},\n\nThank you for choosing ${data.company.name}! Attached is a copy of the estimate you signed on ${longDate(today(now))}, for your records.\n\n${rep?.name ?? 'Your rep'} will be in touch about the next steps. If you have any questions, just reply to this email${data.company.phone ? ` or call us at ${data.company.phone}` : ''}.\n\n${data.company.name}\n${data.company.website}`;
        try {
          await sendFromCrm(ctx, { to: homeownerTo, subject, text, replyTo: rep?.email ?? undefined, attachments });
          logEmail(db, { contactId: contact.id, jobId: e.jobId, to: homeownerTo, subject, body: text, via: 'auto', templateName: 'Signed estimate copy', attachment: fname, sentById: signer });
        } catch (err) {
          req.log.warn(err);
        }
      }
      if (rep?.email && EMAIL_RE.test(rep.email)) {
        try {
          await sendFromCrm(ctx, {
            to: rep.email,
            subject: `Signed: Estimate #${e.number} for ${name} (${money(data.totalCents)})`,
            text: `${name} signed estimate #${e.number} for ${property.street} (${money(data.totalCents)}).${updated.color ? `\nColor: ${updated.color}` : ''}${extra ? `\nHomeowner's note: ${extra}` : ''}\n\nThe signed copy is attached and saved in the job's Files.`,
            attachments,
          });
        } catch (err) {
          req.log.warn(err);
        }
      }
    }
    return { ok: true, pdfUrl: `${signPath(e)}/pdf` };
  });

  /* ---------- The signing page ---------- */

  const shell = (title: string, body: string, script = '') => signingShell(db, title, body, script);

  const descHtml = (s: string) => {
    const runs = (r: { text: string; bold: boolean }[]) => r.map((x) => (x.bold ? `<strong>${esc(x.text)}</strong>` : esc(x.text))).join('');
    let html = '';
    let inList = false;
    for (const b of parseDescription(s)) {
      if (b.kind === 'bullet' && !inList) {
        html += '<ul>';
        inList = true;
      }
      if (b.kind !== 'bullet' && inList) {
        html += '</ul>';
        inList = false;
      }
      html += b.kind === 'bullet' ? `<li>${runs(b.runs)}</li>` : b.kind === 'callout' ? `<p class="callout">${runs(b.runs)}</p>` : `<p>${runs(b.runs)}</p>`;
    }
    return html + (inList ? '</ul>' : '');
  };

  function signPage(e: Estimate) {
    const data = pdfData(e);
    const t = templateOf(e.template);
    const pdfLink = `<a class="pdf" href="${esc(signPath(e))}/pdf" target="_blank" rel="noopener">${e.status === 'signed' ? 'Open your signed copy (PDF)' : 'Open the full estimate with the Terms and Conditions (PDF)'}</a>`;
    const head = `<h1>${esc(data.title)} estimate</h1><p class="muted" style="margin:0">Estimate #${e.number} for ${esc(data.homeowner.name)} · ${esc(data.homeowner.street)}<br>Prepared by ${esc(data.rep.name)} on ${esc(data.preparedOn)}</p>`;
    if (e.status === 'signed')
      return shell('Estimate signed', `${head}<h2>Signed. Thank you!</h2><p>${esc(e.signedName ?? '')} signed this estimate on ${esc(dayOf(e.signedAt!))}. A copy was emailed to you.</p>${pdfLink}`);
    const items = data.items
      .map((i) => `<div class="item"><h3><span>${esc(i.title)}</span><span>${i.amountCents === null ? '' : esc(money(i.amountCents))}</span></h3>${descHtml(i.description)}</div>`)
      .join('');
    const colors = t?.colors.length
      ? `<label for="color">Color</label><select id="color"><option value="">${e.color ? '' : 'Choose a color (or talk it over with your rep)'}</option>${t.colors.map((c) => `<option${c === e.color ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>`
      : '';
    const body = `${head}
<p style="margin-top:12px">Please read your estimate, then sign at the bottom. ${pdfLink}</p>
${items}
<div class="total"><span>Total</span><span>${esc(money(data.totalCents))}</span></div>
${e.notes ? `<p><strong>Notes:</strong> ${esc(e.notes)}</p>` : ''}
<form id="f" novalidate>
<h2>Sign your estimate</h2>
${colors}
<label for="notes">Notes for us (optional)</label><textarea id="notes" rows="2" maxlength="1000"></textarea>
<label for="name">Your full name</label><input type="text" id="name" autocomplete="name" value="${esc(data.homeowner.name)}">
<div class="row"><label for="pad" style="margin-bottom:6px">Your signature (draw it with your finger or mouse)</label><button type="button" class="link" id="clear">Clear</button></div>
<canvas id="pad" aria-label="Signature box"></canvas>
<label class="check"><input type="checkbox" id="agree"> <span>I agree to sign this estimate electronically, and to its scope of work, price, and Terms and Conditions (including the Three-Day Right to Cancel and Binding Arbitration).</span></label>
<p class="err" id="err" role="alert"></p>
<button class="primary" id="sign" type="submit">Sign estimate</button>
</form>`;
    const script = `<script>
(function(){
var c=document.getElementById('pad'),x=c.getContext('2d'),drawn=false,last=null;
function size(){var r=c.getBoundingClientRect(),d=window.devicePixelRatio||1,img=drawn?c.toDataURL():null;c.width=r.width*d;c.height=r.height*d;x.setTransform(d,0,0,d,0,0);x.lineWidth=2.4;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#172a5c';if(img){var i=new Image();i.onload=function(){x.drawImage(i,0,0,r.width,r.height)};i.src=img}}
size();window.addEventListener('resize',size);
function pt(e){var r=c.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}}
c.addEventListener('pointerdown',function(e){c.setPointerCapture(e.pointerId);last=pt(e);x.beginPath();x.arc(last.x,last.y,1.1,0,6.3);x.fillStyle='#172a5c';x.fill();drawn=true});
c.addEventListener('pointermove',function(e){if(!last)return;var p=pt(e);x.beginPath();x.moveTo(last.x,last.y);x.lineTo(p.x,p.y);x.stroke();last=p;drawn=true});
['pointerup','pointercancel','pointerleave'].forEach(function(n){c.addEventListener(n,function(){last=null})});
document.getElementById('clear').onclick=function(){x.clearRect(0,0,c.width,c.height);drawn=false};
document.getElementById('f').onsubmit=function(ev){ev.preventDefault();var err=document.getElementById('err'),btn=document.getElementById('sign');err.textContent='';
var name=document.getElementById('name').value.trim();
if(name.length<2){err.textContent='Type your full name.';return}
if(!drawn){err.textContent='Draw your signature in the box.';return}
if(!document.getElementById('agree').checked){err.textContent='Check the box to agree to sign electronically.';return}
btn.disabled=true;btn.textContent='Signing…';
var col=document.getElementById('color');
fetch(location.pathname+'/sign',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name,signature:c.toDataURL('image/png'),color:col?col.value:'',notes:document.getElementById('notes').value,agree:true})})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
.then(function(r){if(!r.ok)throw new Error(r.j.message||'Something went wrong. Please try again.');location.reload()})
.catch(function(e){err.textContent=e.message;btn.disabled=false;btn.textContent='Sign estimate'})};
})();
</script>`;
    return shell(`Estimate #${e.number}`, body, script);
  }
}

