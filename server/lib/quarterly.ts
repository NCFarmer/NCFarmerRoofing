import { asc } from 'drizzle-orm';
import type { DB } from '../db';
import { contacts, deposits, issues, jobs, payments, properties, stageChanges, users } from '../db/schema';
import { crewIds } from './crew';
import { today } from './jobs';
import { buildXlsx, excelDate, type Cell, type ChartSpec, type SheetSpec } from './xlsx';
import { BUILT_STAGES, CLOSED_STAGES, ISSUE_KIND_LABELS, JOB_TYPE_LABELS, LEAD_SOURCE_LABELS, LEAD_SOURCES, SOLD_STAGES, STAGES, STAGE_LABELS } from '../../shared/constants';

/*
 * The quarterly Excel report: a Summary (this quarter vs last quarter and the year so far, by rep,
 * lead source and crew, the pipeline, three charts), Monthly numbers, and every contact, job, build
 * and problem as they stood when the report was made. Dates are the company's local days (TZ).
 */

// ---------------- Quarters ----------------

export interface Quarter {
  year: number;
  q: number;
  /** "2026-Q4" */
  period: string;
  /** "Q4 2026" */
  label: string;
  start: string;
  end: string;
  /** "Oct 1 – Dec 31, 2026" */
  range: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function quarter(year: number, q: number): Quarter {
  const m0 = (q - 1) * 3;
  const last = new Date(Date.UTC(year, m0 + 3, 0)).getUTCDate();
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    q,
    period: `${year}-Q${q}`,
    label: `Q${q} ${year}`,
    start: `${year}-${p(m0 + 1)}-01`,
    end: `${year}-${p(m0 + 3)}-${p(last)}`,
    range: `${MONTHS[m0]} 1 – ${MONTHS[m0 + 2]} ${last}, ${year}`,
  };
}
export const quarterOf = (ymd: string) => quarter(Number(ymd.slice(0, 4)), Math.floor((Number(ymd.slice(5, 7)) - 1) / 3) + 1);
export const prevQuarter = (x: Quarter) => (x.q === 1 ? quarter(x.year - 1, 4) : quarter(x.year, x.q - 1));
export const nextQuarter = (x: Quarter) => (x.q === 4 ? quarter(x.year + 1, 1) : quarter(x.year, x.q + 1));
export function parsePeriod(p: string): Quarter | null {
  const m = /^(\d{4})-Q([1-4])$/.exec(p);
  return m ? quarter(Number(m[1]), Number(m[2])) : null;
}

const localDay = (iso: string | null | undefined) => (iso ? today(new Date(iso)) : null);
const within = (d: string | null | undefined, from: string, to: string) => !!d && d >= from && d <= to;

// ---------------- Data ----------------

export function loadReportData(db: DB) {
  const us = new Map(db.select().from(users).all().map((u) => [u.id, u]));
  const name = (id: number | null | undefined) => (id ? (us.get(id)?.name ?? '') : '');
  const cs = db.select().from(contacts).orderBy(asc(contacts.id)).all();
  const ps = db.select().from(properties).all();
  const js = db.select().from(jobs).orderBy(asc(jobs.id)).all();
  const is = db.select().from(issues).orderBy(asc(issues.id)).all();
  const ds = db.select().from(deposits).all();
  const pays = db.select().from(payments).all();
  const changes = db.select().from(stageChanges).orderBy(asc(stageChanges.at), asc(stageChanges.id)).all();
  const contactById = new Map(cs.map((c) => [c.id, c]));
  const propById = new Map(ps.map((p) => [p.id, p]));

  const builtOn = new Map<number, string>();
  const closedOn = new Map<number, string>();
  for (const ch of changes) {
    if (ch.toStage === 'build_complete' && !builtOn.has(ch.jobId)) builtOn.set(ch.jobId, localDay(ch.at)!);
    if (CLOSED_STAGES.includes(ch.toStage)) closedOn.set(ch.jobId, localDay(ch.at)!);
  }
  const jobRows = js.map((j) => {
    const p = propById.get(j.propertyId)!;
    const c = contactById.get(p.contactId)!;
    const mine = is.filter((i) => i.jobId === j.id);
    const crew = crewIds(j);
    return {
      j,
      p,
      c,
      crew,
      crewNames: crew.map(name).filter(Boolean).join(', '),
      created: localDay(j.createdAt)!,
      builtOn: builtOn.get(j.id) ?? null,
      closedOn: CLOSED_STAGES.includes(j.stage) ? (closedOn.get(j.id) ?? null) : null,
      problems: mine.length,
      openProblems: mine.filter((i) => i.status === 'open').length,
    };
  });
  return { us, name, cs, ps, is, ds, pays, jobRows, contactById };
}
type Data = ReturnType<typeof loadReportData>;

