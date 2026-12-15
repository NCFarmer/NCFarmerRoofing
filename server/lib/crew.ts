import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type { DB } from '../db';
import { documents, issues, jobs, notes, photos, type Job, type User } from '../db/schema';
import { HttpError } from './http';
import { CREW_STAGES } from '../../shared/constants';

/*
 * Crew logins see two things: their builds (jobs at Job scheduled or Build complete that they are on,
 * or that have no crew picked yet) and open "Needs attention" problems for them (assigned to them, or
 * to no one). Everything else is refused here, on the server, so hiding menu items is never the only
 * thing in the way.
 */

export function crewIds(job: Pick<Job, 'crewUserIds'>): number[] {
  try {
    const v = JSON.parse(job.crewUserIds);
    return Array.isArray(v) ? v.map(Number) : [];
  } catch {
    return [];
  }
}

/** A build this crew member works on (any crew, while none is picked for the job). */
export function isCrewBuild(job: Pick<Job, 'stage' | 'crewUserIds'>, userId: number) {
  if (!CREW_STAGES.includes(job.stage)) return false;
  const ids = crewIds(job);
  return ids.length === 0 || ids.includes(userId);
}

/** Open problems this crew member should see: assigned to them, or to no one. */
export function crewIssueFilter(userId: number) {
  return and(eq(issues.status, 'open'), or(isNull(issues.assignedToId), eq(issues.assignedToId, userId)));
}

export function crewCanSeeJob(db: DB, user: Pick<User, 'id'>, jobId: number) {
  const job = db.select().from(jobs).where(eq(jobs.id, jobId)).get();
  if (!job) return true; // let the route answer "not found"
  if (isCrewBuild(job, user.id)) return true;
  return !!db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.jobId, jobId), crewIssueFilter(user.id)))
    .get();
}

type Check = 'none' | 'job' | 'photo' | 'note' | 'document' | 'bulk';

/** Every API a crew login may call ("METHOD /route"), and what it must be allowed to see. */
const CREW_ROUTES: Record<string, Check> = {
  'GET /api/bootstrap': 'none',
  'POST /api/login': 'none',
  'POST /api/logout': 'none',
  'GET /api/health': 'none',
  'POST /api/account/password': 'none',
  'POST /api/account/sign-out-others': 'none',
  'GET /api/reminders': 'none',
  'POST /api/notifications/:id/read': 'none',
  'POST /api/notifications/read-all': 'none',
  'GET /api/push/key': 'none',
  'POST /api/push/subscribe': 'none',
  'POST /api/push/unsubscribe': 'none',
  'GET /api/mentionable': 'none',
  'GET /api/crew/builds': 'none',
  'GET /api/issues': 'none',
  'POST /api/issues/:id/fix': 'none', // the route checks the problem is theirs
  'GET /api/jobs/:id': 'job',
  'POST /api/jobs/:id/stage': 'job', // the route allows only Job scheduled ⇄ Build complete
  'GET /api/jobs/:id/photos': 'job',
  'POST /api/jobs/:id/photos': 'job',
  'GET /api/jobs/:id/notes': 'job',
  'POST /api/jobs/:id/notes': 'job',
  'GET /api/jobs/:id/issues': 'job',
  'GET /api/photos/:id/:variant': 'photo',
  'PATCH /api/photos/:id': 'photo',
  'DELETE /api/photos/:id': 'photo',
  'POST /api/photos/:id/tags': 'photo',
  'DELETE /api/photos/:id/tags/:tag': 'photo',
  'POST /api/photos/:id/markup': 'photo',
  'POST /api/photos/bulk': 'bulk',
  'DELETE /api/notes/:id': 'note',
  'POST /api/tasks/:id/complete': 'note',
  'POST /api/tasks/:id/reopen': 'note',
};

const refuse = () => new HttpError(403, 'Crew accounts can only open their builds and the jobs that need attention.');

function jobIdFor(db: DB, check: Check, req: FastifyRequest): number[] {
  const id = Number((req.params as { id?: string }).id);
  if (check === 'job') return [id];
  if (check === 'photo') return [db.select({ j: photos.jobId }).from(photos).where(eq(photos.id, id)).get()?.j ?? NaN];
  if (check === 'note') return [db.select({ j: notes.jobId }).from(notes).where(eq(notes.id, id)).get()?.j ?? NaN];
  if (check === 'document') return [db.select({ j: documents.jobId }).from(documents).where(eq(documents.id, id)).get()?.j ?? NaN];
  if (check === 'bulk') {
    const b = (req.body ?? {}) as { ids?: unknown; targetJobId?: unknown };
    const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(Number.isInteger) : [];
    const found = ids.length ? db.select({ j: photos.jobId }).from(photos).where(inArray(photos.id, ids)).all() : [];
    return [...found.map((f) => f.j), ...(b.targetJobId !== undefined ? [Number(b.targetJobId)] : [])];
  }
  return [];
}

export function registerCrewGuard(app: FastifyInstance, db: DB) {
  app.addHook('preHandler', async (req) => {
    const me = req.user;
    if (!me || me.role !== 'crew') return;
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/') || url.startsWith('/api/public/')) return;
    const check = CREW_ROUTES[`${req.method} ${req.routeOptions.url ?? ''}`];
    if (!check) throw refuse();
    for (const jobId of jobIdFor(db, check, req)) {
      if (!Number.isInteger(jobId)) continue; // missing photo/note: the route says "not found"
      if (!crewCanSeeJob(db, me, jobId)) throw refuse();
    }
  });
}
