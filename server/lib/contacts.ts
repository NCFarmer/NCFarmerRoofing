import { eq, inArray } from 'drizzle-orm';
import type { DB } from '../db';
import { contacts, properties, users } from '../db/schema';
import { LEAD_SOURCES, type LeadSource } from '../../shared/constants';
import { normalizeState, phoneKey, sameAddress, samePhone, streetKey } from './normalize';
import { formatAddress } from './access';
import { validCoord } from './exif';

export interface ContactFields {
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  leadSource: LeadSource;
  stormTag: string | null;
  notes: string | null;
  assignedRepId: number;
}

export interface AddressFields {
  street: string;
  city: string;
  state: string;
  zip: string;
  /** From the address suggestion that was picked; null when typed by hand (the map looks it up instead). */
  lat: number | null;
  lng: number | null;
}

const clean = (v: unknown, max = 500) => {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, max);
};

const LABELS: Record<string, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  phone: 'Phone',
  leadSource: 'Lead source',
  assignedRepId: 'Assigned rep',
  street: 'Street',
  city: 'City',
  state: 'State',
  zip: 'ZIP',
  email: 'Email',
};

export type FieldErrors = Record<string, string>;

export function errorMessage(errors: FieldErrors) {
  const missing = Object.keys(errors).filter((k) => errors[k] === 'required');
  const other = Object.entries(errors).filter(([, v]) => v !== 'required');
  const parts: string[] = [];
  if (missing.length) parts.push(`Please fill in: ${missing.map((k) => LABELS[k] ?? k).join(', ')}.`);
  for (const [k, v] of other) parts.push(`${LABELS[k] ?? k}: ${v}`);
  return parts.join(' ');
}

export function validateContact(db: DB, body: Record<string, unknown>): { values: ContactFields; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const firstName = clean(body.firstName, 100);
  const lastName = clean(body.lastName, 100);
  const phone = clean(body.phone, 40);
  const email = clean(body.email, 200) || null;
  const leadSource = clean(body.leadSource) as LeadSource;
  const stormTag = clean(body.stormTag, 100) || null;
  const notes = clean(body.notes, 10000) || null;
  const assignedRepId = Number(body.assignedRepId);

  if (!firstName) errors.firstName = 'required';
  // Last name and phone are optional (a lead is often just "Mike" at an address); a phone that is typed must be usable.
  if (phone && phoneKey(phone).length < 7) errors.phone = 'enter at least 7 digits';
  if (!leadSource) errors.leadSource = 'required';
  else if (!LEAD_SOURCES.includes(leadSource)) errors.leadSource = 'unknown lead source';
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'enter a valid email address';
  if (!Number.isInteger(assignedRepId) || assignedRepId <= 0) errors.assignedRepId = 'required';
  else {
    const rep = db.select().from(users).where(eq(users.id, assignedRepId)).get();
    if (!rep || !rep.active) errors.assignedRepId = 'choose an active user';
    else if (rep.role === 'crew') errors.assignedRepId = 'crew members cannot be assigned leads';
  }
  return {
    values: { firstName, lastName, phone, email, leadSource, stormTag, notes, assignedRepId },
    errors,
  };
}

export function validateAddress(body: Record<string, unknown>): { values: AddressFields; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const street = clean(body.street, 200);
  const city = clean(body.city, 100);
  const state = normalizeState(clean(body.state, 40));
  const zip = clean(body.zip, 10);
  if (!street) errors.street = 'required';
  if (!city) errors.city = 'required';
  if (!state) errors.state = 'required';
  if (!zip) errors.zip = 'required';
  else if (!/^\d{5}(-\d{4})?$/.test(zip)) errors.zip = 'enter a 5-digit ZIP';
  const coords = validCoord(body.lat, body.lng);
  return { values: { street, city, state, zip, lat: coords?.lat ?? null, lng: coords?.lng ?? null }, errors };
}

export interface DuplicateMatch {
  id: number;
  name: string;
  phone: string;
  address: string | null;
  archived: boolean;
  reasons: ('phone' | 'address')[];
}

/** Existing contacts (archived included) whose phone or any property address matches. */
export function findDuplicates(
  db: DB,
  input: { phone?: string | null; street?: string | null; city?: string | null; zip?: string | null },
  excludeContactId?: number,
): DuplicateMatch[] {
  const matches = new Map<number, DuplicateMatch>();
  const add = (contactId: number, reason: 'phone' | 'address') => {
    if (contactId === excludeContactId) return;
    const existing = matches.get(contactId);
    if (existing) {
      if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
      return;
    }
    const c = db.select().from(contacts).where(eq(contacts.id, contactId)).get();
    if (!c) return;
    const p = db.select().from(properties).where(eq(properties.contactId, contactId)).get();
    matches.set(contactId, {
      id: c.id,
      name: `${c.firstName} ${c.lastName}`.trim(),
      phone: c.phone,
      address: p ? formatAddress(p) : null,
      archived: c.archived,
      reasons: [reason],
    });
  };

  const pk = phoneKey(input.phone);
  if (pk.length >= 7) {
    for (const c of db.select({ id: contacts.id, phone: contacts.phone }).from(contacts).where(eq(contacts.phoneKey, pk)).all()) {
      if (samePhone(c.phone, input.phone ?? '')) add(c.id, 'phone');
    }
  }
  const sk = streetKey(input.street);
  if (sk) {
    const candidates = db.select().from(properties).where(eq(properties.streetKey, sk)).all();
    for (const p of candidates) {
      if (sameAddress({ street: input.street ?? '', city: input.city ?? '', zip: input.zip ?? '' }, p)) add(p.contactId, 'address');
    }
  }
  return [...matches.values()];
}

export function userNames(db: DB, ids: number[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map<number, string>();
  return new Map(db.select().from(users).where(inArray(users.id, unique)).all().map((u) => [u.id, u.name]));
}
