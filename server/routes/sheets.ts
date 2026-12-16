import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import { asc } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { contacts, deposits, issues, jobs, properties, stageChanges, users } from '../db/schema';
import { requireRole } from '../auth';
import { badRequest } from '../lib/http';
import { crewIds } from '../lib/crew';
import { siteOrigin } from './email';
import { getSetting, setSetting } from './settings';
import { BUILT_STAGES, JOB_TYPE_LABELS, LEAD_SOURCE_LABELS, SOLD_STAGES, STAGES, STAGE_LABELS } from '../../shared/constants';

/*
 * Live spreadsheet feeds. An owner turns on a private link in Settings; each feed is a CSV that
 * Google Sheets (=IMPORTDATA) or Excel (Data → From Web) pulls in and refreshes by itself.
 * Google fetches it without signing in, so the link itself is the key: it's long and random,
 * owners can replace it (the old one stops working at once) or turn it off. Phone numbers and
 * emails are left out unless an owner ticks the box.
 */

export const SHEETS = ['contacts', 'jobs', 'builds', 'monthly', 'stages'] as const;
type Sheet = (typeof SHEETS)[number];

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '');
const dollars = (cents: number | null | undefined) => (cents === null || cents === undefined ? '' : (cents / 100).toFixed(2));
const month = (iso: string | null | undefined) => (iso ? iso.slice(0, 7) : '');

function cell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v);
  // Text typed into the CRM must never run as a spreadsheet formula.
  if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-?\d+(\.\d+)?$/.test(s))) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (rows: unknown[][]) => rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

function loadAll(db: DB) {
  const us = new Map(db.select().from(users).all().map((u) => [u.id, u.name]));
  const cs = db.select().from(contacts).orderBy(asc(contacts.id)).all();
  const ps = db.select().from(properties).all();
  const js = db.select().from(jobs).orderBy(asc(jobs.id)).all();
  const is = db.select().from(issues).all();
  const ds = db.select().from(deposits).all();
  const changes = db.select().from(stageChanges).orderBy(asc(stageChanges.at)).all();
  const contactById = new Map(cs.map((c) => [c.id, c]));
  const propById = new Map(ps.map((p) => [p.id, p]));
  // The day each job first reached Build complete.
  const builtOn = new Map<number, string>();
  for (const ch of changes) if (ch.toStage === 'build_complete' && !builtOn.has(ch.jobId)) builtOn.set(ch.jobId, ch.at);
  const crewOf = (j: (typeof js)[number]) =>
    crewIds(j)
      .map((id) => us.get(id) ?? '')
      .filter(Boolean)
      .join(', ');
  const jobView = js.map((j) => {
    const p = propById.get(j.propertyId)!;
    const c = contactById.get(p.contactId)!;
    const mine = is.filter((i) => i.jobId === j.id);
    return { j, p, c, crew: crewOf(j), builtOn: builtOn.get(j.id) ?? null, problems: mine.length, openProblems: mine.filter((i) => i.status === 'open').length };
  });
  return { us, cs, ps, js, is, ds, jobView };
}

