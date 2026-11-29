import { describe, expect, it } from 'vitest';
import { normalizeState, parseFullAddress, phoneKey, sameAddress, samePhone, streetKey } from '../../server/lib/normalize';

describe('duplicate matching helpers', () => {
  it('normalizes phones to their last 10 digits', () => {
    expect(phoneKey('(919) 555-0101')).toBe('9195550101');
    expect(phoneKey('+1 919 555 0101')).toBe('9195550101');
    expect(samePhone('919.555.0101', '1-919-555-0101')).toBe(true);
    expect(samePhone('919-555-0101', '919-555-0102')).toBe(false);
    expect(samePhone('', '')).toBe(false);
  });

  it('normalizes street names and suffixes', () => {
    expect(streetKey('12 Oak Street')).toBe('12 oak st');
    expect(streetKey('12 oak st.')).toBe('12 oak st');
    expect(streetKey('300 North Maple Avenue')).toBe('300 n maple ave');
  });

  it('matches addresses on street plus ZIP or city', () => {
    expect(sameAddress({ street: '300 Maple Ave', city: 'Apex', zip: '27502' }, { street: '300 maple avenue', city: 'APEX', zip: '27502-1234' })).toBe(true);
    expect(sameAddress({ street: '300 Maple Ave', city: 'Apex', zip: '' }, { street: '300 Maple Avenue', city: 'apex', zip: '27502' })).toBe(true);
    expect(sameAddress({ street: '300 Maple Ave', city: 'Apex', zip: '27502' }, { street: '301 Maple Ave', city: 'Apex', zip: '27502' })).toBe(false);
    expect(sameAddress({ street: '300 Maple Ave', city: 'Apex', zip: '27502' }, { street: '300 Maple Ave', city: 'Cary', zip: '27513' })).toBe(false);
  });

  it('parses one-line addresses and state names', () => {
    expect(parseFullAddress('88 Pine Hollow Ln, Cary, NC 27513, USA')).toEqual({ street: '88 Pine Hollow Ln', city: 'Cary', state: 'NC', zip: '27513' });
    expect(parseFullAddress('9 Birch Ct, Garner, North Carolina 27529')).toEqual({ street: '9 Birch Ct', city: 'Garner', state: 'NC', zip: '27529' });
    expect(parseFullAddress('somewhere')).toBeNull();
    expect(normalizeState('north carolina')).toBe('NC');
    expect(normalizeState('nc')).toBe('NC');
  });
});