function stats(d: Data, from: string, to: string) {
  const sold = d.jobRows.filter((r) => within(r.j.soldAt, from, to));
  const built = d.jobRows.filter((r) => within(r.builtOn, from, to));
  const closed = d.jobRows.filter((r) => within(r.closedOn, from, to));
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
  return {
    leads: d.cs.filter((c) => within(localDay(c.createdAt), from, to)).length,
    sold: sold.length,
    soldValue: sold.reduce((a, r) => a + (r.j.totalValueCents ?? 0), 0),
    built: built.length,
    paid: d.jobRows.filter((r) => r.j.paidInFull && within(r.j.paidAt, from, to)).length,
    closed: closed.length,
    closeRate: sold.length + closed.length ? sold.length / (sold.length + closed.length) : null,
    deposits: d.ds.filter((x) => x.status === 'paid' && within(localDay(x.paidAt), from, to)).reduce((a, x) => a + x.amountCents, 0),
    invoicePayments: d.pays.filter((x) => x.status === 'paid' && within(localDay(x.paidAt), from, to)).reduce((a, x) => a + x.amountCents, 0),
    problems: d.is.filter((i) => within(localDay(i.createdAt), from, to)).length,
    fixed: d.is.filter((i) => within(localDay(i.fixedAt), from, to)).length,
    daysToSell: avg(sold.map((r) => days(r.created, r.j.soldAt!))),
    daysToBuild: avg(built.filter((r) => r.j.soldAt).map((r) => days(r.j.soldAt!, r.builtOn!))),
    soldRows: sold,
    builtRows: built,
  };
}

// ---------------- Cells ----------------

const money = (cents: number | null | undefined): Cell => (cents === null || cents === undefined ? null : { v: cents / 100, f: 'money' });
const date = (ymd: string | null | undefined): Cell => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? { v: excelDate(ymd.slice(0, 10)), f: 'date' } : null);
const bold = (s: string): Cell => ({ v: s, f: 'bold' });
const pct = (x: number | null): Cell => (x === null ? '' : { v: x, f: 'pct' });
const yes = (b: boolean) => (b ? 'Yes' : 'No');

function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endKey = to.slice(0, 7);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push(key);
    if (key >= endKey) return out;
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
}

// ---------------- The workbook ----------------

