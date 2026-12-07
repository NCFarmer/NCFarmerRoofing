import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gte, isNotNull, lt, notInArray, type SQL } from 'drizzle-orm';
import { SIDE_STAGES } from '../../shared/constants';
import type { Ctx } from '../context';
import { contacts, jobs, properties, users } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden } from '../lib/http';

/*
 * Revenue: total job value of sold jobs, counted on their deposit date (soldAt: set when a job
 * reaches Job scheduled, or typed on the job; closed and denied jobs don't count), split into
 * insurance and retail, per assigned rep. Periods: a year (Jan 1 - Dec 31; the current
 * year is "year to date"), a quarter of a year, or all time.
 * Owners see every rep and the company total; everyone else (reps, office) sees only
 * their own wheel; crew have no revenue page.
 */
export function revenueRoutes(app: FastifyInstance, { db }: Ctx) {
  app.get('/api/revenue', async (req) => {
    const me = currentUser(req);
    if (me.role === 'crew') throw forbidden('Crew members do not see revenue.');
    const q = req.query as { year?: string; period?: string; quarter?: string };
    const period = q.period === 'quarter' || q.period === 'all' ? q.period : 'year';
    const year = q.year ? Number(q.year) : new Date().getFullYear();
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest('Invalid year');
    const quarter = q.quarter ? Number(q.quarter) : Math.floor(new Date().getMonth() / 3) + 1;
    if (period === 'quarter' && (!Number.isInteger(quarter) || quarter < 1 || quarter > 4)) throw badRequest('Invalid quarter');

    // Deposit dates are stored as YYYY-MM-DD, so ranges compare as text.
    const pad = (n: number) => String(n).padStart(2, '0');
    let range: SQL | undefined;
    let from: string | null = null;
    let to: string | null = null; // exclusive
    if (period === 'year') {
      from = `${year}-01-01`;
      to = `${year + 1}-01-01`;
    } else if (period === 'quarter') {
      const startMonth = (quarter - 1) * 3 + 1;
      from = `${year}-${pad(startMonth)}-01`;
      to = quarter === 4 ? `${year + 1}-01-01` : `${year}-${pad(startMonth + 3)}-01`;
    }
    if (from && to) range = and(gte(jobs.soldAt, from), lt(jobs.soldAt, to));

    const rows = db
      .select({ repId: contacts.assignedRepId, jobType: jobs.jobType, cents: jobs.totalValueCents })
      .from(jobs)
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .innerJoin(contacts, eq(properties.contactId, contacts.id))
      .where(and(isNotNull(jobs.soldAt), notInArray(jobs.stage, [...SIDE_STAGES]), range))
      .all();

    const everyone = me.role === 'owner';
    // Every active rep-type user gets a wheel (even at $0), plus anyone who has revenue this year.
    const people = db.select().from(users).orderBy(asc(users.name)).all();
    const shown = people.filter((u) => (everyone ? (u.active && u.role !== 'crew') || rows.some((r) => r.repId === u.id) : u.id === me.id));

    const sum = (list: typeof rows) => {
      const insurance = list.filter((r) => r.jobType === 'insurance').reduce((a, r) => a + (r.cents ?? 0), 0);
      const retail = list.filter((r) => r.jobType === 'retail').reduce((a, r) => a + (r.cents ?? 0), 0);
      return { insuranceCents: insurance, retailCents: retail, totalCents: insurance + retail, jobs: list.length };
    };

    // Who has the most revenue in the current calendar quarter. Everyone sees the name (never the amount).
    const nowDate = new Date();
    const cq = Math.floor(nowDate.getMonth() / 3) + 1;
    const cy = nowDate.getFullYear();
    const cFrom = `${cy}-${pad((cq - 1) * 3 + 1)}-01`;
    const cTo = cq === 4 ? `${cy + 1}-01-01` : `${cy}-${pad(cq * 3 + 1)}-01`;
    const totals = new Map<number, number>();
    for (const r of db
      .select({ repId: contacts.assignedRepId, cents: jobs.totalValueCents })
      .from(jobs)
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .innerJoin(contacts, eq(properties.contactId, contacts.id))
      .where(and(isNotNull(jobs.soldAt), notInArray(jobs.stage, [...SIDE_STAGES]), gte(jobs.soldAt, cFrom), lt(jobs.soldAt, cTo)))
      .all())
      totals.set(r.repId, (totals.get(r.repId) ?? 0) + (r.cents ?? 0));
    const best = Math.max(0, ...totals.values());
    const leaders = best > 0 ? people.filter((u) => totals.get(u.id) === best).map((u) => u.name) : [];

    return {
      leadingQuarter: `Q${cq} ${cy}`,
      leaders,
      year,
      period,
      quarter: period === 'quarter' ? quarter : null,
      from,
      to,
      company: everyone ? sum(rows) : null,
      reps: shown.map((u) => ({ id: u.id, name: u.name, active: u.active, ...sum(rows.filter((r) => r.repId === u.id)) })),
      // Paid jobs with no value entered, so the wheel isn't quietly short.
      missingValue: (everyone ? rows : rows.filter((r) => r.repId === me.id)).filter((r) => r.cents === null).length,
    };
  });
}
