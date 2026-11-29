import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { contacts, properties, users, type User } from '../db/schema';
import { requireRole } from '../auth';
import { badRequest } from '../lib/http';
import { applyMapping, IMPORT_FIELDS, leadSourceFrom, parseCsv, suggestMapping, type Mapping } from '../lib/csvImport';
import { errorMessage, findDuplicates, validateAddress, validateContact, type DuplicateMatch } from '../lib/contacts';
import { phoneKey, sameAddress, samePhone, streetKey } from '../lib/normalize';
import { createJobRow } from '../lib/jobs';

interface Prepared {
  row: number; // 1-based data row (the CSV line is row + 1 because of the header)
  name: string;
  phone: string;
  address: string;
  error: string | null;
  warnings: string[];
  values: Record<string, unknown> | null;
  duplicates: (DuplicateMatch & { inFileRow?: number })[];
}

function readMapping(raw: unknown, headerCount: number): Mapping {
  const m: Mapping = {};
  if (!raw || typeof raw !== 'object') return m;
  for (const f of IMPORT_FIELDS) {
    const v = (raw as Record<string, unknown>)[f];
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n >= headerCount) throw badRequest(`Mapping for ${f} points at a column that does not exist.`);
    m[f] = n;
  }
  return m;
}

function prepare(db: DB, me: User, csv: string, mapping: Mapping): Prepared[] {
  const { rows } = parseCsv(csv);
  const active = db.select().from(users).where(eq(users.active, true)).all();
  const out: Prepared[] = [];
  rows.forEach((cells, i) => {
    const r = applyMapping(cells, mapping);
    const warnings: string[] = [];
    let repId = me.id;
    if (r.owner) {
      const owner = active.find((u) => u.role !== 'crew' && u.name.toLowerCase() === r.owner.toLowerCase());
      if (owner) repId = owner.id;
      else warnings.push(`Owner "${r.owner}" is not a user here; assigned to ${me.name}.`);
    }
    let leadSource = leadSourceFrom(r.leadSource);
    if (!leadSource) {
      if (r.leadSource) warnings.push(`Lead source "${r.leadSource}" is not one of ours; set to Other.`);
      leadSource = 'other';
    }
    const body = { ...r, leadSource, assignedRepId: repId };
    const c = validateContact(db, body);
    const a = validateAddress(body);
    const errors = { ...c.errors, ...a.errors };
    const prepared: Prepared = {
      row: i + 1,
      name: `${r.firstName} ${r.lastName}`.trim(),
      phone: r.phone,
      address: [r.street, r.city, [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      error: Object.keys(errors).length ? errorMessage(errors) : null,
      warnings,
      values: Object.keys(errors).length ? null : { ...c.values, ...a.values },
      duplicates: [],
    };
    if (!prepared.error) {
      prepared.duplicates = findDuplicates(db, { phone: c.values.phone, ...a.values });
      // Duplicates inside the file itself: match against earlier valid rows.
      for (const earlier of out) {
        if (!earlier.values) continue;
        const ev = earlier.values as { phone: string; street: string; city: string; zip: string };
        const reasons: ('phone' | 'address')[] = [];
        if (samePhone(ev.phone, c.values.phone)) reasons.push('phone');
        if (sameAddress(ev, a.values)) reasons.push('address');
        if (reasons.length) {
          prepared.duplicates.push({ id: 0, name: earlier.name, phone: earlier.phone, address: earlier.address, archived: false, reasons, inFileRow: earlier.row });
        }
      }
    }
    out.push(prepared);
  });
  return out;
}

export function importRoutes(app: FastifyInstance, { db }: Ctx) {
  const opts = { bodyLimit: 25 * 1024 * 1024 };

  app.post('/api/import/preview', opts, async (req) => {
    requireRole(req, 'owner');
    const csv = String((req.body as { csv?: string })?.csv ?? '');
    const { headers, rows } = parseCsv(csv);
    if (!headers.length) throw badRequest('That file has no header row.');
    return { headers, preview: rows.slice(0, 10), totalRows: rows.length, mapping: suggestMapping(headers) };
  });

  app.post('/api/import/check', opts, async (req) => {
    const me = requireRole(req, 'owner');
    const b = (req.body ?? {}) as { csv?: string; mapping?: unknown };
    const csv = String(b.csv ?? '');
    const { headers } = parseCsv(csv);
    const mapping = readMapping(b.mapping, headers.length);
    if (mapping.fullName === undefined && (mapping.firstName === undefined || mapping.lastName === undefined)) {
      throw badRequest('Map a Name column, or both First name and Last name.');
    }
    if (mapping.phone === undefined) throw badRequest('Map a Phone column.');
    return prepare(db, me, csv, mapping).map(({ values, ...rest }) => ({ ...rest, valid: !!values }));
  });

  app.post('/api/import/commit', opts, async (req) => {
    const me = requireRole(req, 'owner');
    const b = (req.body ?? {}) as { csv?: string; mapping?: unknown; decisions?: Record<string, string> };
    const csv = String(b.csv ?? '');
    const { headers } = parseCsv(csv);
    const mapping = readMapping(b.mapping, headers.length);
    const decisions = b.decisions ?? {};
    const prepared = prepare(db, me, csv, mapping);

    const imported: { row: number; contactId: number; name: string }[] = [];
    const skipped: { row: number; name: string; reason: string }[] = [];
    const failed: { row: number; name: string; reason: string }[] = [];
    const warnings: { row: number; message: string }[] = [];

    for (const p of prepared) {
      if (!p.values) {
        failed.push({ row: p.row, name: p.name, reason: p.error ?? 'Invalid row' });
        continue;
      }
      // Re-check against the database now (rows imported earlier in this run count too).
      const v = p.values as { phone: string; street: string; city: string; state: string; zip: string } & Record<string, unknown>;
      const dupes = findDuplicates(db, v);
      const inFile = p.duplicates.filter((d) => d.inFileRow);
      if ((dupes.length || inFile.length) && decisions[String(p.row)] !== 'import') {
        const first = dupes[0] ?? inFile[0];
        skipped.push({ row: p.row, name: p.name, reason: `Duplicate of ${first.name} (${first.reasons.join(' and ')} match)` });
        continue;
      }
      try {
        const contactId = db.transaction((tx) => {
          const c = tx
            .insert(contacts)
            .values({
              firstName: v.firstName as string,
              lastName: v.lastName as string,
              phone: v.phone,
              phoneKey: phoneKey(v.phone),
              email: (v.email as string | null) ?? null,
              leadSource: v.leadSource as 'other',
              stormTag: (v.stormTag as string | null) ?? null,
              notes: (v.notes as string | null) ?? null,
              assignedRepId: v.assignedRepId as number,
            })
            .returning()
            .get();
          const prop = tx
            .insert(properties)
            .values({ contactId: c.id, street: v.street, city: v.city, state: v.state, zip: v.zip, streetKey: streetKey(v.street) })
            .returning()
            .get();
          createJobRow(tx, prop.id, me.id);
          return c.id;
        });
        imported.push({ row: p.row, contactId, name: p.name });
        for (const w of p.warnings) warnings.push({ row: p.row, message: w });
      } catch (err) {
        failed.push({ row: p.row, name: p.name, reason: (err as Error).message });
      }
    }
    return { imported, skipped, failed, warnings, total: prepared.length };
  });
}
