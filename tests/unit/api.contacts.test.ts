import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactBody, makeApp, OWNER, REP } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

describe('contacts API', () => {
  it('seeds the three starting users', async () => {
    const res = await t.as(OWNER).get('/api/users');
    expect(res.json.map((u: { name: string; role: string; username: string }) => `${u.name}:${u.role}:${u.username}`)).toEqual([
      'David McPherson:owner:david',
      'Nicholas Falk:owner:nicholas',
      'Paxton Merriss:rep:paxton',
    ]);
  });

  it('requires the fields marked * and says which are missing', async () => {
    const res = await t.as(OWNER).post('/api/contacts', { firstName: 'A' });
    expect(res.status).toBe(400);
    expect(res.json.message).toContain('Lead source');
    expect(res.json.message).not.toContain('Last name');
    expect(res.json.message).not.toContain('Phone');
    expect(res.json.fields).toMatchObject({ street: 'required', zip: 'required' });
    expect(res.json.fields.lastName).toBeUndefined();
    expect(res.json.fields.phone).toBeUndefined();
  });

  it('saves a contact with no last name or phone, and still rejects a phone that is too short', async () => {
    const res = await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Mike', lastName: '', phone: '', street: '9 Nophone Ct', zip: '27601' }));
    expect(res.status).toBe(200);
    const saved = await t.as(OWNER).get(`/api/contacts/${res.json.id}`);
    expect(saved.json).toMatchObject({ firstName: 'Mike', lastName: '', phone: '' });
    // Two contacts without a phone are not duplicates of each other.
    const dup = await t.as(OWNER).post('/api/contacts/check-duplicates', { phone: '', street: '10 Other Ct', city: 'Raleigh', zip: '27601' });
    expect(dup.json).toEqual([]);
    const board = await t.as(OWNER).get('/api/jobs');
    expect(board.json.some((j: { homeownerName: string }) => j.homeownerName === 'Mike')).toBe(true);
    const short = await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Bad', phone: '123', street: '11 Short Ct', zip: '27601' }));
    expect(short.status).toBe(400);
    expect(short.json.fields).toMatchObject({ phone: 'enter at least 7 digits' });
  });

  it('creates a contact with its first property and a New lead job', async () => {
    const res = await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Ann', lastName: 'Lee', phone: '919-555-1234', street: '12 Oak Street', zip: '27601' }));
    expect(res.status).toBe(200);
    const detail = await t.as(OWNER).get(`/api/contacts/${res.json.id}`);
    expect(detail.json.properties).toHaveLength(1);
    expect(detail.json.properties[0].jobs).toHaveLength(1);
    expect(detail.json.properties[0].jobs[0].stage).toBe('new_lead');
  });

  it('warns about duplicates by phone and by address, and saves anyway when asked', async () => {
    const byPhone = await t.as(OWNER).post('/api/contacts', contactBody({ phone: '(919) 555 1234' }));
    expect(byPhone.status).toBe(409);
    expect(byPhone.json.duplicates[0]).toMatchObject({ name: 'Ann Lee', reasons: ['phone'] });
    const byAddress = await t.as(OWNER).post('/api/contacts', contactBody({ street: '12 oak st.', zip: '27601' }));
    expect(byAddress.status).toBe(409);
    expect(byAddress.json.duplicates[0].reasons).toEqual(['address']);
    const forced = await t.as(OWNER).post('/api/contacts', contactBody({ street: '12 oak st.', zip: '27601', force: true }));
    expect(forced.status).toBe(200);
  });

  it('searches by name, phone and address, and combines filters', async () => {
    const c = await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Zelda', lastName: 'Quill', phone: '336-777-8899', street: '5 Lighthouse Rd', city: 'Wilmington', zip: '28401', stormTag: 'Coast-2026', leadSource: 'online' }));
    const ids = (r: { json: { id: number }[] }) => r.json.map((x) => x.id);
    expect(ids(await t.as(OWNER).get('/api/contacts?q=zelda'))).toEqual([c.json.id]);
    expect(ids(await t.as(OWNER).get('/api/contacts?q=7778899'))).toEqual([c.json.id]);
    expect(ids(await t.as(OWNER).get('/api/contacts?q=lighthouse'))).toEqual([c.json.id]);
    expect(ids(await t.as(OWNER).get('/api/contacts?q=(336)%20777'))).toEqual([c.json.id]);
    // Letters mixed with digits are not a phone search.
    expect(ids(await t.as(OWNER).get('/api/contacts?q=x7778899'))).toEqual([]);
    expect(ids(await t.as(OWNER).get('/api/contacts?storm=Coast-2026&source=online'))).toEqual([c.json.id]);
    expect(ids(await t.as(OWNER).get('/api/contacts?storm=Coast-2026&source=referral'))).toEqual([]);
    expect(ids(await t.as(OWNER).get(`/api/contacts?storm=Coast-2026&rep=${REP}&stage=new_lead`))).toEqual([c.json.id]);
    expect(ids(await t.as(OWNER).get('/api/contacts?storm=Coast-2026&stage=denied'))).toEqual([]);
  });

  it('edits, archives (hidden from lists and board) and restores', async () => {
    const c = await t.as(OWNER).post('/api/contacts', contactBody());
    const edit = await t.as(OWNER).put(`/api/contacts/${c.json.id}`, contactBody({ firstName: 'Edited', phone: '919-999-0000' }));
    expect(edit.status).toBe(200);
    expect((await t.as(OWNER).get(`/api/contacts/${c.json.id}`)).json.firstName).toBe('Edited');
    await t.as(OWNER).post(`/api/contacts/${c.json.id}/archive`);
    expect((await t.as(OWNER).get('/api/contacts')).json.some((x: { id: number }) => x.id === c.json.id)).toBe(false);
    expect((await t.as(OWNER).get('/api/jobs')).json.some((j: { contactId: number }) => j.contactId === c.json.id)).toBe(false);
    expect((await t.as(OWNER).get('/api/contacts?archived=1')).json.some((x: { id: number }) => x.id === c.json.id)).toBe(true);
    // Searching by name still finds it (marked archived), after the active matches.
    const active = await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Edited' }));
    const found = (await t.as(OWNER).get('/api/contacts?q=Edited')).json as { id: number; archived: boolean }[];
    expect(found.find((x) => x.id === c.json.id)).toMatchObject({ archived: true });
    expect(found.findIndex((x) => x.id === active.json.id)).toBeLessThan(found.findIndex((x) => x.id === c.json.id));
    await t.as(OWNER).post(`/api/contacts/${c.json.id}/restore`);
    expect((await t.as(OWNER).get('/api/contacts')).json.some((x: { id: number }) => x.id === c.json.id)).toBe(true);
  });

  it('adds a property (with a job) and a second job to a property', async () => {
    const c = await t.as(OWNER).post('/api/contacts', contactBody());
    const p = await t.as(OWNER).post(`/api/contacts/${c.json.id}/properties`, { street: '9 Second Home Ln', city: 'Boone', state: 'nc', zip: '28607' });
    expect(p.status).toBe(200);
    const j = await t.as(OWNER).post(`/api/properties/${p.json.propertyId}/jobs`);
    expect(j.status).toBe(200);
    const detail = await t.as(OWNER).get(`/api/contacts/${c.json.id}`);
    expect(detail.json.properties).toHaveLength(2);
    expect(detail.json.properties[1].state).toBe('NC');
    expect(detail.json.properties[1].jobs).toHaveLength(2);
  });
});
