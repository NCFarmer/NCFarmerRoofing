import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactBody, makeApp, OWNER, photoForm, REP } from './helpers';
import { today } from '../../server/lib/jobs';

let t: Awaited<ReturnType<typeof makeApp>>;
let rep2: number;
let crew: number;
beforeAll(async () => {
  t = await makeApp();
  rep2 = (await t.as(OWNER).post('/api/users', { name: 'Rita Rep', role: 'rep' })).json.id;
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
});
afterAll(() => t.close());

const year = new Date().getFullYear();
async function paidJob(rep: number, jobType: string, value: string | null, paidAt?: string) {
  const c = (await t.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: rep }))).json;
  const res = await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { jobType, totalValue: value, paidInFull: true, ...(paidAt ? { paidAt } : {}) });
  expect(res.status).toBe(200);
  return c;
}

describe('job value fields', () => {
  it('saves type and value in cents, and sets the paid date when Paid in full is ticked', async () => {
    const c = (await t.as(OWNER).post('/api/contacts', contactBody())).json;
    const res = await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { jobType: 'retail', totalValue: '$14,500.50' });
    expect(res.json).toMatchObject({ jobType: 'retail', totalValueCents: 1450050, paidAt: null });
    const paid = await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { paidInFull: true });
    expect(paid.json).toMatchObject({ paidAt: today(), soldAt: today() });
    const dated = await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { paidAt: '2026-03-02' });
    expect(dated.json.paidAt).toBe('2026-03-02');
    const unpaid = await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { paidInFull: false });
    expect(unpaid.json).toMatchObject({ paidInFull: false, paidAt: null });
    expect(unpaid.json.soldAt).toBeNull(); // the deposit date that tick filled in goes too
    expect((await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { totalValue: 'lots' })).status).toBe(400);
    expect((await t.as(OWNER).put(`/api/jobs/${c.jobId}`, { jobType: 'cash' })).status).toBe(400);
  });

  it('moving to Paid in full / Closed ticks Paid in full with today\'s date', async () => {
    // Assigned to an owner so it stays out of the reps' revenue checks below (it has no value).
    const c = (await t.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: OWNER }))).json;
    const res = await t.as(OWNER).post(`/api/jobs/${c.jobId}/stage`, { stage: 'paid_in_full' });
    expect(res.json).toMatchObject({ stage: 'paid_in_full', paidInFull: true, paidAt: today() });
  });
});

describe('deposit date', () => {
  it('is set when a job first reaches Job scheduled, kept afterwards, and can be typed in', async () => {
    const t3 = await makeApp();
    const c = (await t3.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: REP }))).json;
    await t3.as(OWNER).put(`/api/jobs/${c.jobId}`, { totalValue: '12000' });
    expect((await t3.as(OWNER).post(`/api/jobs/${c.jobId}/stage`, { stage: 'acv_received' })).json.soldAt).toBeNull();
    expect((await t3.as(OWNER).get('/api/revenue?period=all')).json.company.totalCents).toBe(0);
    expect((await t3.as(OWNER).post(`/api/jobs/${c.jobId}/stage`, { stage: 'job_scheduled' })).json.soldAt).toBe(today());
    expect((await t3.as(OWNER).get('/api/revenue?period=all')).json.company).toMatchObject({ totalCents: 1200000, jobs: 1 });
    // Everyone is told who leads the current quarter (the name only); a tie names both.
    const q = Math.floor(new Date().getMonth() / 3) + 1;
    expect((await t3.as(OWNER).get('/api/revenue')).json).toMatchObject({ leaders: ['Paxton Merriss'], leadingQuarter: `Q${q} ${new Date().getFullYear()}` });
    const other = (await t3.as(OWNER).post('/api/users', { name: 'Rita Rep', role: 'rep' })).json.id;
    expect((await t3.as(other).get('/api/revenue?period=all')).json).toMatchObject({ leaders: ['Paxton Merriss'], company: null });
    const c2 = (await t3.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: other }))).json;
    await t3.as(OWNER).put(`/api/jobs/${c2.jobId}`, { totalValue: '12000', soldAt: today() });
    expect((await t3.as(REP).get('/api/revenue')).json.leaders).toEqual(['Paxton Merriss', 'Rita Rep']);
    await t3.as(OWNER).put(`/api/jobs/${c2.jobId}`, { totalValue: '1' });
    // Counted in the quarter of the deposit date, not of the day it is paid off.
    expect((await t3.as(OWNER).put(`/api/jobs/${c.jobId}`, { soldAt: '2026-03-30' })).json.soldAt).toBe('2026-03-30');
    const paid = (await t3.as(OWNER).post(`/api/jobs/${c.jobId}/stage`, { stage: 'paid_in_full' })).json;
    expect(paid).toMatchObject({ soldAt: '2026-03-30', paidAt: today() });
    expect((await t3.as(OWNER).get('/api/revenue?period=quarter&year=2026&quarter=1')).json.company.totalCents).toBe(1200000);
    expect((await t3.as(OWNER).get('/api/revenue?period=quarter&year=2026&quarter=2')).json.company.totalCents).toBe(0);
    // A job that ends up lost or denied stops counting.
    await t3.as(OWNER).post(`/api/jobs/${c.jobId}/stage`, { stage: 'closed_lost' });
    expect((await t3.as(OWNER).get('/api/revenue?period=all')).json.company.totalCents).toBe(100);
    expect((await t3.as(OWNER).put(`/api/jobs/${c.jobId}`, { soldAt: 'soon' })).status).toBe(400);
    await t3.close();
  });
});

