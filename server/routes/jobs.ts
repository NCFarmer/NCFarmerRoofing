import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { contacts, documents, issues, jobs, notes, photos, properties, stageChanges, users, type Job } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, toId } from '../lib/http';
import { deletePhoto } from '../lib/photos';
import { can } from '../lib/permissions';
import { formatAddress, loadJob } from '../lib/access';
import { moveStage, today } from '../lib/jobs';
import { userNames } from '../lib/contacts';
import { isStage } from './contacts';
import { CREW_STAGES, SOLD_STAGES } from '../../shared/constants';
import { crewIds, isCrewBuild } from '../lib/crew';

const DATE_FIELDS = ['inspectionDate', 'dateOfLoss', 'adjusterMeetingDate', 'buildDate'] as const;
const TEXT_FIELDS = ['insuranceCompany', 'claimNumber', 'adjusterName', 'adjusterPhone', 'roofSystem'] as const;
const BOOL_FIELDS = ['acvReceived', 'depreciationReceived', 'paidInFull'] as const;

export function jobRoutes(app: FastifyInstance, { db, storage }: Ctx) {
  // Board data: every job on a non-archived contact. Sales reps get only the jobs assigned to them.
  app.get('/api/jobs', async (req) => {
    const me = currentUser(req);
    const q = req.query as { rep?: string; storm?: string; source?: string };
    const rows = db
      .select({ job: jobs, property: properties, contact: contacts, repName: users.name })
      .from(jobs)
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .innerJoin(contacts, eq(properties.contactId, contacts.id))
      .innerJoin(users, eq(contacts.assignedRepId, users.id))
      .where(eq(contacts.archived, false))
      // Newest in each stage first: the job moved into a stage most recently is at the top of its column.
      .orderBy(desc(jobs.stageEnteredAt), desc(jobs.id))
      .all();
    const open = new Map<number, number>();
    for (const i of db.select({ jobId: issues.jobId }).from(issues).where(eq(issues.status, 'open')).all()) open.set(i.jobId, (open.get(i.jobId) ?? 0) + 1);
    return rows
      .filter(({ contact }) => {
        if (me.role === 'rep' && contact.assignedRepId !== me.id) return false;
        if (q.rep && String(contact.assignedRepId) !== q.rep) return false;
        if (q.storm && (contact.stormTag ?? '') !== q.storm) return false;
        if (q.source && contact.leadSource !== q.source) return false;
        return true;
      })
      .map(({ job, property, contact, repName }) => ({
        id: job.id,
        stage: job.stage,
        stageEnteredAt: job.stageEnteredAt,
        deniedAction: job.deniedAction,
        contactId: contact.id,
        homeownerName: `${contact.firstName} ${contact.lastName}`.trim(),
        address: formatAddress(property),
        assignedRepId: contact.assignedRepId,
        repName,
        stormTag: contact.stormTag,
        leadSource: contact.leadSource,
        canMove: can.editJob(me, contact),
        canUploadPhoto: can.uploadPhoto(me, contact),
        jobType: job.jobType,
        totalValueCents: job.totalValueCents,
        // How many jobs this homeowner has, so cards can say which one this is.
        contactJobCount: rows.filter((r) => r.contact.id === contact.id).length,
        openIssues: open.get(job.id) ?? 0,
      }));
  });

  app.get('/api/jobs/:id', async (req) => {
    const me = currentUser(req);
    const { job, property, contact } = loadJob(db, toId((req.params as { id: string }).id));
    const history = db.select().from(stageChanges).where(eq(stageChanges.jobId, job.id)).orderBy(desc(stageChanges.at), desc(stageChanges.id)).all();
    const names = userNames(db, [contact.assignedRepId, ...history.map((h) => h.userId), ...crewIds(job)]);
    const crew = me.role === 'crew';
    return {
      // Crew get the build details only: no insurance, claim or money fields.
      ...(crew ? crewView(job) : serializeJob(job)),
      crewBuild: crew && isCrewBuild(job, me.id),
      crewNames: crewIds(job).map((u) => names.get(u) ?? '').filter(Boolean),
      property: { id: property.id, street: property.street, city: property.city, state: property.state, zip: property.zip, address: formatAddress(property) },
      contact: {
        id: contact.id,
        firstName: contact.firstName,
        lastName: contact.lastName,
        phone: contact.phone,
        email: crew ? null : contact.email,
        assignedRepId: contact.assignedRepId,
        assignedRepName: names.get(contact.assignedRepId) ?? '',
        archived: contact.archived,
      },
      history: (crew ? [] : history).map((h) => ({ id: h.id, fromStage: h.fromStage, toStage: h.toStage, at: h.at, userId: h.userId, userName: names.get(h.userId) ?? '' })),
      permissions: {
        edit: can.editJob(me, contact),
        uploadPhoto: can.uploadPhoto(me, contact),
        editPhoto: can.editPhoto(me, contact),
        manageDocuments: can.manageDocuments(me, contact),
        share: can.share(me, contact),
        delete: can.editJob(me, contact),
        invoices: can.editJob(me, contact),
      },
      // Other jobs for the same homeowner (a job can only be deleted when there is another).
      contactJobCount: db
        .select({ id: jobs.id })
        .from(jobs)
        .innerJoin(properties, eq(jobs.propertyId, properties.id))
        .where(eq(properties.contactId, contact.id))
        .all().length,
    };
  });

  app.put('/api/jobs/:id', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const patch: Partial<Job> = {};
    for (const f of DATE_FIELDS) {
      if (!(f in b)) continue;
      const v = b[f];
      if (v === null || v === '') patch[f] = null;
      else if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) patch[f] = v.slice(0, 40);
      else throw badRequest(`Invalid date for ${f}`);
    }
    for (const f of TEXT_FIELDS) {
      if (!(f in b)) continue;
      const v = b[f];
      patch[f] = v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim().slice(0, 200);
    }
    for (const f of BOOL_FIELDS) if (f in b) patch[f] = Boolean(b[f]);
    if ('claimDecision' in b) {
      const v = b.claimDecision;
      if (v === null || v === '') patch.claimDecision = null;
      else if (v === 'approved' || v === 'denied') patch.claimDecision = v;
      else throw badRequest('Invalid claim decision');
    }
    if ('jobType' in b) {
      if (b.jobType !== 'insurance' && b.jobType !== 'retail') throw badRequest('Job type must be insurance or retail');
      patch.jobType = b.jobType;
    }
    if ('totalValue' in b) {
      // Dollars from the form ("12,500.50" or 12500.5); stored as whole cents.
      const raw = b.totalValue;
      if (raw === null || raw === '') patch.totalValueCents = null;
      else {
        const n = Number(String(raw).replace(/[$,\s]/g, ''));
        if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw badRequest('Enter the total job value in dollars, like 14500 or 14,500.00');
        patch.totalValueCents = Math.round(n * 100);
      }
    }
    if ('paidAt' in b) {
      const v = b.paidAt;
      if (v === null || v === '') patch.paidAt = null;
      else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))) patch.paidAt = v;
      else throw badRequest('Invalid paid date');
    }
    // Paid date follows the Paid in full box: set to today when ticked without a date, cleared when unticked.
    const paid = patch.paidInFull ?? job.paidInFull;
    const paidAt = 'paidAt' in patch ? patch.paidAt : job.paidAt;
    if (!paid) patch.paidAt = null;
    else if (!paidAt) patch.paidAt = today();
    if ('soldAt' in b) {
      const v = b.soldAt;
      if (v === null || v === '') patch.soldAt = null;
      else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))) patch.soldAt = v;
      else throw badRequest('Invalid deposit date');
    }
    // A job ticked Paid in full with no deposit date counts on its paid date.
    if (paid && !('soldAt' in patch ? patch.soldAt : job.soldAt)) patch.soldAt = patch.paidAt ?? paidAt ?? today();
    // Unticking Paid in full on a job that never reached Job scheduled takes back the date that tick filled in.
    const soldNow = 'soldAt' in patch ? patch.soldAt : job.soldAt;
    if (!paid && job.paidInFull && soldNow === job.soldAt && !(SOLD_STAGES as readonly string[]).includes(job.stage)) patch.soldAt = null;
    if ('crewUserIds' in b) {
      const ids = Array.isArray(b.crewUserIds) ? b.crewUserIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
      patch.crewUserIds = JSON.stringify([...new Set(ids)]);
    }
    const updated = db.update(jobs).set(patch).where(eq(jobs.id, job.id)).returning().get();
    // Keep a record on the job of who the crew is (and every change to it).
    const before = crewIds(job);
    const after = crewIds(updated);
    if (before.length !== after.length || before.some((x) => !after.includes(x))) {
      const n = userNames(db, after);
      const list = after.map((u) => n.get(u) ?? '').filter(Boolean).join(', ');
      db.insert(notes).values({ jobId: job.id, authorId: me.id, body: list ? `Crew: ${list}.` : 'Crew removed from this job.' }).run();
    }
    return serializeJob(updated);
  });

  app.post('/api/jobs/:id/stage', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    const stage = (req.body as { stage?: unknown })?.stage;
    if (!isStage(stage)) throw badRequest('Unknown stage');
    // Crew can only mark their builds complete (or take that back): Job scheduled ⇄ Build complete.
    const crewMove = me.role === 'crew' && isCrewBuild(job, me.id) && CREW_STAGES.includes(stage);
    if (!crewMove && !can.editJob(me, contact)) throw forbidden(me.role === 'crew' ? 'Crew can only move a build between Job scheduled and Build complete.' : 'You can only move your own leads.');
    const moved = moveStage(db, job, stage, me.id);
    return me.role === 'crew' ? crewView(moved) : serializeJob(moved);
  });

  // Actions shown on Denied jobs (spec 5.2).
  app.post('/api/jobs/:id/denied-action', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden();
    if (job.stage !== 'denied') throw badRequest('This job is not in Denied.');
    const action = (req.body as { action?: string })?.action;
    if (action === 're-inspection') return serializeJob(moveStage(db, job, 'adjuster_meeting_scheduled', me.id, { deniedAction: 're-inspection' }));
    if (action === 'appeal') return serializeJob(moveStage(db, job, 'denied', me.id, { deniedAction: 'appeal' }));
    if (action === 'lost') return serializeJob(moveStage(db, job, 'closed_lost', me.id, { deniedAction: 'lost' }));
    throw badRequest('Unknown action');
  });

  // Removes a job created by mistake, with its photos, files and history. A homeowner's last job can't be
  // deleted (archive the contact instead), so a contact never ends up with nothing on the board.
  app.delete('/api/jobs/:id', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden();
    const siblings = db
      .select({ id: jobs.id })
      .from(jobs)
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .where(eq(properties.contactId, contact.id))
      .all();
    if (siblings.length <= 1) throw badRequest("This is the homeowner's only job. Archive the contact instead.");
    for (const p of db.select().from(photos).where(eq(photos.jobId, job.id)).all()) await deletePhoto(db, storage, p);
    const docs = db.select().from(documents).where(eq(documents.jobId, job.id)).all();
    db.delete(jobs).where(eq(jobs.id, job.id)).run();
    for (const d of docs) await storage.delete(d.fileKey);
    return { ok: true, contactId: contact.id };
  });

  app.post('/api/jobs/:id/reopen', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden();
    if (job.stage !== 'closed_no_damage') throw badRequest('Only "Closed: no damage" jobs can be reopened.');
    return serializeJob(moveStage(db, job, 'new_lead', me.id));
  });
}

const CREW_HIDDEN = [
  'insuranceCompany',
  'claimNumber',
  'dateOfLoss',
  'adjusterName',
  'adjusterPhone',
  'adjusterMeetingDate',
  'claimDecision',
  'deniedAction',
  'acvReceived',
  'depreciationReceived',
  'paidInFull',
  'totalValueCents',
  'paidAt',
  'soldAt',
  'inspectionDate',
] as const;

function crewView(job: Job) {
  const out: Record<string, unknown> = serializeJob(job);
  for (const k of CREW_HIDDEN) out[k] = null;
  return out as ReturnType<typeof serializeJob>;
}

export function serializeJob(job: Job) {
  let crew: number[] = [];
  try {
    crew = JSON.parse(job.crewUserIds);
  } catch {
    crew = [];
  }
  return { ...job, crewUserIds: crew };
}
