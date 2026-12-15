import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { contacts, issues, jobs, notes, properties, users, type Issue, type Job, type User } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, notFound, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { formatAddress, loadJob } from '../lib/access';
import { pushTo } from '../lib/push';
import { crewIds, crewIssueFilter, isCrewBuild } from '../lib/crew';
import { userNames } from '../lib/contacts';
import { CREW_STAGES, ISSUE_KINDS, ISSUE_KIND_LABELS, type IssueKind } from '../../shared/constants';

/*
 * The crew's two tabs: Builds (jobs to build, and the ones they marked complete lately) and
 * Needs attention (leaks, installation errors and other problems to go back and fix).
 * Owners, office staff and the job's rep report problems; crew mark them fixed.
 */

/** Builds marked complete within this many days still show under "Completed". */
const RECENT_DAYS = 30;

const isKind = (v: unknown): v is IssueKind => typeof v === 'string' && (ISSUE_KINDS as readonly string[]).includes(v);

function serializeIssues(db: DB, rows: Issue[]) {
  if (!rows.length) return [];
  const names = userNames(db, rows.flatMap((r) => [r.createdById, r.assignedToId ?? 0, r.fixedById ?? 0]).filter(Boolean));
  const jobRows = db
    .select({ job: jobs, property: properties, contact: contacts })
    .from(jobs)
    .innerJoin(properties, eq(jobs.propertyId, properties.id))
    .innerJoin(contacts, eq(properties.contactId, contacts.id))
    .where(
      inArray(
        jobs.id,
        rows.map((r) => r.jobId),
      ),
    )
    .all();
  const byJob = new Map(jobRows.map((r) => [r.job.id, r]));
  return rows.map((r) => {
    const j = byJob.get(r.jobId);
    return {
      id: r.id,
      jobId: r.jobId,
      kind: r.kind,
      kindLabel: ISSUE_KIND_LABELS[r.kind],
      description: r.description,
      status: r.status,
      assignedToId: r.assignedToId,
      assignedToName: r.assignedToId ? (names.get(r.assignedToId) ?? '') : null,
      createdById: r.createdById,
      createdByName: names.get(r.createdById) ?? '',
      createdAt: r.createdAt,
      fixedAt: r.fixedAt,
      fixedByName: r.fixedById ? (names.get(r.fixedById) ?? '') : null,
      fixNote: r.fixNote,
      homeownerName: j ? `${j.contact.firstName} ${j.contact.lastName}`.trim() : '',
      phone: j?.contact.phone ?? '',
      address: j ? formatAddress(j.property) : '',
    };
  });
}

/** Phones to tell about a problem: the crew member it's for (or every active crew login), else nobody. */
function crewToTell(db: DB, issue: Issue) {
  if (issue.assignedToId) return [issue.assignedToId];
  return db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'crew'), eq(users.active, true)))
    .all()
    .map((u) => u.id);
}

function officeToTell(db: DB, issue: Issue, repId: number) {
  const owners = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'owner'), eq(users.active, true)))
    .all();
  return [...new Set([repId, issue.createdById, ...owners.map((o) => o.id)])];
}

