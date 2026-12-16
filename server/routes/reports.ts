import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { contacts, reports, type Report } from '../db/schema';
import { requireRole } from '../auth';
import { badRequest, notFound, toId } from '../lib/http';
import { today } from '../lib/jobs';
import { contentDisposition } from '../lib/multipart';
import { buildQuarterlyReport, nextQuarter, parsePeriod, prevQuarter, quarterOf, type Quarter } from '../lib/quarterly';
import { companyInfo } from './settings';

/*
 * Settings → Quarterly reports (owners). One Excel file per quarter, made by itself when the
 * quarter ends and kept with the CRM's files; past quarters can be downloaded any time.
 */

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** How far back owners can ask for a report. */
const MAX_BACK = 8;

const fileName = (company: string, q: Quarter, soFar = false) => `${company} ${q.label} report${soFar ? ` (to ${today()})` : ''}.xlsx`.replace(/[\\/:*?"<>|]/g, '');

export async function makeReport(ctx: Ctx, q: Quarter): Promise<Report> {
  const { db, storage } = ctx;
  const company = companyInfo(db).companyName;
  const madeAt = new Date();
  const buf = await buildQuarterlyReport(db, q, company, madeAt);
  const key = `reports/${q.period}-${crypto.randomBytes(6).toString('hex')}.xlsx`;
  await storage.put(key, buf);
  const old = db.select().from(reports).where(eq(reports.period, q.period)).get();
  const row = old
    ? db.update(reports).set({ fileKey: key, size: buf.length, madeAt: madeAt.toISOString() }).where(eq(reports.id, old.id)).returning().get()
    : db.insert(reports).values({ period: q.period, fileKey: key, size: buf.length, madeAt: madeAt.toISOString() }).returning().get();
  if (old) await storage.delete(old.fileKey).catch(() => undefined);
  return row;
}

/** Quarters an owner can pick from: the last few finished ones. */
function pastQuarters() {
  const out: Quarter[] = [];
  let q = prevQuarter(quarterOf(today()));
  for (let i = 0; i < MAX_BACK; i++, q = prevQuarter(q)) out.push(q);
  return out;
}

/**
 * Makes the report for every finished quarter that has none yet, from the first quarter with
 * any contact in it (never more than MAX_BACK back). Runs at start-up and every hour.
 */
export async function makeDueReports(ctx: Ctx, log: (m: string) => void = () => undefined) {
  const { db } = ctx;
  const first = db.select({ at: contacts.createdAt }).from(contacts).orderBy(contacts.createdAt).limit(1).get();
  if (!first) return [];
  const lastDone = prevQuarter(quarterOf(today()));
  const oldestAllowed = pastQuarters().at(-1)!;
  let q = quarterOf(today(new Date(first.at)));
  if (q.period < oldestAllowed.period) q = oldestAllowed;
  const made: string[] = [];
  for (; q.period <= lastDone.period; q = nextQuarter(q)) {
    if (db.select({ id: reports.id }).from(reports).where(eq(reports.period, q.period)).get()) continue;
    await makeReport(ctx, q);
    made.push(q.period);
    log(`Quarterly report made: ${q.label}`);
  }
  return made;
}

export function startReportSchedule(ctx: Ctx, log: (m: string) => void) {
  const run = () => makeDueReports(ctx, log).catch((err) => log(`Quarterly report failed: ${(err as Error).message}`));
  void run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

export function reportRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, storage } = ctx;
  const company = () => companyInfo(db).companyName;

  app.get('/api/reports', async (req) => {
    requireRole(req, 'owner');
    const current = quarterOf(today());
    const rows = db.select().from(reports).orderBy(desc(reports.period)).all();
    const have = new Set(rows.map((r) => r.period));
    return {
      current: { period: current.period, label: current.label, range: current.range },
      reports: rows.map((r) => {
        const q = parsePeriod(r.period)!;
        return { id: r.id, period: r.period, label: q.label, range: q.range, size: r.size, madeAt: r.madeAt };
      }),
      // Earlier quarters with no report yet (to make one on request).
      missing: pastQuarters()
        .filter((q) => !have.has(q.period))
        .map((q) => ({ period: q.period, label: q.label })),
    };
  });

  // This quarter up to today, made on the spot (not kept).
  app.get('/api/reports/current.xlsx', async (req, reply) => {
    requireRole(req, 'owner');
    const q = quarterOf(today());
    const buf = await buildQuarterlyReport(db, q, company());
    return reply.header('Content-Type', XLSX).header('Content-Disposition', contentDisposition('attachment', fileName(company(), q, true))).header('Cache-Control', 'no-store').send(buf);
  });

  app.get('/api/reports/:id/file', async (req, reply) => {
    requireRole(req, 'owner');
    const r = db.select().from(reports).where(eq(reports.id, toId((req.params as { id: string }).id))).get();
    if (!r || !(await storage.exists(r.fileKey))) throw notFound('Report not found');
    return reply
      .header('Content-Type', XLSX)
      .header('Content-Disposition', contentDisposition('attachment', fileName(company(), parsePeriod(r.period)!)))
      .header('Cache-Control', 'no-store')
      .send(await storage.getBuffer(r.fileKey));
  });

  // Make (or remake, with today's data) the report for a finished quarter.
  app.post('/api/reports', async (req) => {
    requireRole(req, 'owner');
    const q = parsePeriod(String((req.body as { period?: unknown })?.period ?? ''));
    if (!q) throw badRequest('Pick a quarter, like 2026-Q4.');
    if (q.period >= quarterOf(today()).period) throw badRequest(`${q.label} isn't over yet. Use "Download this quarter so far" instead.`);
    if (q.period < pastQuarters().at(-1)!.period) throw badRequest(`Reports go back ${MAX_BACK} quarters.`);
    const r = await makeReport(ctx, q);
    return { id: r.id, period: r.period, label: q.label, range: q.range, size: r.size, madeAt: r.madeAt };
  });
}
