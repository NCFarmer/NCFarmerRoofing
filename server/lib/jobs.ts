import { eq } from 'drizzle-orm';
import type { DB } from '../db';
import { jobs, stageChanges, type Job } from '../db/schema';
import type { Stage } from '../../shared/constants';

type Tx = Pick<DB, 'insert' | 'update' | 'select'>;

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
export function moveStage(db: DB, job: Job, toStage: Stage, userId: number, extra: Partial<Job> = {}): Job {
  return db.transaction((tx) => {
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
}