export async function buildQuarterlyReport(db: DB, q: Quarter, company: string, madeAt = new Date()) {
  const d = loadReportData(db);
  const madeDay = today(madeAt);
  // A quarter still under way is reported up to today.
  const to = madeDay < q.end ? madeDay : q.end;
  const inProgress = madeDay <= q.end;
  const prev = prevQuarter(q);
  const thisQ = stats(d, q.start, to);
  const lastQ = stats(d, prev.start, prev.end);
  const ytd = stats(d, `${q.year}-01-01`, to);

  // Monthly sheet: from the first month with anything in it (at most 3 years back) to the quarter's end.
  const firstDay = [...d.cs.map((c) => localDay(c.createdAt)!), ...d.jobRows.map((r) => r.created)].sort()[0] ?? q.start;
  const earliest = firstDay < q.start ? firstDay : q.start;
  const floor = `${q.year - 3}-01-01`;
  const months = monthsBetween(earliest < floor ? floor : earliest, to);
  const monthly: Cell[][] = [['Month', 'New leads', 'Jobs sold', 'Value sold', 'Builds completed', 'Jobs paid in full', 'Deposits paid online', 'Invoice payments online', 'Problems reported']];
  for (const m of months) {
    const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
    const s = stats(d, `${m}-01`, `${m}-${String(last).padStart(2, '0')}`);
    monthly.push([`${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`, s.leads, s.sold, money(s.soldValue), s.built, s.paid, money(s.deposits), money(s.invoicePayments), s.problems]);
  }

  // Summary
  const sum: Cell[][] = [];
  sum.push([{ v: `${company} · ${q.label} report`, f: 'title' }]);
  sum.push([{ v: `${q.range}${inProgress ? ` (so far, up to ${to})` : ''} · made ${madeAt.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`, f: 'muted' }]);
  sum.push([]);
  sum.push([bold('Numbers'), bold(q.label), bold(prev.label), bold(`${q.year} so far`)]);
  const metric = (label: string, f: (s: typeof thisQ) => Cell) => sum.push([label, f(thisQ), f(lastQ), f(ytd)]);
  metric('New leads', (s) => s.leads);
  metric('Jobs sold (deposit in)', (s) => s.sold);
  metric('Value sold', (s) => money(s.soldValue));
  metric('Builds completed', (s) => s.built);
  metric('Jobs paid in full', (s) => s.paid);
  metric('Jobs closed without a sale', (s) => s.closed);
  metric('Close rate (sold ÷ sold + closed)', (s) => pct(s.closeRate));
  metric('Avg days, lead to sold', (s) => s.daysToSell ?? '');
  metric('Avg days, sold to built', (s) => s.daysToBuild ?? '');
  metric('Deposits paid online', (s) => money(s.deposits));
  metric('Invoice payments online', (s) => money(s.invoicePayments));
  metric('Problems reported', (s) => s.problems);
  metric('Problems fixed', (s) => s.fixed);
  sum.push([]);

  const leadsBy = (pred: (c: (typeof d.cs)[number]) => boolean) => d.cs.filter((c) => pred(c) && within(localDay(c.createdAt), q.start, to)).length;
  sum.push([bold(`By rep (${q.label})`)]);
  sum.push([bold('Rep'), bold('New leads'), bold('Jobs sold'), bold('Value sold'), bold('Builds completed')]);
  const repIds = [...new Set([...d.cs.filter((c) => within(localDay(c.createdAt), q.start, to)).map((c) => c.assignedRepId), ...thisQ.soldRows.map((r) => r.c.assignedRepId), ...thisQ.builtRows.map((r) => r.c.assignedRepId)])];
  for (const id of repIds.sort((a, b) => d.name(a).localeCompare(d.name(b)))) {
    const sold = thisQ.soldRows.filter((r) => r.c.assignedRepId === id);
    sum.push([d.name(id), leadsBy((c) => c.assignedRepId === id), sold.length, money(sold.reduce((a, r) => a + (r.j.totalValueCents ?? 0), 0)), thisQ.builtRows.filter((r) => r.c.assignedRepId === id).length]);
  }
  if (!repIds.length) sum.push(['(nothing this quarter)']);
  sum.push([]);

  sum.push([bold(`By lead source (${q.label})`)]);
  sum.push([bold('Lead source'), bold('New leads'), bold('Jobs sold'), bold('Value sold')]);
  for (const src of LEAD_SOURCES) {
    const sold = thisQ.soldRows.filter((r) => r.c.leadSource === src);
    sum.push([LEAD_SOURCE_LABELS[src], leadsBy((c) => c.leadSource === src), sold.length, money(sold.reduce((a, r) => a + (r.j.totalValueCents ?? 0), 0))]);
  }
  sum.push([]);

  sum.push([bold(`By crew (${q.label})`)]);
  sum.push([bold('Crew'), bold('Builds completed'), bold('Problems reported on their builds')]);
  const crewSet = new Set<number>();
  for (const r of thisQ.builtRows) r.crew.forEach((c) => crewSet.add(c));
  const problemsQ = d.is.filter((i) => within(localDay(i.createdAt), q.start, to));
  for (const i of problemsQ) d.jobRows.find((r) => r.j.id === i.jobId)?.crew.forEach((c) => crewSet.add(c));
  for (const id of [...crewSet].sort((a, b) => d.name(a).localeCompare(d.name(b)))) {
    const jobsOf = new Set(d.jobRows.filter((r) => r.crew.includes(id)).map((r) => r.j.id));
    sum.push([d.name(id), thisQ.builtRows.filter((r) => r.crew.includes(id)).length, problemsQ.filter((i) => jobsOf.has(i.jobId)).length]);
  }
  const noCrew = thisQ.builtRows.filter((r) => r.crew.length === 0).length;
  if (noCrew) sum.push(['(no crew picked)', noCrew, '']);
  if (!crewSet.size && !noCrew) sum.push(['(no builds this quarter)']);
  sum.push([]);

  sum.push([bold('Pipeline when this report was made')]);
  sum.push([bold('Stage'), bold('Jobs'), bold('Value')]);
  const pipeFrom = sum.length + 1;
  for (const s of STAGES) {
    const here = d.jobRows.filter((r) => r.j.stage === s && !r.c.archived);
    sum.push([STAGE_LABELS[s], here.length, money(here.reduce((a, r) => a + (r.j.totalValueCents ?? 0), 0))]);
  }
  const pipeTo = sum.length;

  const lastMonths = Math.min(12, monthly.length - 1);
  const mFrom = monthly.length - lastMonths + 1;
  const mTo = monthly.length;
  const charts: ChartSpec[] = lastMonths
    ? [
        { type: 'line', title: 'New leads and jobs sold by month', sheet: 'Monthly', cat: { col: 'A', from: mFrom, to: mTo }, series: [{ name: 'New leads', col: 'B' }, { name: 'Jobs sold', col: 'C' }], at: { col: 6, row: 3, width: 9, height: 16 } },
        { type: 'bar', title: 'Value sold by month', sheet: 'Monthly', cat: { col: 'A', from: mFrom, to: mTo }, series: [{ name: 'Value sold', col: 'D' }], at: { col: 6, row: 20, width: 9, height: 16 } },
        { type: 'bar', title: 'Jobs in each stage now', sheet: 'Summary', cat: { col: 'A', from: pipeFrom, to: pipeTo }, series: [{ name: 'Jobs', col: 'B' }], at: { col: 6, row: 37, width: 9, height: 18 } },
      ]
    : [];

  const contactsSheet: Cell[][] = [['Contact ID', 'First name', 'Last name', 'Phone', 'Email', 'Lead source', 'Rep', 'Storm tag', 'Street', 'City', 'State', 'ZIP', 'Jobs', 'Archived', 'Added']];
  for (const c of d.cs) {
    const p = d.ps.filter((x) => x.contactId === c.id).sort((a, b) => a.id - b.id)[0];
    contactsSheet.push([c.id, c.firstName, c.lastName, c.phone, c.email ?? '', LEAD_SOURCE_LABELS[c.leadSource], d.name(c.assignedRepId), c.stormTag ?? '', p?.street ?? '', p?.city ?? '', p?.state ?? '', p?.zip ?? '', d.jobRows.filter((r) => r.c.id === c.id).length, yes(c.archived), date(localDay(c.createdAt))]);
  }

  const jobsSheet: Cell[][] = [['Job ID', 'Contact ID', 'Homeowner', 'Street', 'City', 'Rep', 'Lead source', 'Storm tag', 'Stage', 'In stage since', 'Job type', 'Insurance company', 'Claim number', 'Claim decision', 'Total value', 'Deposit date', 'Paid in full', 'Paid date', 'Build date', 'Crew', 'Open problems', 'Contact archived', 'Created']];
  for (const r of d.jobRows) {
    jobsSheet.push([r.j.id, r.c.id, `${r.c.firstName} ${r.c.lastName}`.trim(), r.p.street, r.p.city, d.name(r.c.assignedRepId), LEAD_SOURCE_LABELS[r.c.leadSource], r.c.stormTag ?? '', STAGE_LABELS[r.j.stage], date(localDay(r.j.stageEnteredAt)), JOB_TYPE_LABELS[r.j.jobType], r.j.insuranceCompany ?? '', r.j.claimNumber ?? '', r.j.claimDecision ?? '', money(r.j.totalValueCents), date(r.j.soldAt), yes(r.j.paidInFull), date(r.j.paidAt), date(r.j.buildDate), r.crewNames, r.openProblems, yes(r.c.archived), date(r.created)]);
  }

  const buildsSheet: Cell[][] = [['Job ID', 'Homeowner', 'Street', 'City', 'Status', 'Stage', 'Build date', 'Completed on', 'Crew', 'Total value', 'Rep', 'Problems reported', 'Open problems']];
  for (const r of d.jobRows.filter((x) => SOLD_STAGES.includes(x.j.stage) || x.builtOn)) {
    buildsSheet.push([r.j.id, `${r.c.firstName} ${r.c.lastName}`.trim(), r.p.street, r.p.city, BUILT_STAGES.includes(r.j.stage) ? 'Built' : SOLD_STAGES.includes(r.j.stage) ? 'Scheduled' : 'Built (since moved)', STAGE_LABELS[r.j.stage], date(r.j.buildDate), date(r.builtOn), r.crewNames, money(r.j.totalValueCents), d.name(r.c.assignedRepId), r.problems, r.openProblems]);
  }

  const problemsSheet: Cell[][] = [['Problem', 'Job ID', 'Homeowner', 'Street', 'Kind', 'What was wrong', 'Reported by', 'Reported on', 'For', 'Status', 'Fixed by', 'Fixed on', 'What was done']];
  for (const i of d.is) {
    const r = d.jobRows.find((x) => x.j.id === i.jobId);
    problemsSheet.push([i.id, i.jobId, r ? `${r.c.firstName} ${r.c.lastName}`.trim() : '', r?.p.street ?? '', ISSUE_KIND_LABELS[i.kind], i.description, d.name(i.createdById), date(localDay(i.createdAt)), i.assignedToId ? d.name(i.assignedToId) : 'Any crew', i.status === 'open' ? 'Open' : 'Fixed', d.name(i.fixedById), date(localDay(i.fixedAt)), i.fixNote ?? '']);
  }

  const sheets: SheetSpec[] = [
    { name: 'Summary', rows: sum, widths: [36, 16, 16, 16, 18], charts },
    { name: 'Monthly', rows: monthly, widths: [12, 11, 11, 14, 16, 16, 18, 20, 17], table: true },
    { name: 'Contacts', rows: contactsSheet, widths: [10, 14, 16, 15, 26, 15, 18, 14, 26, 14, 7, 8, 6, 9, 12], table: true },
    { name: 'Jobs', rows: jobsSheet, widths: [8, 10, 24, 26, 14, 18, 15, 14, 24, 13, 10, 20, 16, 13, 13, 12, 10, 12, 12, 20, 12, 13, 12], table: true },
    { name: 'Builds', rows: buildsSheet, widths: [8, 24, 26, 14, 18, 24, 12, 13, 20, 13, 18, 16, 13], table: true },
    { name: 'Problems', rows: problemsSheet, widths: [9, 8, 24, 26, 18, 40, 18, 12, 18, 9, 18, 12, 40], table: true },
  ];
  return buildXlsx(sheets, { title: `${company} ${q.label} report`, author: company });
}