function build(db: DB, sheet: Sheet, contactInfo: boolean): string {
  const { us, cs, ps, is, ds, jobView } = loadAll(db);
  const now = Date.now();

  if (sheet === 'contacts') {
    const header = ['Contact ID', 'First name', 'Last name', ...(contactInfo ? ['Phone', 'Email'] : []), 'Lead source', 'Rep', 'Storm tag', 'Street', 'City', 'State', 'ZIP', 'Jobs', 'Archived', 'Added'];
    return csv([
      header,
      ...cs.map((c) => {
        const p = ps.filter((x) => x.contactId === c.id).sort((a, b) => a.id - b.id)[0];
        return [
          c.id,
          c.firstName,
          c.lastName,
          ...(contactInfo ? [c.phone, c.email ?? ''] : []),
          LEAD_SOURCE_LABELS[c.leadSource],
          us.get(c.assignedRepId) ?? '',
          c.stormTag ?? '',
          p?.street ?? '',
          p?.city ?? '',
          p?.state ?? '',
          p?.zip ?? '',
          jobView.filter((v) => v.c.id === c.id).length,
          c.archived,
          day(c.createdAt),
        ];
      }),
    ]);
  }

  if (sheet === 'jobs') {
    return csv([
      ['Job ID', 'Contact ID', 'Homeowner', 'Street', 'City', 'Rep', 'Lead source', 'Storm tag', 'Stage', 'Days in stage', 'Job type', 'Insurance company', 'Claim number', 'Claim decision', 'Total value', 'Deposit date', 'Paid in full', 'Paid date', 'Build date', 'Crew', 'Open problems', 'Contact archived', 'Created'],
      ...jobView.map(({ j, p, c, crew, openProblems }) => [
        j.id,
        c.id,
        `${c.firstName} ${c.lastName}`.trim(),
        p.street,
        p.city,
        us.get(c.assignedRepId) ?? '',
        LEAD_SOURCE_LABELS[c.leadSource],
        c.stormTag ?? '',
        STAGE_LABELS[j.stage],
        Math.max(0, Math.floor((now - Date.parse(j.stageEnteredAt)) / 86_400_000)),
        JOB_TYPE_LABELS[j.jobType],
        j.insuranceCompany ?? '',
        j.claimNumber ?? '',
        j.claimDecision ?? '',
        dollars(j.totalValueCents),
        j.soldAt ?? '',
        j.paidInFull,
        j.paidAt ?? '',
        j.buildDate ?? '',
        crew,
        openProblems,
        c.archived,
        day(j.createdAt),
      ]),
    ]);
  }

  if (sheet === 'builds') {
    const builds = jobView.filter((v) => SOLD_STAGES.includes(v.j.stage));
    return csv([
      ['Job ID', 'Homeowner', 'Street', 'City', 'Status', 'Stage', 'Build date', 'Completed on', 'Crew', 'Total value', 'Rep', 'Problems reported', 'Open problems'],
      ...builds.map(({ j, p, c, crew, builtOn, problems, openProblems }) => [
        j.id,
        `${c.firstName} ${c.lastName}`.trim(),
        p.street,
        p.city,
        BUILT_STAGES.includes(j.stage) ? 'Built' : 'Scheduled',
        STAGE_LABELS[j.stage],
        j.buildDate ?? '',
        day(builtOn),
        crew,
        dollars(j.totalValueCents),
        us.get(c.assignedRepId) ?? '',
        problems,
        openProblems,
      ]),
    ]);
  }

  if (sheet === 'stages') {
    return csv([
      ['Stage', 'Jobs', 'Total value'],
      ...STAGES.map((s) => {
        const here = jobView.filter((v) => v.j.stage === s && !v.c.archived);
        return [STAGE_LABELS[s], here.length, dollars(here.reduce((a, v) => a + (v.j.totalValueCents ?? 0), 0))];
      }),
    ]);
  }

  // monthly: one row per month, oldest first, ready to chart.
  const rows = new Map<string, { leads: number; sold: number; soldValue: number; built: number; paid: number; deposits: number; problems: number }>();
  const at = (m: string) => {
    if (!m) return null;
    if (!rows.has(m)) rows.set(m, { leads: 0, sold: 0, soldValue: 0, built: 0, paid: 0, deposits: 0, problems: 0 });
    return rows.get(m)!;
  };
  for (const c of cs) {
    const r = at(month(c.createdAt));
    if (r) r.leads++;
  }
  for (const v of jobView) {
    const s = at(month(v.j.soldAt));
    if (s) {
      s.sold++;
      s.soldValue += v.j.totalValueCents ?? 0;
    }
    const b = at(month(v.builtOn));
    if (b) b.built++;
    const p = at(month(v.j.paidInFull ? v.j.paidAt : null));
    if (p) p.paid++;
  }
  for (const d of ds) {
    const r = d.status === 'paid' ? at(month(d.paidAt)) : null;
    if (r) r.deposits += d.amountCents;
  }
  for (const i of is) {
    const r = at(month(i.createdAt));
    if (r) r.problems++;
  }
  return csv([
    ['Month', 'New leads', 'Jobs sold', 'Value sold', 'Builds completed', 'Jobs paid in full', 'Deposits paid online', 'Problems reported'],
    ...[...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([m, r]) => [m, r.leads, r.sold, dollars(r.soldValue), r.built, r.paid, dollars(r.deposits), r.problems]),
  ]);
}

export function sheetRoutes(app: FastifyInstance, { db }: Ctx) {
  const status = (req: FastifyRequest) => {
    const token = getSetting(db, 'sheetToken');
    const base = token ? `${siteOrigin(req)}/api/public/sheet/${token}` : null;
    return {
      on: !!token,
      contactInfo: getSetting(db, 'sheetContactInfo') === '1',
      links: base ? SHEETS.map((s) => ({ sheet: s, url: `${base}/${s}.csv` })) : [],
    };
  };

  app.get('/api/settings/sheets', async (req) => {
    requireRole(req, 'owner');
    return status(req);
  });

  // Turn on, or make a new link (the old one stops working).
  app.post('/api/settings/sheets/new-link', async (req) => {
    requireRole(req, 'owner');
    setSetting(db, 'sheetToken', crypto.randomBytes(24).toString('base64url'));
    return status(req);
  });

  app.put('/api/settings/sheets', async (req) => {
    requireRole(req, 'owner');
    const v = (req.body as { contactInfo?: unknown })?.contactInfo;
    if (typeof v !== 'boolean') throw badRequest('contactInfo must be true or false');
    setSetting(db, 'sheetContactInfo', v ? '1' : null);
    return status(req);
  });

  app.delete('/api/settings/sheets', async (req) => {
    requireRole(req, 'owner');
    setSetting(db, 'sheetToken', null);
    return status(req);
  });

  app.get('/api/public/sheet/:token/:file', async (req, reply: FastifyReply) => {
    const { token, file } = req.params as { token: string; file: string };
    const saved = getSetting(db, 'sheetToken');
    const ok = !!saved && token.length === saved.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(saved));
    const sheet = SHEETS.find((s) => `${s}.csv` === file);
    if (!ok || !sheet) return reply.code(404).type('text/plain').send('Not found');
    return reply
      .header('Cache-Control', 'no-store')
      .header('X-Robots-Tag', 'noindex')
      .type('text/csv; charset=utf-8')
      .send(build(db, sheet, getSetting(db, 'sheetContactInfo') === '1'));
  });
}
