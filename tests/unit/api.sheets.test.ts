import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactBody, makeApp, OWNER, REP } from './helpers';

/* Live spreadsheet feeds (Settings → Live spreadsheet). */

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

const parse = (text: string) => text.trim().split('\r\n').map((l) => l.split(','));
const get = async (url: string) => {
  const res = await t.app.inject({ method: 'GET', url: new URL(url).pathname });
  return { status: res.statusCode, text: res.body, type: res.headers['content-type'] };
};

describe('spreadsheet links', () => {
  it('are off until an owner turns them on; only owners manage them', async () => {
    expect((await t.as(OWNER).get('/api/settings/sheets')).json).toMatchObject({ on: false, links: [] });
    expect((await t.as(REP).get('/api/settings/sheets')).status).toBe(403);
    expect((await t.as(REP).post('/api/settings/sheets/new-link')).status).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/public/sheet/anything/jobs.csv' })).statusCode).toBe(404);
  });

  it('serve contacts, jobs, builds, monthly and stages as CSV, without phones unless asked', async () => {
    const crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
    const c = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Sheila', lastName: 'Sheet', phone: '919-555-0177', email: 's@example.com', street: '7 Grid Ln' }))).json;
    const evil = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: '=HYPERLINK("http://x")', lastName: 'Comma, "Quote"' }))).json;
    await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { totalValue: '14500', crewUserIds: [crew], buildDate: '2027-01-08' });
    await t.as(OWNER).post(`/api/jobs/${c.jobId}/stage`, { stage: 'build_complete' });
    await t.as(OWNER).post(`/api/jobs/${c.jobId}/issues`, { kind: 'leak', description: 'drip' });

    const on = (await t.as(OWNER).post('/api/settings/sheets/new-link')).json;
    expect(on.on).toBe(true);
    const link = (s: string) => on.links.find((l: { sheet: string }) => l.sheet === s).url as string;
    expect(on.links.map((l: { sheet: string }) => l.sheet)).toEqual(['contacts', 'jobs', 'builds', 'monthly', 'stages']);

    const contacts = await get(link('contacts'));
    expect(contacts.status).toBe(200);
    expect(contacts.type).toContain('text/csv');
    expect(contacts.text).not.toContain('555-0177');
    expect(contacts.text).not.toContain('s@example.com');
    expect(contacts.text).toContain('Sheila,Sheet');
    // Text typed into the CRM can't become a formula, and commas/quotes are escaped.
    expect(contacts.text).toContain(`"'=HYPERLINK(""http://x"")","Comma, ""Quote"""`);
    expect(evil.id).toBeGreaterThan(0);

    await t.as(OWNER).put('/api/settings/sheets', { contactInfo: true });
    expect((await get(link('contacts'))).text).toContain('919-555-0177');

    const jobs = parse((await get(link('jobs'))).text);
    const head = jobs[0];
    const row = jobs.find((r) => r[0] === String(c.jobId))!;
    expect(row[head.indexOf('Stage')]).toBe('Build complete');
    expect(row[head.indexOf('Total value')]).toBe('14500.00');
    expect(row[head.indexOf('Crew')]).toBe('Carl Crew');
    expect(row[head.indexOf('Open problems')]).toBe('1');

    const builds = parse((await get(link('builds'))).text);
    const b = builds.find((r) => r[0] === String(c.jobId))!;
    expect(b[builds[0].indexOf('Status')]).toBe('Built');
    expect(b[builds[0].indexOf('Completed on')]).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const monthly = parse((await get(link('monthly'))).text);
    expect(monthly[0]).toEqual(['Month', 'New leads', 'Jobs sold', 'Value sold', 'Builds completed', 'Jobs paid in full', 'Deposits paid online', 'Problems reported']);
    const thisMonth = monthly.find((r) => r[0] === new Date().toISOString().slice(0, 7))!;
    expect(Number(thisMonth[1])).toBeGreaterThanOrEqual(2);
    expect(thisMonth[4]).toBe('1');
    expect(thisMonth[7]).toBe('1');

    const stages = parse((await get(link('stages'))).text);
    expect(stages.find((r) => r[0] === 'Build complete')).toEqual(['Build complete', '1', '14500.00']);

    // A new link: the old one stops working at once. Turning off stops both.
    const next = (await t.as(OWNER).post('/api/settings/sheets/new-link')).json;
    expect((await get(link('jobs'))).status).toBe(404);
    const nextJobs = next.links.find((l: { sheet: string }) => l.sheet === 'jobs').url;
    expect((await get(nextJobs)).status).toBe(200);
    await t.as(OWNER).del('/api/settings/sheets');
    expect((await get(nextJobs)).status).toBe(404);
  });
});
