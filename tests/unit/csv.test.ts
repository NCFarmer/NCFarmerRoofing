import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyMapping, leadSourceFrom, parseCsv, suggestMapping } from '../../server/lib/csvImport';
import { FIXTURES } from './helpers';

const csv = fs.readFileSync(path.join(FIXTURES, 'pipedrive-people.csv'), 'utf8');

describe('Pipedrive CSV mapping', () => {
  const { headers, rows } = parseCsv(csv);
  const mapping = suggestMapping(headers);
  const col = (h: string) => headers.indexOf(h);

  it('parses the export', () => {
    expect(headers).toHaveLength(18);
    expect(rows).toHaveLength(12);
  });

  it('suggests a mapping from Pipedrive headers', () => {
    expect(mapping).toMatchObject({
      fullName: col('Person - Name'),
      firstName: col('Person - First name'),
      lastName: col('Person - Last name'),
      phone: col('Person - Phone - Mobile'),
      email: col('Person - Email - Work'),
      houseNumber: col('Person - Address - House number'),
      street: col('Person - Address - Street/road name'),
      city: col('Person - Address - City/town/village/locality'),
      state: col('Person - Address - State/county'),
      zip: col('Person - Address - ZIP/Postal code'),
      fullAddress: col('Person - Address - Full/combined address'),
      owner: col('Person - Owner'),
      leadSource: col('Person - Lead source'),
      notes: col('Person - Notes'),
    });
  });

  it('builds rows: house number + street, first phone, full-address fallback, name split', () => {
    expect(applyMapping(rows[0], mapping)).toMatchObject({ firstName: 'Marcus', lastName: 'Bell', phone: '919-555-0101', street: '1204 Oak Ridge Dr', city: 'Raleigh', state: 'NC', zip: '27609', owner: 'Paxton Merriss' });
    expect(applyMapping(rows[1], mapping)).toMatchObject({ phone: '(919) 555-0102', street: '88 Pine Hollow Ln', city: 'Cary', state: 'NC', zip: '27513' });
    expect(applyMapping(rows[2], mapping)).toMatchObject({ firstName: 'Greg', lastName: "O'Neil" });
  });

  it('maps lead sources by key or label', () => {
    expect(leadSourceFrom('Door knock')).toBe('door_knock');
    expect(leadSourceFrom('storm-canvass')).toBe('storm_canvass');
    expect(leadSourceFrom('online')).toBe('online');
    expect(leadSourceFrom('Facebook')).toBeNull();
  });
});
