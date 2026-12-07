import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactBody, makeApp, OWNER, REP } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
const csv = fs.readFileSync('tests/fixtures/pipedrive-people.csv', 'utf8');
beforeAll(async () => {
  t = await makeApp();
  // Existing contacts that rows 4 (same phone) and 5 (same address) duplicate.
  await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Linda', lastName: 'Carter-Old', phone: '919-555-0104', street: '1 Elsewhere Rd', zip: '27601' }));
  await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Rob', lastName: 'Hayes', phone: '919-222-3333', street: '300 Maple Avenue', city: 'Apex', zip: '27502' }));
});
afterAll(() => t.close());

describe('Pipedrive CSV import', () => {
  let mapping: Record<string, number>;

  it('previews 10 rows with a suggested mapping', async () => {
    const res = await t.as(OWNER).post('/api/import/preview', { csv });
    expect(res.status).toBe(200);
    expect(res.json.totalRows).toBe(12);
    expect(res.json.preview).toHaveLength(10);
    mapping = res.json.mapping;
    expect(Object.keys(mapping)).toEqual(expect.arrayContaining(['fullName', 'phone', 'email', 'street', 'city', 'state', 'zip', 'owner']));
  });

  it('flags duplicates (existing and within the file) and bad rows', async () => {
    const rows = (await t.as(OWNER).post('/api/import/check', { csv, mapping })).json;
    const byRow = Object.fromEntries(rows.map((r: { row: number }) => [r.row, r]));
    expect(byRow[4].duplicates[0]).toMatchObject({ reasons: ['phone'] });
    expect(byRow[5].duplicates[0]).toMatchObject({ reasons: ['address'] });
    expect(byRow[6].duplicates[0]).toMatchObject({ inFileRow: 1, reasons: ['address'] });
    expect(byRow[8].error).toContain('First name');
    expect(byRow[9].error).toContain('ZIP');
    expect(byRow[10].error).toContain('Street');
    // Row 7 has no phone, which is allowed.
    for (const r of [1, 2, 3, 7, 11, 12]) expect(byRow[r]).toMatchObject({ valid: true, duplicates: [] });
  });

  it('imports good rows, skips duplicates by default, reports every failure', async () => {
    const res = await t.as(OWNER).post('/api/import/commit', { csv, mapping, decisions: { 5: 'import' } });
    const s = res.json;
    expect(s.imported.map((r: { row: number }) => r.row)).toEqual([1, 2, 3, 5, 7, 11, 12]);
    expect(s.skipped.map((r: { row: number }) => r.row)).toEqual([4, 6]);
    expect(s.failed.map((r: { row: number }) => r.row)).toEqual([8, 9, 10]);
    expect(s.failed.every((f: { reason: string }) => f.reason.length > 0)).toBe(true);
    expect(s.imported.length + s.skipped.length + s.failed.length).toBe(12);
    expect(s.warnings.map((w: { message: string }) => w.message).join(' ')).toContain('Unknown Person');

    const list = (await t.as(OWNER).get('/api/contacts')).json;
    const marcus = list.find((c: { lastName: string; firstName: string }) => c.firstName === 'Marcus' && c.lastName === 'Bell');
    expect(marcus).toMatchObject({ phone: '919-555-0101', email: 'marcus.bell@example.com', leadSource: 'door_knock', assignedRepId: REP });
    expect(marcus.properties[0]).toMatchObject({ street: '1204 Oak Ridge Dr', city: 'Raleigh', state: 'NC', zip: '27609' });
    expect(marcus.properties[0].jobs[0].stage).toBe('new_lead');
    const greg = list.find((c: { firstName: string }) => c.firstName === 'Greg');
    expect(greg).toMatchObject({ lastName: "O'Neil", leadSource: 'other', assignedRepId: OWNER });
    const tanya = list.find((c: { firstName: string }) => c.firstName === 'Tanya');
    expect(tanya.properties[0]).toMatchObject({ street: '88 Pine Hollow Ln', city: 'Cary' });
    const james = list.find((c: { firstName: string }) => c.firstName === 'James');
    expect(james.properties[0].state).toBe('NC');
  });

  it('without a lead source mapping every contact gets "other"', async () => {
    const t2 = await import('./helpers').then((h) => h.makeApp());
    const { leadSource: _drop, ...noSource } = mapping as Record<string, number>;
    const s = (await t2.as(OWNER).post('/api/import/commit', { csv, mapping: noSource })).json;
    const list = (await t2.as(OWNER).get('/api/contacts')).json;
    expect(s.imported.length).toBeGreaterThan(0);
    expect(list.every((c: { leadSource: string }) => c.leadSource === 'other')).toBe(true);
    await t2.close();
  });

  it('is owner only', async () => {
    expect((await t.as(REP).post('/api/import/preview', { csv })).status).toBe(403);
  });
});