export function crewRoutes(app: FastifyInstance, { db }: Ctx) {
  const tell = (ids: number[], msg: Parameters<typeof pushTo>[2], req: FastifyRequest, skip: number) => {
    for (const id of ids) if (id !== skip) void pushTo(db, id, msg, (m) => req.log.warn(m));
  };

  // ---- Builds (crew) ----
  app.get('/api/crew/builds', async (req) => {
    const me = currentUser(req);
    if (me.role !== 'crew') throw forbidden();
    const rows = db
      .select({ job: jobs, property: properties, contact: contacts })
      .from(jobs)
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .innerJoin(contacts, eq(properties.contactId, contacts.id))
      .where(and(eq(contacts.archived, false), inArray(jobs.stage, [...CREW_STAGES])))
      .all()
      .filter((r) => isCrewBuild(r.job, me.id));
    const since = Date.now() - RECENT_DAYS * 86_400_000;
    const card = (r: (typeof rows)[number]) => ({
      id: r.job.id,
      stage: r.job.stage,
      buildDate: r.job.buildDate,
      stageEnteredAt: r.job.stageEnteredAt,
      homeownerName: `${r.contact.firstName} ${r.contact.lastName}`.trim(),
      phone: r.contact.phone,
      address: formatAddress(r.property),
    });
    // To build: soonest build date first (no date yet at the end).
    const toBuild = rows
      .filter((r) => r.job.stage === 'job_scheduled')
      .sort((a, b) => (a.job.buildDate ?? '9999').localeCompare(b.job.buildDate ?? '9999') || a.job.id - b.job.id)
      .map(card);
    const completed = rows
      .filter((r) => r.job.stage === 'build_complete' && Date.parse(r.job.stageEnteredAt) >= since)
      .sort((a, b) => b.job.stageEnteredAt.localeCompare(a.job.stageEnteredAt))
      .map(card);
    return { toBuild, completed };
  });

  // ---- Needs attention ----
  /** Which problems this person may see: crew get theirs; reps get the ones on their jobs; owners and office all. */
  const visible = (me: User, rows: Issue[]) => {
    if (me.role === 'owner' || me.role === 'office') return rows;
    if (me.role === 'crew') return rows.filter((r) => r.status === 'open' && (r.assignedToId === null || r.assignedToId === me.id));
    const mine = new Set(
      db
        .select({ id: jobs.id })
        .from(jobs)
        .innerJoin(properties, eq(jobs.propertyId, properties.id))
        .innerJoin(contacts, eq(properties.contactId, contacts.id))
        .where(eq(contacts.assignedRepId, me.id))
        .all()
        .map((j) => j.id),
    );
    return rows.filter((r) => mine.has(r.jobId));
  };

  app.get('/api/issues', async (req) => {
    const me = currentUser(req);
    const status = (req.query as { status?: string }).status === 'fixed' ? 'fixed' : 'open';
    if (me.role === 'crew' && status === 'fixed') return [];
    const rows = db
      .select()
      .from(issues)
      .where(me.role === 'crew' ? crewIssueFilter(me.id) : eq(issues.status, status))
      .orderBy(desc(status === 'fixed' ? issues.fixedAt : issues.createdAt), desc(issues.id))
      .limit(status === 'fixed' ? 100 : 1000)
      .all();
    return serializeIssues(db, visible(me, rows));
  });

  app.get('/api/jobs/:id/issues', async (req) => {
    const me = currentUser(req);
    const { job } = loadJob(db, toId((req.params as { id: string }).id));
    const rows = db.select().from(issues).where(eq(issues.jobId, job.id)).orderBy(desc(issues.createdAt), desc(issues.id)).all();
    return serializeIssues(db, me.role === 'crew' ? visible(me, rows) : rows);
  });

  const readAssignee = (v: unknown) => {
    if (v === null || v === undefined || v === '') return null;
    const id = Number(v);
    const u = Number.isInteger(id) ? db.select().from(users).where(eq(users.id, id)).get() : undefined;
    if (!u || u.role !== 'crew' || !u.active) throw badRequest('Pick a crew login to fix it, or leave it for any crew.');
    return u.id;
  };

  /** The job's own crew (the first one picked, if still active): who a new problem goes to unless someone else is chosen. */
  const jobCrew = (job: Job) => {
    for (const id of crewIds(job)) {
      const u = db.select().from(users).where(eq(users.id, id)).get();
      if (u && u.role === 'crew' && u.active) return u.id;
    }
    return null;
  };

  const readIssue = (b: Record<string, unknown>, job?: Job) => {
    if (!isKind(b.kind)) throw badRequest('Pick what kind of problem it is: leak, installation error or other.');
    const description = String(b.description ?? '').trim().slice(0, 4000);
    if (!description) throw badRequest('Describe the problem, so the crew knows what to look for.');
    return { kind: b.kind, description, assignedToId: job && !('assignedToId' in b) ? jobCrew(job) : readAssignee(b.assignedToId) };
  };

  app.post('/api/jobs/:id/issues', async (req) => {
    const me = currentUser(req);
    const { job, contact, property } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can report a problem on this job.');
    const v = readIssue((req.body ?? {}) as Record<string, unknown>, job);
    const issue = db
      .insert(issues)
      .values({ jobId: job.id, ...v, createdById: me.id })
      .returning()
      .get();
    const who = issue.assignedToId ? (userNames(db, [issue.assignedToId]).get(issue.assignedToId) ?? 'crew') : 'any crew';
    db.insert(notes).values({ jobId: job.id, authorId: me.id, body: `Needs attention (${ISSUE_KIND_LABELS[issue.kind]}): ${issue.description}\nFor: ${who}.` }).run();
    tell(crewToTell(db, issue), { title: `Needs attention: ${ISSUE_KIND_LABELS[issue.kind]}`, body: `${property.street}: ${issue.description}`.slice(0, 180), url: `/jobs/${job.id}`, tag: `issue-${issue.id}` }, req, me.id);
    return serializeIssues(db, [issue])[0];
  });

  const loadIssue = (id: number) => {
    const issue = db.select().from(issues).where(eq(issues.id, id)).get();
    if (!issue) throw notFound('Problem not found');
    return { issue, ...loadJob(db, issue.jobId) };
  };

  app.put('/api/issues/:id', async (req) => {
    const me = currentUser(req);
    const { issue, contact } = loadIssue(toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden();
    const v = readIssue((req.body ?? {}) as Record<string, unknown>);
    const row = db.update(issues).set(v).where(eq(issues.id, issue.id)).returning().get();
    return serializeIssues(db, [row])[0];
  });

  app.post('/api/issues/:id/fix', async (req) => {
    const me = currentUser(req);
    const { issue, contact, property } = loadIssue(toId((req.params as { id: string }).id));
    const crewOk = me.role === 'crew' && (issue.assignedToId === null || issue.assignedToId === me.id);
    if (!crewOk && !can.editJob(me, contact)) throw forbidden();
    if (issue.status === 'fixed') return serializeIssues(db, [issue])[0];
    const fixNote = String((req.body as { note?: unknown })?.note ?? '').trim().slice(0, 4000) || null;
    const row = db.update(issues).set({ status: 'fixed', fixedAt: new Date().toISOString(), fixedById: me.id, fixNote }).where(eq(issues.id, issue.id)).returning().get();
    db.insert(notes)
      .values({ jobId: issue.jobId, authorId: me.id, body: `Fixed (${ISSUE_KIND_LABELS[issue.kind]}): ${issue.description}${fixNote ? `\nWhat was done: ${fixNote}` : ''}` })
      .run();
    tell(officeToTell(db, issue, contact.assignedRepId), { title: `Fixed: ${ISSUE_KIND_LABELS[issue.kind]}`, body: `${property.street}: ${fixNote ?? issue.description}`.slice(0, 180), url: `/jobs/${issue.jobId}`, tag: `issue-${issue.id}` }, req, me.id);
    return serializeIssues(db, [row])[0];
  });

  app.post('/api/issues/:id/reopen', async (req) => {
    const me = currentUser(req);
    const { issue, contact } = loadIssue(toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden();
    const row = db.update(issues).set({ status: 'open', fixedAt: null, fixedById: null }).where(eq(issues.id, issue.id)).returning().get();
    return serializeIssues(db, [row])[0];
  });

  app.delete('/api/issues/:id', async (req) => {
    const me = currentUser(req);
    const { issue, contact } = loadIssue(toId((req.params as { id: string }).id));
    if (!can.editJob(me, contact)) throw forbidden();
    db.delete(issues).where(eq(issues.id, issue.id)).run();
    return { ok: true };
  });
}
