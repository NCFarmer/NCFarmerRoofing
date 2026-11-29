import Papa from 'papaparse';
import { LEAD_SOURCES, LEAD_SOURCE_LABELS, type LeadSource } from '../../shared/constants';
import { parseFullAddress } from './normalize';

export const IMPORT_FIELDS = [
  'fullName',
  'firstName',
  'lastName',
  'phone',
  'email',
  'houseNumber',
  'street',
  'city',
  'state',
  'zip',
  'fullAddress',
  'owner',
  'leadSource',
  'stormTag',
  'notes',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export type Mapping = Partial<Record<ImportField, number | null>>;

export function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const result = Papa.parse<string[]>(text.replace(/^﻿/, ''), { skipEmptyLines: 'greedy' });
  const [headers = [], ...rows] = result.data;
  return { headers: headers.map((h) => String(h).trim()), rows };
}

const strip = (h: string) =>
  h
    .toLowerCase()
    .replace(/^(person|people|contact)\s*-\s*/, '')
    .trim();

/** Guesses a mapping from Pipedrive "People" export headers (and common plain headers). */
export function suggestMapping(headers: string[]): Mapping {
  const m: Mapping = {};
  const norm = headers.map(strip);
  const find = (test: (h: string) => boolean) => {
    const i = norm.findIndex(test);
    return i >= 0 ? i : null;
  };
  const isAddr = (h: string) => /^(postal )?address\b/.test(h) || h.startsWith('mailing address');
  m.fullName = find((h) => h === 'name' || h === 'full name' || h === 'contact person');
  m.firstName = find((h) => h === 'first name');
  m.lastName = find((h) => h === 'last name');
  m.phone =
    find((h) => /^phone\b.*mobile/.test(h)) ?? find((h) => /^phone\b/.test(h)) ?? find((h) => h.includes('phone'));
  m.email = find((h) => /^e-?mail\b/.test(h));
  m.houseNumber = find((h) => isAddr(h) && h.includes('house number'));
  m.street = find((h) => isAddr(h) && /street|road name/.test(h)) ?? find((h) => h === 'street' || h === 'street address');
  m.city = find((h) => (isAddr(h) || h === 'city') && /city/.test(h));
  m.state = find((h) => (isAddr(h) || h === 'state') && /\bstate\b/.test(h));
  m.zip = find((h) => (isAddr(h) || h === 'zip' || h === 'zip code') && /zip|postal code/.test(h));
  m.fullAddress =
    find((h) => isAddr(h) && /full|combined/.test(h)) ?? find((h) => h === 'address' || h === 'postal address');
  m.owner = find((h) => h === 'owner' || h === 'owner name');
  m.leadSource = find((h) => h === 'lead source' || h === 'source');
  m.stormTag = find((h) => h.includes('storm'));
  m.notes = find((h) => h === 'notes' || h === 'note');
  for (const k of Object.keys(m) as ImportField[]) if (m[k] === null) delete m[k];
  return m;
}

export function leadSourceFrom(value: string): LeadSource | null {
  const v = value.trim().toLowerCase().replace(/[-_\s]+/g, ' ');
  if (!v) return null;
  for (const key of LEAD_SOURCES) {
    if (v === key.replace(/_/g, ' ') || v === LEAD_SOURCE_LABELS[key].toLowerCase()) return key;
  }
  return null;
}

export interface RawImportRow {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  owner: string;
  leadSource: string;
  stormTag: string;
  notes: string;
}

/** Applies a mapping to one CSV row, splitting names and addresses as needed. */
export function applyMapping(row: string[], mapping: Mapping): RawImportRow {
  const get = (f: ImportField) => {
    const i = mapping[f];
    return i === undefined || i === null ? '' : String(row[i] ?? '').trim();
  };
  let firstName = get('firstName');
  let lastName = get('lastName');
  const full = get('fullName');
  if ((!firstName || !lastName) && full) {
    const parts = full.split(/\s+/);
    if (!firstName) firstName = parts.length > 1 ? parts.slice(0, -1).join(' ') : parts[0] ?? '';
    if (!lastName) lastName = parts.length > 1 ? parts[parts.length - 1] : '';
  }
  // Pipedrive puts several numbers in one cell: "919-555-0101, 919-555-0199".
  const phone = get('phone').split(/[,;/]|\s{2,}/)[0]?.trim() ?? '';
  const email = get('email').split(/[,;\s]+/)[0]?.trim() ?? '';
  const house = get('houseNumber');
  let street = [house, get('street')].filter(Boolean).join(' ');
  let city = get('city');
  let state = get('state');
  let zip = get('zip');
  const fullAddress = get('fullAddress');
  if ((!street || !city || !state || !zip) && fullAddress) {
    const parsed = parseFullAddress(fullAddress);
    if (parsed) {
      street ||= parsed.street;
      city ||= parsed.city;
      state ||= parsed.state;
      zip ||= parsed.zip;
    }
  }
  return {
    firstName,
    lastName,
    phone,
    email,
    street,
    city,
    state,
    zip,
    owner: get('owner'),
    leadSource: get('leadSource'),
    stormTag: get('stormTag'),
    notes: get('notes'),
  };
}
