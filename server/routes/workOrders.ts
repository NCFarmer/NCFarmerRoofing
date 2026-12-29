import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { documents, jobs, notes, users, workOrders, type WorkOrder } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, notFound, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { loadJob } from '../lib/access';
import { today } from '../lib/jobs';
import { contentDisposition } from '../lib/multipart';
import { formatPhone } from '../lib/invoicePdf';
import { pushTo } from '../lib/push';
import { workOrderPdf, type WorkOrderPdfData } from '../lib/workOrderPdf';
import { WORK_ORDER_FIELDS, WORK_ORDER_SECTIONS, emptyWorkOrderFields, type WorkOrderFields } from '../../shared/workOrders';
import { companyInfo } from './settings';
import { saveDocument } from './documents';
import { signingShell } from './estimates';
import { logEmail, mailConfig, sendFromCrm, siteOrigin } from './email';

/*
 * Work Order Agreements (job page → Estimates → Work order). One click fills in the company's form
 * from the job (homeowner, address, phone, email, insurance company, claim #); the rep can change any
 * blank, then emails the link (a short fixed message) or opens it on their own phone for the homeowner
 * to sign there. The homeowner can fill in blanks that are still empty (like the policy #), types their
 * name and draws their signature. The rep's side is signed automatically.
 *
 * When signed: the PDF (with a signature certificate) is saved in Files as a Signed agreement, both
 * sides get a copy by email, the rep and the owners get a phone notification, the job gets a note, and
 * an empty insurance company or claim # on the job is filled in from the form.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const longDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
};
const dayOf = (iso: string) => longDate(today(new Date(iso)));
export const workOrderSignPath = (w: Pick<WorkOrder, 'token'>) => `/api/public/work-order/${w.token}`;

const fieldsOf = (w: WorkOrder): WorkOrderFields => {
  try {
    return { ...emptyWorkOrderFields(), ...(JSON.parse(w.fields) as Partial<WorkOrderFields>) };
  } catch {
    return emptyWorkOrderFields();
  }
};
const cleanFields = (raw: unknown, base: WorkOrderFields): WorkOrderFields => {
  const b = (raw ?? {}) as Record<string, unknown>;
  const out = { ...base };
  for (const { key } of WORK_ORDER_FIELDS) if (key in b) out[key] = String(b[key] ?? '').trim().slice(0, 150);
  return out;
};

export function workOrderRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, storage } = ctx;

  const serialize = (w: WorkOrder) => {
    const rep = w.repId ? db.select({ name: users.name }).from(users).where(eq(users.id, w.repId)).get() : null;
    const { token: _t, fields: _f, ...rest } = w;
    return { ...rest, fields: fieldsOf(w), repName: rep?.name ?? null, signPath: workOrderSignPath(w) };
  };

  const scope = (req: FastifyRequest, id: number) => {
    const me = currentUser(req);
    const w = db.select().from(workOrders).where(eq(workOrders.id, id)).get();
    if (!w) throw notFound('Work order not found');
    const job = loadJob(db, w.jobId);
    if (!can.editJob(me, job.contact)) throw forbidden('Only owners, office staff and the assigned rep can see work orders for this job.');
    return { me, w, ...job };
  };

  const company = () => {
    const c = companyInfo(db);
    const [street, ...rest] = c.companyAddress.split(',');
    return {
      name: c.companyName,
      street: street.trim(),
      cityZip: rest.join(',').trim(),
      phone: c.companyPhone ? formatPhone(c.companyPhone).replace(/^\((\d{3})\) (\d{3})-/, '$1-$2-') : '',
      website: c.companyWebsite,
    };
  };

  const pdfData = (w: WorkOrder, fields = fieldsOf(w)): WorkOrderPdfData => {
    const co = company();
    const rep = db.select().from(users).where(eq(users.id, w.repId ?? w.createdById)).get();
    return { fields, company: co, rep: { name: rep?.name ?? co.name, signedOn: dayOf(w.sentAt ?? w.createdAt) } };
  };

  const fileName = (w: WorkOrder, signed: boolean) => {
    const { property } = loadJob(db, w.jobId);
    return `${signed ? 'Signed ' : ''}Work Order - ${property.street || 'job'}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
  };

  const sendPdf = async (reply: FastifyReply, w: WorkOrder, download: boolean) => {
    let pdf: Buffer;
    const doc = w.status === 'signed' && w.signedDocumentId ? db.select().from(documents).where(eq(documents.id, w.signedDocumentId)).get() : null;
    if (doc) pdf = await storage.getBuffer(doc.fileKey);
    else pdf = await workOrderPdf(pdfData(w));
    reply.header('Content-Type', 'application/pdf').header('Cache-Control', 'no-store');
    reply.header('Content-Disposition', contentDisposition(download ? 'attachment' : 'inline', fileName(w, w.status === 'signed')));
    return reply.send(pdf);
  };

  const note = (jobId: number, authorId: number, body: string) => db.insert(notes).values({ jobId, authorId, body }).run();
  const editable = (w: WorkOrder) => {
    if (w.status === 'signed') throw badRequest('This work order is signed, so it can’t be changed.');
    if (w.status === 'void') throw badRequest('This work order was voided.');
  };

  app.get('/api/jobs/:id/work-orders', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can see work orders for this job.');
    return db.select().from(workOrders).where(eq(workOrders.jobId, job.id)).orderBy(desc(workOrders.id)).all().map(serialize);
  });

  // Filled in from the job. One open (not signed or voided) work order per job.
  app.post('/api/jobs/:id/work-orders', async (req) => {
    const me = currentUser(req);
    const { job, contact, property } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can make work orders for this job.');
    const open = db.select().from(workOrders).where(and(eq(workOrders.jobId, job.id), inArray(workOrders.status, ['draft', 'sent']))).get();
    if (open) throw badRequest('This job already has a work order waiting to be signed. Void it first to start a new one.');
    const fields: WorkOrderFields = {
      ownerName: `${contact.firstName} ${contact.lastName}`.trim(),
      insuranceCompany: job.insuranceCompany ?? '',
      address: [property.street, property.city, [property.state, property.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      phone: contact.phone ? formatPhone(contact.phone) : '',
      email: contact.email ?? '',
      policyNumber: '',
      claimNumber: job.claimNumber ?? '',
    };
    const row = db
      .insert(workOrders)
      .values({ jobId: job.id, fields: JSON.stringify(fields), repId: contact.assignedRepId, createdById: me.id, token: crypto.randomBytes(18).toString('base64url') })
      .returning()
      .get();
    return serialize(row);
  });

  app.put('/api/work-orders/:id', async (req) => {
    const { w } = scope(req, toId((req.params as { id: string }).id));
    editable(w);
    const fields = cleanFields((req.body as { fields?: unknown } | undefined)?.fields, fieldsOf(w));
    return serialize(db.update(workOrders).set({ fields: JSON.stringify(fields) }).where(eq(workOrders.id, w.id)).returning().get());
  });

  app.post('/api/work-orders/:id/void', async (req) => {
    const { w, me } = scope(req, toId((req.params as { id: string }).id));
    editable(w);
    const row = db.update(workOrders).set({ status: 'void' }).where(eq(workOrders.id, w.id)).returning().get();
    if (w.status === 'sent') note(w.jobId, me.id, 'Work order voided: its signing link no longer works.');
    return serialize(row);
  });

  app.get('/api/work-orders/:id/pdf', async (req, reply) => {
    const { w } = scope(req, toId((req.params as { id: string }).id));
    return sendPdf(reply, w, (req.query as { download?: string }).download === '1');
  });

  // Nothing on the form is required: blanks the job doesn't have are left blank (owner's decision).
  const ready = editable;

  // A short, fixed email with the signing link.
  app.post('/api/work-orders/:id/send', async (req) => {
    const { w, me, contact } = scope(req, toId((req.params as { id: string }).id));
    ready(w);
    const to = String((req.body as { to?: unknown } | undefined)?.to ?? '').trim();
    if (!EMAIL_RE.test(to)) throw badRequest('Enter the homeowner’s email address.');
    const co = company();
    const subject = `Your work order agreement from ${co.name.replace(/ LLC$/, '')}`;
    const link = `${siteOrigin(req)}${workOrderSignPath(w)}`;
    const text = `Hi ${contact.firstName},\n\nHere is your work order agreement. Please review and sign it here:\n${link}\n\nThank you,\n${me.name}\n${co.name.replace(/ LLC$/, '')}${co.phone ? `\n${co.phone}` : ''}`;
    await sendFromCrm(ctx, { to, subject, text, replyTo: me.email ?? undefined });
    const row = db.update(workOrders).set({ status: 'sent', sentAt: w.sentAt ?? new Date().toISOString(), sentTo: to }).where(eq(workOrders.id, w.id)).returning().get();
    logEmail(db, { contactId: contact.id, jobId: w.jobId, to, subject, body: text, via: 'crm', templateName: 'Work order', sentById: me.id });
    note(w.jobId, me.id, `Work order emailed to ${to} to sign.`);
    return serialize(row);
  });

  // For texting the link, or opening it on this device for the homeowner to sign in person.
  app.post('/api/work-orders/:id/link', async (req) => {
    const { w, me } = scope(req, toId((req.params as { id: string }).id));
    ready(w);
    const row = w.status === 'draft' ? db.update(workOrders).set({ status: 'sent', sentAt: new Date().toISOString() }).where(eq(workOrders.id, w.id)).returning().get() : w;
    if (w.status === 'draft') note(w.jobId, me.id, 'Work order ready to sign (link opened or copied).');
    return { ...serialize(row), url: `${siteOrigin(req)}${workOrderSignPath(w)}` };
  });

  /* ---------- The homeowner's side (no sign-in: the link is the key) ---------- */

  const byToken = (req: FastifyRequest) => db.select().from(workOrders).where(eq(workOrders.token, String((req.params as { token: string }).token))).get();
  const shell = (title: string, body: string, script = '') => signingShell(db, title, body, script);

  app.get('/api/public/work-order/:token/pdf', async (req, reply) => {
    const w = byToken(req);
    if (!w || w.status === 'draft' || w.status === 'void') return reply.code(404).type('text/plain').send('This work order is no longer available.');
    return sendPdf(reply, w, false);
  });

  app.get('/api/public/work-order/:token', async (req, reply) => {
    const w = byToken(req);
    reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex').type('text/html; charset=utf-8');
    if (!w || w.status === 'draft') return reply.code(404).send(shell('Work order not found', `<p>This link isn’t working. Please contact us and we’ll send you a new one.</p>`));
    if (w.status === 'void') return reply.send(shell('This work order was replaced', `<p>This work order is no longer active. Please contact your NC Farmer Roofing rep.</p>`));
    if (!w.viewedAt) db.update(workOrders).set({ viewedAt: new Date().toISOString() }).where(eq(workOrders.id, w.id)).run();
    return reply.send(signPage(w));
  });

  app.post('/api/public/work-order/:token/sign', async (req) => {
    const w = byToken(req);
    if (!w || w.status === 'draft' || w.status === 'void') throw notFound('This work order is no longer available.');
    if (w.status === 'signed') throw badRequest('This work order is already signed. Thank you!');
    const b = (req.body ?? {}) as { name?: unknown; signature?: unknown; agree?: unknown; fields?: unknown };
    const name = String(b.name ?? '').trim().slice(0, 120);
    if (name.length < 2) throw badRequest('Type your full name.');
    if (b.agree !== true) throw badRequest('Check the box to agree to sign electronically.');
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.signature ?? ''));
    const png = m ? Buffer.from(m[1], 'base64') : null;
    if (!png || png.length < 200 || png.length > 600_000 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw badRequest('Draw your signature in the box.');

    // The homeowner can only fill in blanks the rep left empty.
    const before = fieldsOf(w);
    const given = cleanFields(b.fields, emptyWorkOrderFields());
    const fields = { ...before };
    const filled: string[] = [];
    for (const { key, label } of WORK_ORDER_FIELDS)
      if (!before[key] && given[key]) {
        fields[key] = given[key];
        filled.push(`${label}: ${given[key]}`);
      }

    const { contact, property, job } = loadJob(db, w.jobId);
    const now = new Date();
    const ip = String(req.headers['x-forwarded-for'] ?? req.ip).split(',')[0].trim();
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300);
    const when = now.toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'long', timeZone: process.env.TZ || 'America/New_York' });
    const data = pdfData(w, fields);
    const pdf = await workOrderPdf({
      ...data,
      signed: {
        name,
        signedOn: longDate(today(now)),
        signaturePng: png,
        certificate: [
          ['Document', 'Work Order Agreement Form'],
          ['Property', fields.address || property.street],
          ['Signed by', name],
          ['Sent to', w.sentTo ?? 'Signed on the rep’s device or by a texted link'],
          ['Signed on', when],
          ['IP address', ip],
          ['Device', ua || 'Unknown'],
          ['Agreement', 'The signer checked: "I agree to sign this Work Order Agreement electronically."'],
          ['Company signature', `Signed automatically for ${data.company.name} by ${data.rep.name} on ${data.rep.signedOn}.`],
          ['Reference', crypto.createHash('sha256').update(`${w.token}:${w.id}:${now.toISOString()}`).digest('hex').slice(0, 16).toUpperCase()],
        ],
      },
    });
    const fname = fileName(w, true);
    const signer = w.repId ?? w.createdById;
    const doc = await saveDocument(ctx, w.jobId, 'signed_agreement', fname, 'application/pdf', pdf, signer);
    const row = db
      .update(workOrders)
      .set({ status: 'signed', signedAt: now.toISOString(), signedName: name, signedIp: ip, signedUa: ua, signedDocumentId: doc.id, fields: JSON.stringify(fields) })
      .where(and(eq(workOrders.id, w.id), eq(workOrders.status, 'sent')))
      .returning()
      .get();
    if (!row) throw badRequest('This work order is already signed. Thank you!');

    // Empty insurance details on the job are filled in from the form.
    const jobFill: Partial<typeof jobs.$inferInsert> = {};
    if (!job.insuranceCompany && fields.insuranceCompany) jobFill.insuranceCompany = fields.insuranceCompany;
    if (!job.claimNumber && fields.claimNumber) jobFill.claimNumber = fields.claimNumber;
    if (Object.keys(jobFill).length) db.update(jobs).set(jobFill).where(eq(jobs.id, job.id)).run();

    note(w.jobId, signer, `Work order signed by ${name}.${filled.length ? `\nFilled in by the homeowner: ${filled.join('; ')}` : ''}\nThe signed copy is in Files.`);
    const owners = db.select({ id: users.id }).from(users).where(and(eq(users.role, 'owner'), eq(users.active, true))).all();
    for (const id of new Set([signer, ...owners.map((o) => o.id)]))
      void pushTo(db, id, { title: 'Work order signed', body: `${name} · ${property.street}`, url: `/jobs/${w.jobId}?tab=estimates`, tag: `work-order-${w.id}` }, (msg) => req.log.warn(msg));

    if (mailConfig(ctx)) {
      const attachments = [{ filename: fname, content: pdf, contentType: 'application/pdf' }];
      const rep = db.select().from(users).where(eq(users.id, signer)).get();
      const homeownerTo = (fields.email || contact.email || w.sentTo || '').trim();
      const co = data.company.name.replace(/ LLC$/, '');
      if (EMAIL_RE.test(homeownerTo)) {
        const subject = `Your signed work order from ${co}`;
        const text = `Hi ${contact.firstName},\n\nThank you! Attached is a copy of the work order agreement you signed on ${longDate(today(now))}, for your records.\n\n${rep?.name ?? 'Your rep'}\n${co}${data.company.phone ? `\n${data.company.phone}` : ''}`;
        try {
          await sendFromCrm(ctx, { to: homeownerTo, subject, text, replyTo: rep?.email ?? undefined, attachments });
          logEmail(db, { contactId: contact.id, jobId: w.jobId, to: homeownerTo, subject, body: text, via: 'auto', templateName: 'Signed work order copy', attachment: fname, sentById: signer });
        } catch (err) {
          req.log.warn(err);
        }
      }
      if (rep?.email && EMAIL_RE.test(rep.email)) {
        try {
          await sendFromCrm(ctx, { to: rep.email, subject: `Signed: work order for ${name}`, text: `${name} signed the work order for ${property.street}. The signed copy is attached and saved in the job's Files.`, attachments });
        } catch (err) {
          req.log.warn(err);
        }
      }
    }
    return { ok: true };
  });

  function signPage(w: WorkOrder) {
    const f = fieldsOf(w);
    const pdfLink = `<a class="pdf" href="${esc(workOrderSignPath(w))}/pdf" target="_blank" rel="noopener">${w.status === 'signed' ? 'Open your signed copy (PDF)' : 'Open the form (PDF)'}</a>`;
    const head = `<h1>Work Order Agreement</h1><p class="muted" style="margin:0">${esc([f.ownerName, f.address].filter(Boolean).join(' · '))}</p>`;
    if (w.status === 'signed') return shell('Work order signed', `${head}<h2>Signed. Thank you!</h2><p>${esc(w.signedName ?? '')} signed this work order on ${esc(dayOf(w.signedAt!))}.</p>${pdfLink}`);
    const rows = WORK_ORDER_FIELDS.map(({ key, label }) =>
      f[key]
        ? `<div class="item" style="padding:8px 0"><small>${esc(label)}</small><br><strong>${esc(f[key])}</strong></div>`
        : `<label for="f-${key}">${esc(label)} <small>(optional)</small></label><input type="text" id="f-${key}" data-field="${key}" maxlength="150">`,
    ).join('');
    const runs = (r: { text: string; bold?: boolean; underline?: boolean }[]) => r.map((x) => (x.bold ? `<strong${x.underline ? ' style="text-decoration:underline"' : ''}>${esc(x.text)}</strong>` : esc(x.text))).join('');
    const sections = WORK_ORDER_SECTIONS.map((s, i) => `<div class="item"><h3><span>${i + 1}. ${esc(s.title)}</span></h3><p>${runs(s.body)}</p></div>`).join('');
    const body = `${head}
<p style="margin-top:12px">Please read the agreement, then sign at the bottom. ${pdfLink}</p>
<h2>Your details</h2>
${rows}
<h2>Agreement</h2>
${sections}
<form id="f" novalidate>
<h2>Sign the work order</h2>
<label for="name">Your full name</label><input type="text" id="name" autocomplete="name" value="${esc(f.ownerName)}">
<div class="row"><label for="pad" style="margin-bottom:6px">Your signature (draw it with your finger or mouse)</label><button type="button" class="link" id="clear">Clear</button></div>
<canvas id="pad" aria-label="Signature box"></canvas>
<label class="check"><input type="checkbox" id="agree"> <span>I agree to sign this Work Order Agreement electronically.</span></label>
<p class="err" id="err" role="alert"></p>
<button class="primary" id="sign" type="submit">Sign work order</button>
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
var fields={};document.querySelectorAll('[data-field]').forEach(function(i){fields[i.getAttribute('data-field')]=i.value});
btn.disabled=true;btn.textContent='Signing…';
fetch(location.pathname+'/sign',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name,signature:c.toDataURL('image/png'),fields:fields,agree:true})})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
.then(function(r){if(!r.ok)throw new Error(r.j.message||'Something went wrong. Please try again.');location.reload()})
.catch(function(e){err.textContent=e.message;btn.disabled=false;btn.textContent='Sign work order'})};
})();
</script>`;
    return shell('Work Order Agreement', body, script);
  }
}
