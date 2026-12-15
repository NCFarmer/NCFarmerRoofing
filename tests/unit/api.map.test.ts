import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mapStatus } from '../../shared/constants';
import { contactBody, makeApp, OWNER, REP } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
let crew: number;
beforeAll(async () => {
  t = await makeApp();
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
});
afterAll(() => t.close());

describe('marker colour', () => {
  it('is green from Build complete onward, grey only when every job ended without a build, otherwise blue', () => {
    for (const s of ['build_complete', 'completion_docs_sent', 'depreciation_received', 'paid_in_full']) expect(mapStatus([s])).toBe('built');
    for (const s of ['new_lead', 'job_scheduled', 'acv_received']) expect(mapStatus([s])).toBe('open');
    // Follow up soon is a warm lead (orange) unless the house has something further along.
    expect(mapStatus(['follow_up_soon'])).toBe('warm');
    expect(mapStatus(['follow_up_soon', 'denied'])).toBe('warm');
    expect(mapStatus(['follow_up_soon', 'claim_filed'])).toBe('open');
    for (const s of ['closed_lost', 'denied']) expect(mapStatus([s])).toBe('closed');
    expect(mapStatus(['closed_no_damage', 'closed_lost'])).toBe('closed');
    expect(mapStatus(['closed_lost', 'new_lead'])).toBe('open');
    expect(mapStatus(['new_lead', 'paid_in_full'])).toBe('built');
  });
});

describe('jobs map API', () => {
  it('lists every active homeowner\'s properties with their jobs, for every role', async () => {
    const a = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Mapped', lat: 35.5, lng: -78.5 }))).json;
    await t.as(OWNER).post(`/api/properties/${a.propertyId}/jobs`);
    await t.as(OWNER).post(`/api/jobs/${a.jobId}/stage`, { stage: 'completion_docs_sent' });
    const archived = (await t.as(OWNER).post('/api/contacts', contactBody())).json;
    await t.as(OWNER).post(`/api/contacts/${archived.id}/archive`);

    expect((await t.as(crew).get('/api/map')).status).toBe(403);
    for (const who of [OWNER, REP]) {
      const res = await t.as(who).get('/api/map');
      expect(res.status).toBe(200);
      const entry = res.json.find((p: { propertyId: number }) => p.propertyId === a.propertyId);
      expect(entry).toMatchObject({ homeownerName: expect.stringContaining('Mapped'), lat: 35.5, lng: -78.5 });
      expect(entry.jobs.map((j: { stage: string }) => j.stage)).toEqual(['completion_docs_sent', 'new_lead']);
      expect(res.json.some((p: { contactId: number }) => p.contactId === archived.id)).toBe(false);
    }
  });

  it('anyone may fill in a missing location; only editors can change an existing one', async () => {
    const c = (await t.as(OWNER).post('/api/contacts', contactBody())).json;
    const rep2 = (await t.as(OWNER).post('/api/users', { name: 'Rhea Rep', role: 'rep' })).json.id;
    expect((await t.as(rep2).patch(`/api/properties/${c.propertyId}/location`, { lat: 35.1, lng: -78.1 })).status).toBe(200);
    // Once filled in, a non-editor's save changes nothing (it's answered with the saved location).
    const again = await t.as(rep2).patch(`/api/properties/${c.propertyId}/location`, { lat: 36, lng: -79 });
    expect(again.json).toMatchObject({ lat: 35.1, lng: -78.1 });
    expect((await t.as(OWNER).patch(`/api/properties/${c.propertyId}/location`, { lat: 36, lng: -79 })).status).toBe(200);
    expect((await t.as(OWNER).get(`/api/contacts/${c.id}`)).json.properties[0]).toMatchObject({ lat: 36, lng: -79 });
  });
});
