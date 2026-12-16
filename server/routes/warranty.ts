import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { stageChanges } from '../db/schema';
import { currentUser } from '../auth';
import { forbidden, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { formatAddress, loadJob } from '../lib/access';
import { today } from '../lib/jobs';
import { contentDisposition } from '../lib/multipart';
import { WARRANTY_SIGNERS, warrantyPdf, type WarrantyData } from '../lib/warrantyPdf';
import { getSetting } from './settings';

/*
 * The Limited Lifetime Workmanship Warranty certificate, filled in for a job:
 *   homeowner         the contact's name
 *   completion date   the day the job first reached Build complete (else its build date)
 *   address           the property
 *   roof system       the job's "Roof system" field (else the default in Settings → Email sending)
 *   date of issuance  the job's paid date (the warranty takes effect when paid in full), else today
 *   signatures        Niko F and David M
 * It's attached to the automatic email of any stage set to include it (Paid in full / Closed by
 * default), and can be opened from the job page.
 */

const longDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
};

export function warrantyFor(db: DB, jobId: number, now = new Date()) {
  const { job, property, contact } = loadJob(db, jobId);
  const built = db
    .select({ at: stageChanges.at })
    .from(stageChanges)
    .where(and(eq(stageChanges.jobId, job.id), eq(stageChanges.toStage, 'build_complete')))
    .orderBy(asc(stageChanges.at))
    .get();
  const completed = built ? today(new Date(built.at)) : job.buildDate ? job.buildDate.slice(0, 10) : null;
  const roofSystem = (job.roofSystem ?? '').trim() || (getSetting(db, 'warrantyRoofSystem') ?? '').trim();
  const data: WarrantyData = {
    homeowner: `${contact.firstName} ${contact.lastName}`.trim(),
    completedOn: completed ? longDate(completed) : '',
    address: formatAddress(property),
    roofSystem,
    issuedOn: longDate(job.paidAt ?? today(now)),
    signers: WARRANTY_SIGNERS,
  };
  const missing = [!completed && 'the installation completion date (move the job through Build complete, or fill in its build date)', !roofSystem && 'the roof system (on the job, or a default in Settings → Email sending)'].filter(
    (x): x is string => !!x,
  );
  const fileName = `Workmanship Warranty - ${property.street || data.homeowner}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
  return { data, missing, fileName };
}

export function warrantyRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  // Opens the certificate (anything still unknown is left blank). Same people as invoices.
  app.get('/api/jobs/:id/warranty.pdf', async (req, reply) => {
    const me = currentUser(req);
    const id = toId((req.params as { id: string }).id);
    const { contact } = loadJob(db, id);
    if (!can.editJob(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can open the warranty for this job.');
    const w = warrantyFor(db, id);
    reply.header('Content-Type', 'application/pdf');
    reply.header('Cache-Control', 'no-store');
    reply.header('Content-Disposition', contentDisposition((req.query as { download?: string }).download === '1' ? 'attachment' : 'inline', w.fileName));
    return reply.send(await warrantyPdf(w.data));
  });
}
