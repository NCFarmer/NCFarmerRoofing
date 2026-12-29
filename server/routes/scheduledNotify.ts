import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { users } from '../db/schema';
import { loadJob } from '../lib/access';
import { stageListeners } from '../lib/jobs';
import { pushTo } from '../lib/push';
import type { Stage } from '../../shared/constants';

/*
 * The owners get a phone notification whenever a job moves to Job scheduled (owner's request,
 * Dec 2026), except the owner who moved it, and except an Undo of "Mark build complete" (Build
 * complete back to Job scheduled), which isn't a new sale.
 */
export function registerScheduledNotify(app: FastifyInstance, ctx: Ctx) {
  const listener = (db: unknown, job: { id: number; stage: Stage; buildDate: string | null }, from: Stage, userId: number) => {
    if (db !== ctx.db || job.stage !== 'job_scheduled' || from === 'build_complete') return;
    const { contact, property } = loadJob(ctx.db, job.id);
    const mover = ctx.db.select({ name: users.name }).from(users).where(eq(users.id, userId)).get()?.name ?? 'Someone';
    const owners = ctx.db.select({ id: users.id }).from(users).where(and(eq(users.role, 'owner'), eq(users.active, true))).all();
    const when = job.buildDate ? ` · build ${new Date(`${job.buildDate}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}` : '';
    for (const o of owners) {
      if (o.id === userId) continue;
      void pushTo(
        ctx.db,
        o.id,
        { title: `Job scheduled: ${contact.firstName} ${contact.lastName}`.trim(), body: `${property.street}${when} · moved by ${mover}`, url: `/jobs/${job.id}`, tag: `scheduled-${job.id}` },
        (msg) => app.log.warn(msg),
      );
    }
  };
  stageListeners.push(listener);
  app.addHook('onClose', async () => {
    const i = stageListeners.indexOf(listener);
    if (i >= 0) stageListeners.splice(i, 1);
  });
}
