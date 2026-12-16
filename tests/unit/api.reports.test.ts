import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { contacts, reports } from '../../server/db/schema';
import { makeDueReports } from '../../server/routes/reports';
import { prevQuarter, quarter, quarterOf } from '../../server/lib/quarterly';
import { today } from '../../server/lib/jobs';
import { contactBody, makeApp, OWNER, REP } from './helpers';

/* Quarterly Excel reports (Settings → Quarterly reports). */

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

const isXlsx = (body: Buffer) => body.subarray(0, 2).toString() === 'PK';

describe('quarters', () => {
  it('know their dates and labels', () => {
    expect(quarter(2026, 4)).toMatchObject({ period: '2026-Q4', label: 'Q4 2026', start: '2026-10-01', end: '2026-12-31', range: 'Oct 1 – Dec 31, 2026' });
    expect(quarter(2028, 1).end).toBe('2028-03-31');
    expect(quarterOf('2026-05-15').period).toBe('2026-Q2');
    expect(prevQuarter(quarter(2027, 1)).period).toBe('2026-Q4');
  });
});

describe('quarterly reports', () => {
  it('are for owners only', async () => {
    expect((await t.as(REP).get('/api/reports')).status).toBe(403);
    expect((await t.as(REP).get('/api/reports/current.xlsx')).status).toBe(403);
    expect((await t.as(REP).post('/api/reports', { period: '2026-Q1' })).status).toBe(403);
  });

  it('this quarter so far downloads as an Excel file', async () => {
    await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Quinn' }));
    const res = (await t.as(OWNER).get('/api/reports/current.xlsx')).raw;
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(String(res.headers['content-disposition'])).toMatch(/attachment; filename=".*Q\d \d{4} report \(to \d{4}-\d{2}-\d{2}\)\.xlsx"/);
    expect(isXlsx(res.rawPayload)).toBe(true);
  });

  it('are made by themselves for finished quarters (once), and can be made again or for an earlier quarter', async () => {
    // A contact added last quarter: last quarter's report is due.
    const last = prevQuarter(quarterOf(today()));
    const c = (await t.as(OWNER).post('/api/contacts', contactBody())).json;
    t.app.ctx.db.update(contacts).set({ createdAt: `${last.start}T15:00:00.000Z` }).where(eq(contacts.id, c.id)).run();
    expect(await makeDueReports(t.app.ctx)).toEqual([last.period]);
    expect(await makeDueReports(t.app.ctx)).toEqual([]);

    const list = (await t.as(OWNER).get('/api/reports')).json;
    expect(list.current.period).toBe(quarterOf(today()).period);
    expect(list.reports).toEqual([expect.objectContaining({ period: last.period, label: last.label })]);
    expect(list.missing.map((m: { period: string }) => m.period)).not.toContain(last.period);

    const file = await t.as(OWNER).get(`/api/reports/${list.reports[0].id}/file`);
    expect(file.status).toBe(200);
    expect(isXlsx(file.raw.rawPayload)).toBe(true);

    // Make again: same quarter, new file, old file gone.
    const before = t.app.ctx.db.select().from(reports).all()[0];
    expect((await t.as(OWNER).post('/api/reports', { period: last.period })).status).toBe(200);
    const after = t.app.ctx.db.select().from(reports).all();
    expect(after).toHaveLength(1);
    expect(after[0].fileKey).not.toBe(before.fileKey);
    expect(await t.app.ctx.storage.exists(before.fileKey)).toBe(false);

    const older = prevQuarter(last);
    expect((await t.as(OWNER).post('/api/reports', { period: older.period })).status).toBe(200);
    expect((await t.as(OWNER).post('/api/reports', { period: quarterOf(today()).period })).status).toBe(400);
    expect((await t.as(OWNER).post('/api/reports', { period: '2001-Q1' })).status).toBe(400);
    expect((await t.as(OWNER).post('/api/reports', { period: 'nope' })).status).toBe(400);
  });
});
