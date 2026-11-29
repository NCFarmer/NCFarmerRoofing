import type { FastifyInstance } from 'fastify';
import { asc, desc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { contacts, jobs, properties, stageChanges, users, type Job } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { formatAddress, loadJob } from '../lib/access';
import { moveStage } from '../lib/jobs';
import { userNames } from '../lib/contacts';
import { isStage } from './contacts';

const DATE_FIELDS = ['inspectionDate', 'dateOfLoss', 'adjusterMeetingDate', 'buildDate'] as const;
const TEXT_FIELDS = ['insuranceCompany', 'claimNumber', 'adjusterName', 'adjusterPhone'] as const;
const BOOL_FIELDS = ['acvReceived', 'depreciationReceived', 'paidInFull'] as const;

export function jobRoutes(app: FastifyInstance, { db }: Ctx) {
  // Board data: every job on a non-archived contact.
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
      .orderBy(asc(jobs.stageEnteredAt))
      .all();
    return rows
      .filter(({ contact }) => {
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
        homeownerName: `${contact.firstName} ${contact.lastName}`,
        address: formatAddress(property),
        assignedRepId: contact.assignedRepId,
        repName,
        stormTag: contact.stormTag,
        leadSource: contact.leadSource,
        canMove: can.editJob(me, contact),
        canUploadPhoto: can.uploadPhoto(me, contact),
      }));
  });

  app.get('/api/jobs/:id', async (req) => {
    const me = currentUser(req);
    const { job, property, contact } = loadJob(db, toId((req.params as { id: string }).id));
    const history = db.select().from(stageChanges).where(eq(stageChanges.jobId, job.id)).orderBy(desc(stageChanges.at), desc(stageChanges.id)).all();
    const names = userNames(db, [contact.assignedRepId, ...history.map((h) => h.userId)]);
    return {
      ...serializeJob(job),
      property: { id: property.id, street: property.street, city: property.city, state: property.state, zip: property.zip, address: formatAddress(property) },
      contact: {
        id: contact.id,
        firstName: contact.firstName,
        lastName: contact.lastName,
        phone: contact.phone,
        assignedRepId: contact.assignedRepId,
        assignedRepName: names.get(contact.assignedRepId) ?? '',
        archived: contact.archived,
      },
      history: history.map((h) => ({ id: h.id, fromStage: h.fromStage, toStage: h.toStage, at: h.at, userId: h.userId, userName: names.get(h.userId) ?? '' })),
      permissions: {
        edit: can.editJob(me, contact),
        uploadPhoto: can.uploadPhoto(me, contact),
        editPhoto: can.editPhoto(me, contact),
        manageDocuments: can.manageDocuments(me, contact),
        share: can.share(me, contact),
      },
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
    if ('crewUserIds' in b) {
      const ids = Array.isArray(b.crewUserIds) ? b.crewUserIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
      patch.crewUserIds = JSON.stringify([...new Set(ids)]);
    }
    const updated = db.update(jobs).set(patch).where(eq(jobs.id, job.id)).returning().get();
    return serializeJob(updated);
  });

  app.post('/api/jobs/:id/stage', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden('You can only move your own leads.');
    const stage = (req.body as { stage?: unknown })?.stage;
    if (!isStage(stage)) throw badRequest('Unknown stage');
    return serializeJob(moveStage(db, job, stage, me.id));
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

  app.post('/api/jobs/:id/reopen', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden();
    if (job.stage !== 'closed_no_damage') throw badRequest('Only "Closed: no damage" jobs can be reopened.');
    return serializeJob(moveStage(db, job, 'new_lead', me.id));
  });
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
