import { eq } from 'drizzle-orm';
import type { DB } from '../db';
import { jobs, stageChanges, type Job } from '../db/schema';
import { SOLD_STAGES, type Stage } from '../../shared/constants';

type Tx = Pick<DB, 'insert' | 'update' | 'select'>;

/** Told after every stage move (automatic emails listen here). Not called when a job is first created. */
export const stageListeners: ((db: DB, job: Job, fromStage: Stage, userId: number) => void)[] = [];

export function createJobRow(db: Tx, propertyId: number, userId: number): Job {
  const now = new Date().toISOString();
  const job = db.insert(jobs).values({ propertyId, stage: 'new_lead', stageEnteredAt: now }).returning().get();
  db.insert(stageChanges).values({ jobId: job.id, fromStage: null, toStage: 'new_lead', userId, at: now }).run();
  return job;
}

/**
 * Moves a job to any stage (nothing is required, for any role) and writes the
 * StageChange row. Moving to the stage it is already in is a no-op.
 */
/** Today's calendar date (YYYY-MM-DD) in the server's time zone (TZ in docker-compose). */
export function today(now = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function moveStage(db: DB, job: Job, toStage: Stage, userId: number, extra: Partial<Job> = {}): Job {
  // Reaching "Paid in full / Closed" ticks the Paid in full box, so the job counts toward revenue.
  if (toStage === 'paid_in_full' && !job.paidInFull) extra = { ...extra, paidInFull: true, paidAt: job.paidAt ?? today() };
  // Reaching Job scheduled (or anything after it) dates the sale, unless a deposit date is already there.
  if ((SOLD_STAGES as readonly string[]).includes(toStage) && !job.soldAt && !extra.soldAt) extra = { ...extra, soldAt: today() };
  const moved = db.transaction((tx) => {
    if (job.stage === toStage) {
      if (Object.keys(extra).length === 0) return job;
      return tx.update(jobs).set(extra).where(eq(jobs.id, job.id)).returning().get();
    }
    const now = new Date().toISOString();
    const updated = tx
      .update(jobs)
      .set({ ...extra, stage: toStage, stageEnteredAt: now })
      .where(eq(jobs.id, job.id))
      .returning()
      .get();
    tx.insert(stageChanges).values({ jobId: job.id, fromStage: job.stage, toStage, userId, at: now }).run();
    return updated;
  });
  if (moved.stage !== job.stage) for (const l of stageListeners) l(db, moved, job.stage, userId);
  return moved;
}
