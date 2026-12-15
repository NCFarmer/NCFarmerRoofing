import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STAGES } from '../../shared/constants';
import { contactBody, makeApp, OWNER, OWNER2, REP } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

async function newJob(rep = REP) {
  const c = await t.as(OWNER).post('/api/contacts', contactBody({ assignedRepId: rep }));
  return c.json.jobId as number;
}

describe('stage moves', () => {
  it('moves to every stage and logs each move with the user', async () => {
    const jobId = await newJob();
    for (const s of [...STAGES].reverse()) {
      const res = await t.as(OWNER2).post(`/api/jobs/${jobId}/stage`, { stage: s });
      expect(res.status).toBe(200);
      expect(res.json.stage).toBe(s);
    }
    const job = await t.as(OWNER).get(`/api/jobs/${jobId}`);
    // One row at creation plus one per move (new_lead is last, so one move per other stage + the final move back).
    const moves = job.json.history.filter((h: { fromStage: string | null }) => h.fromStage !== null);
    expect(moves).toHaveLength(STAGES.length);
    expect(moves.every((h: { userName: string }) => h.userName === 'David McPherson')).toBe(true);
    expect(job.json.history[0]).toMatchObject({ fromStage: 'follow_up_soon', toStage: 'new_lead' });
  });

  it('ignores a move to the current stage', async () => {
    const jobId = await newJob();
    await t.as(OWNER).post(`/api/jobs/${jobId}/stage`, { stage: 'new_lead' });
    expect((await t.as(OWNER).get(`/api/jobs/${jobId}`)).json.history).toHaveLength(1);
  });

  it('rejects unknown stages', async () => {
    const jobId = await newJob();
    expect((await t.as(OWNER).post(`/api/jobs/${jobId}/stage`, { stage: 'nope' })).status).toBe(400);
  });

  it('runs the Denied actions', async () => {
    const jobId = await newJob();
    await t.as(OWNER).post(`/api/jobs/${jobId}/stage`, { stage: 'denied' });
    const appeal = await t.as(OWNER).post(`/api/jobs/${jobId}/denied-action`, { action: 'appeal' });
    expect(appeal.json).toMatchObject({ stage: 'denied', deniedAction: 'appeal' });
    const re = await t.as(OWNER).post(`/api/jobs/${jobId}/denied-action`, { action: 're-inspection' });
    expect(re.json).toMatchObject({ stage: 'adjuster_meeting_scheduled', deniedAction: 're-inspection' });
    expect((await t.as(OWNER).post(`/api/jobs/${jobId}/denied-action`, { action: 'lost' })).status).toBe(400);
    await t.as(OWNER).post(`/api/jobs/${jobId}/stage`, { stage: 'denied' });
    const lost = await t.as(OWNER).post(`/api/jobs/${jobId}/denied-action`, { action: 'lost' });
    expect(lost.json.stage).toBe('closed_lost');
  });

  it('reopens Closed: no damage to New lead', async () => {
    const jobId = await newJob();
    expect((await t.as(OWNER).post(`/api/jobs/${jobId}/reopen`)).status).toBe(400);
    await t.as(OWNER).post(`/api/jobs/${jobId}/stage`, { stage: 'closed_no_damage' });
    expect((await t.as(OWNER).post(`/api/jobs/${jobId}/reopen`)).json.stage).toBe('new_lead');
  });

  it('saves insurance fields', async () => {
    const jobId = await newJob();
    const res = await t.as(OWNER).put(`/api/jobs/${jobId}`, {
      insuranceCompany: 'State Farm',
      claimNumber: 'CLM-1',
      dateOfLoss: '2026-05-01',
      adjusterMeetingDate: '2026-06-01T15:00:00.000Z',
      claimDecision: 'approved',
      acvReceived: true,
      crewUserIds: [1, 1, 2],
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ insuranceCompany: 'State Farm', claimNumber: 'CLM-1', claimDecision: 'approved', acvReceived: true, crewUserIds: [1, 2] });
  });
});

describe('board order', () => {
  it('lists the job moved into a stage most recently first', async () => {
    const a = (await t.as(OWNER).post('/api/contacts', contactBody())).json.jobId;
    const b = (await t.as(OWNER).post('/api/contacts', contactBody())).json.jobId;
    await t.as(OWNER).post(`/api/jobs/${a}/stage`, { stage: 'claim_filed' });
    await new Promise((r) => setTimeout(r, 5));
    await t.as(OWNER).post(`/api/jobs/${b}/stage`, { stage: 'claim_filed' });
    const ids = (await t.as(OWNER).get('/api/jobs')).json.filter((j: { stage: string }) => j.stage === 'claim_filed').map((j: { id: number }) => j.id);
    expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(a));
  });
});