describe('deleting a job', () => {
  it('removes an extra job with its photos, but never the only one', async () => {
    const c = (await t.as(OWNER).post('/api/contacts', contactBody())).json;
    expect((await t.as(OWNER).del(`/api/jobs/${c.jobId}`)).status).toBe(400);
    const extra = (await t.as(OWNER).post(`/api/properties/${c.propertyId}/jobs`)).json.jobId;
    await t.as(OWNER).post(`/api/jobs/${extra}/photos`, photoForm('roof-4.jpg'));
    expect((await t.as(crew).del(`/api/jobs/${extra}`)).status).toBe(403);
    expect((await t.as(OWNER).del(`/api/jobs/${extra}`)).status).toBe(200);
    expect((await t.as(OWNER).get(`/api/jobs/${extra}`)).status).toBe(404);
    expect((await t.as(OWNER).get(`/api/contacts/${c.id}`)).json.properties[0].jobs).toHaveLength(1);
  });
});

describe('YTD revenue', () => {
  beforeAll(async () => {
    await paidJob(REP, 'insurance', '10000', `${year}-01-01`);
    await paidJob(REP, 'retail', '2500.50', `${year}-06-15`);
    await paidJob(rep2, 'insurance', '7000', `${year}-12-31`);
    await paidJob(REP, 'insurance', '99999', `${year - 1}-12-31`); // last year: not counted
    await paidJob(REP, 'retail', null, `${year}-02-01`); // paid, no value entered
    const unpaid = (await t.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: REP }))).json;
    await t.as(OWNER).put(`/api/jobs/${unpaid.jobId}`, { totalValue: '5000' }); // not paid: not counted
  });

  it('owners see every rep and the company total, Jan 1 to Dec 31', async () => {
    const r = (await t.as(OWNER).get('/api/revenue')).json;
    expect(r.year).toBe(year);
    expect(r.company).toMatchObject({ insuranceCents: 1700000, retailCents: 250050, totalCents: 1950050 });
    const pax = r.reps.find((x: { id: number }) => x.id === REP);
    expect(pax).toMatchObject({ insuranceCents: 1000000, retailCents: 250050, totalCents: 1250050, jobs: 3 });
    expect(r.reps.find((x: { id: number }) => x.id === rep2).totalCents).toBe(700000);
    expect(r.reps.some((x: { id: number }) => x.id === crew)).toBe(false);
    expect(r.missingValue).toBe(2); // Paxton's retail job and the owner's job above
    const last = (await t.as(OWNER).get(`/api/revenue?year=${year - 1}`)).json;
    expect(last.company.totalCents).toBe(9999900);
  });

  it('reps see only their own wheel; crew see none', async () => {
    const r = (await t.as(REP).get('/api/revenue')).json;
    expect(r.company).toBeNull();
    expect(r.reps.map((x: { id: number }) => x.id)).toEqual([REP]);
    expect(r.missingValue).toBe(1);
    expect(r.reps[0].totalCents).toBe(1250050);
    expect((await t.as(crew).get('/api/revenue')).status).toBe(403);
  });

  it('office staff see only their own wheel too (only owners see everyone)', async () => {
    const office = (await t.as(OWNER).post('/api/users', { name: 'Olive Office', role: 'office' })).json.id;
    const r = (await t.as(office).get('/api/revenue')).json;
    expect(r.company).toBeNull();
    expect(r.reps.map((x: { id: number }) => x.id)).toEqual([office]);
    expect(r.reps[0].totalCents).toBe(0);
  });
});

describe('revenue periods', () => {
  it('quarters cover their three months; all time covers every year', async () => {
    const t2 = await makeApp();
    const add = async (type: string, value: string, paidAt: string) => {
      const c = (await t2.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: REP }))).json;
      await t2.as(OWNER).put(`/api/jobs/${c.jobId}`, { jobType: type, totalValue: value, paidInFull: true, paidAt });
    };
    await add('insurance', '1000', '2026-01-01'); // Q1 first day
    await add('retail', '200', '2026-03-31'); // Q1 last day
    await add('insurance', '30', '2026-04-01'); // Q2
    await add('retail', '4', '2026-12-31'); // Q4 last day
    await add('insurance', '50000', '2024-07-15'); // an older year
    const get = async (qs: string) => (await t2.as(OWNER).get(`/api/revenue?${qs}`)).json;
    expect((await get('period=quarter&year=2026&quarter=1')).company).toMatchObject({ insuranceCents: 100000, retailCents: 20000, jobs: 2 });
    expect((await get('period=quarter&year=2026&quarter=2')).company.totalCents).toBe(3000);
    expect((await get('period=quarter&year=2026&quarter=3')).company.totalCents).toBe(0);
    expect((await get('period=quarter&year=2026&quarter=4')).company.totalCents).toBe(400);
    expect((await get('period=year&year=2026')).company.totalCents).toBe(123400);
    const all = await get('period=all');
    expect(all).toMatchObject({ period: 'all', from: null, to: null });
    expect(all.company).toMatchObject({ totalCents: 5123400, jobs: 5 });
    // Reps get the same periods for their own wheel.
    expect((await t2.as(REP).get('/api/revenue?period=all')).json.reps[0].totalCents).toBe(5123400);
    expect((await t2.as(OWNER).get('/api/revenue?period=quarter&year=2026&quarter=5')).status).toBe(400);
    await t2.close();
  });
});
