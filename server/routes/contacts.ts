import type { FastifyInstance, FastifyRequest } from 'fastify';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { contacts, documents, jobs, properties, users } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, HttpError, notFound, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { errorMessage, findDuplicates, userNames, validateAddress, validateContact } from '../lib/contacts';
import { crewIds } from '../lib/crew';
import { createJobRow } from '../lib/jobs';
import { phoneKey, streetKey } from '../lib/normalize';
import { formatAddress } from '../lib/access';
import { validCoord } from '../lib/exif';
import { STAGES, type Stage } from '../../shared/constants';

interface ListQuery {
  q?: string;
  rep?: string;
  source?: string;
  storm?: string;
  stage?: string;
  archived?: string;
  scope?: string;
}

export function contactRoutes(app: FastifyInstance, { db }: Ctx) {
  app.get('/api/contacts', async (req) => {
    const me = currentUser(req);
    const q = req.query as ListQuery;
    const showArchived = q.archived === '1';
    // Reps see their own leads by default; "All contacts" (scope=all) shows everyone.
    const mineOnly = me.role === 'rep' && q.scope !== 'all';

    const searching = !!(q.q ?? '').trim();
    // A search also finds archived contacts (after the active ones, marked Archived), so an old
    // homeowner can be found by name without knowing they were archived.
    const rows = (
      searching && !showArchived
        ? db.select().from(contacts).orderBy(desc(contacts.updatedAt)).all()
        : db.select().from(contacts).where(eq(contacts.archived, showArchived)).orderBy(desc(contacts.updatedAt)).all()
    ).sort((a, b) => Number(a.archived) - Number(b.archived));
    const ids = rows.map((r) => r.id);
    const props = ids.length ? db.select().from(properties).where(inArray(properties.contactId, ids)).orderBy(asc(properties.id)).all() : [];
    const propIds = props.map((p) => p.id);
    const jobRows = propIds.length
      ? db.select({ id: jobs.id, stage: jobs.stage, propertyId: jobs.propertyId }).from(jobs).where(inArray(jobs.propertyId, propIds)).orderBy(asc(jobs.id)).all()
      : [];
    const names = userNames(db, rows.map((r) => r.assignedRepId));

    const needle = (q.q ?? '').trim().toLowerCase();
    // Only phone-looking searches ("919-555", "(919) 555 0101") match on phone digits.
    const digits = /^[\d\s()+.-]+$/.test(needle) ? needle.replace(/\D/g, '') : '';
    const out = [];
    for (const c of rows) {
      if (mineOnly && c.assignedRepId !== me.id) continue;
      if (q.rep && String(c.assignedRepId) !== q.rep) continue;
      if (q.source && c.leadSource !== q.source) continue;
      if (q.storm && (c.stormTag ?? '') !== q.storm) continue;
      const cProps = props
        .filter((p) => p.contactId === c.id)
        .map((p) => ({
          id: p.id,
          street: p.street,
          city: p.city,
          state: p.state,
          zip: p.zip,
          jobs: jobRows.filter((j) => j.propertyId === p.id).map((j) => ({ id: j.id, stage: j.stage })),
        }));
      if (q.stage && !cProps.some((p) => p.jobs.some((j) => j.stage === q.stage))) continue;
      if (needle) {
        const name = `${c.firstName} ${c.lastName}`.toLowerCase();
        const byName = name.includes(needle) || `${c.lastName} ${c.firstName}`.toLowerCase().includes(needle);
        const byPhone = digits.length >= 3 && c.phoneKey.includes(digits.replace(/^1(?=\d{10}$)/, ''));
        const byAddress = cProps.some((p) => formatAddress(p).toLowerCase().includes(needle));
        if (!byName && !byPhone && !byAddress) continue;
      }
      out.push({
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        phone: c.phone,
        email: c.email,
        leadSource: c.leadSource,
        stormTag: c.stormTag,
        assignedRepId: c.assignedRepId,
        assignedRepName: names.get(c.assignedRepId) ?? '',
        archived: c.archived,
        properties: cProps,
      });
    }
    return out;
  });

  app.get('/api/storm-tags', async (req) => {
    currentUser(req);
    const rows = db.selectDistinct({ tag: contacts.stormTag }).from(contacts).where(eq(contacts.archived, false)).all();
    return rows
      .map((r) => r.tag)
      .filter((t): t is string => !!t)
      .sort((a, b) => a.localeCompare(b));
  });

  app.post('/api/contacts/check-duplicates', async (req) => {
    currentUser(req);
    const b = (req.body ?? {}) as Record<string, string>;
    return findDuplicates(db, b, b.excludeContactId ? Number(b.excludeContactId) : undefined);
  });

  app.post('/api/contacts', async (req) => {
    const me = currentUser(req);
    if (!can.createContact(me)) throw forbidden();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const c = validateContact(db, body);
    const a = validateAddress(body);
    const errors = { ...c.errors, ...a.errors };
    if (Object.keys(errors).length) throw badRequest(errorMessage(errors), { fields: errors });
    if (!body.force) {
      const duplicates = findDuplicates(db, { phone: c.values.phone, ...a.values });
      if (duplicates.length) throw new HttpError(409, 'This looks like an existing contact.', { code: 'duplicate', duplicates });
    }
    return db.transaction((tx) => {
      const contact = tx
        .insert(contacts)
        .values({ ...c.values, phoneKey: phoneKey(c.values.phone) })
        .returning()
        .get();
      const property = tx
        .insert(properties)
        .values({ ...a.values, contactId: contact.id, streetKey: streetKey(a.values.street) })
        .returning()
        .get();
      const job = createJobRow(tx, property.id, me.id);
      return { id: contact.id, propertyId: property.id, jobId: job.id };
    });
  });

  app.get('/api/contacts/:id', async (req) => {
    const me = currentUser(req);
    const id = toId((req.params as { id: string }).id);
    const c = db.select().from(contacts).where(eq(contacts.id, id)).get();
    if (!c) throw notFound('Contact not found');
    const props = db.select().from(properties).where(eq(properties.contactId, id)).orderBy(asc(properties.id)).all();
    const propIds = props.map((p) => p.id);
    const jobRows = propIds.length ? db.select().from(jobs).where(inArray(jobs.propertyId, propIds)).orderBy(asc(jobs.id)).all() : [];
    const jobIds = jobRows.map((j) => j.id);
    const docs = jobIds.length ? db.select().from(documents).where(inArray(documents.jobId, jobIds)).orderBy(desc(documents.createdAt)).all() : [];
    const names = userNames(db, [c.assignedRepId, ...docs.map((d) => d.uploadedByUserId), ...jobRows.flatMap((j) => crewIds(j))]);
    const propAddress = new Map(props.map((p) => [p.id, formatAddress(p)]));
    const jobAddress = new Map(jobRows.map((j) => [j.id, propAddress.get(j.propertyId) ?? '']));
    return {
      ...c,
      assignedRepName: names.get(c.assignedRepId) ?? '',
      canEdit: can.editContact(me, c),
      properties: props.map((p) => ({
        id: p.id,
        street: p.street,
        city: p.city,
        state: p.state,
        zip: p.zip,
        lat: p.lat,
        lng: p.lng,
        jobs: jobRows
          .filter((j) => j.propertyId === p.id)
          .map((j) => ({
            id: j.id,
            stage: j.stage,
            stageEnteredAt: j.stageEnteredAt,
            claimNumber: j.claimNumber,
            createdAt: j.createdAt,
            jobType: j.jobType,
            totalValueCents: j.totalValueCents,
            paidInFull: j.paidInFull,
            // Who builds (or built) it: the crew picked when it was scheduled.
            crewNames: crewIds(j).map((u) => names.get(u) ?? '').filter(Boolean),
          })),
      })),
      documents: docs.map((d) => ({
        id: d.id,
        jobId: d.jobId,
        type: d.type,
        fileName: d.fileName,
        mimeType: d.mimeType,
        size: d.size,
        createdAt: d.createdAt,
        uploadedByName: names.get(d.uploadedByUserId) ?? '',
        address: jobAddress.get(d.jobId) ?? '',
      })),
    };
  });

  app.put('/api/contacts/:id', async (req) => {
    const me = currentUser(req);
    const id = toId((req.params as { id: string }).id);
    const existing = db.select().from(contacts).where(eq(contacts.id, id)).get();
    if (!existing) throw notFound('Contact not found');
    if (!can.editContact(me, existing)) throw forbidden();
    const c = validateContact(db, (req.body ?? {}) as Record<string, unknown>);
    if (Object.keys(c.errors).length) throw badRequest(errorMessage(c.errors), { fields: c.errors });
    db.update(contacts).set({ ...c.values, phoneKey: phoneKey(c.values.phone) }).where(eq(contacts.id, id)).run();
    return { id };
  });

  const setArchived = (archived: boolean) => async (req: FastifyRequest) => {
    const me = currentUser(req);
    const id = toId((req.params as { id: string }).id);
    const existing = db.select().from(contacts).where(eq(contacts.id, id)).get();
    if (!existing) throw notFound('Contact not found');
    if (!can.editContact(me, existing)) throw forbidden();
    db.update(contacts).set({ archived }).where(eq(contacts.id, id)).run();
    return { id, archived };
  };
  app.post('/api/contacts/:id/archive', setArchived(true));
  app.post('/api/contacts/:id/restore', setArchived(false));

  app.post('/api/contacts/:id/properties', async (req) => {
    const me = currentUser(req);
    const id = toId((req.params as { id: string }).id);
    const c = db.select().from(contacts).where(eq(contacts.id, id)).get();
    if (!c) throw notFound('Contact not found');
    if (!can.editContact(me, c)) throw forbidden();
    const a = validateAddress((req.body ?? {}) as Record<string, unknown>);
    if (Object.keys(a.errors).length) throw badRequest(errorMessage(a.errors), { fields: a.errors });
    return db.transaction((tx) => {
      const property = tx
        .insert(properties)
        .values({ ...a.values, contactId: id, streetKey: streetKey(a.values.street) })
        .returning()
        .get();
      const job = createJobRow(tx, property.id, me.id);
      tx.update(contacts).set({ updatedAt: new Date().toISOString() }).where(eq(contacts.id, id)).run();
      return { propertyId: property.id, jobId: job.id };
    });
  });

  app.put('/api/properties/:id', async (req) => {
    const me = currentUser(req);
    const id = toId((req.params as { id: string }).id);
    const p = db.select().from(properties).where(eq(properties.id, id)).get();
    if (!p) throw notFound('Property not found');
    const c = db.select().from(contacts).where(eq(contacts.id, p.contactId)).get()!;
    if (!can.editContact(me, c)) throw forbidden();
    const a = validateAddress((req.body ?? {}) as Record<string, unknown>);
    if (Object.keys(a.errors).length) throw badRequest(errorMessage(a.errors), { fields: a.errors });
    db.update(properties).set({ ...a.values, streetKey: streetKey(a.values.street) }).where(eq(properties.id, id)).run();
    return { id };
  });

  // Saves coordinates a map looked up for an address typed by hand, so it isn't looked up again.
  // Anyone may fill in a missing location (it only follows from the address); changing an existing
  // one needs edit rights on the contact.
  app.patch('/api/properties/:id/location', async (req) => {
    const me = currentUser(req);
    const id = toId((req.params as { id: string }).id);
    const p = db.select().from(properties).where(eq(properties.id, id)).get();
    if (!p) throw notFound('Property not found');
    const c = db.select().from(contacts).where(eq(contacts.id, p.contactId)).get()!;
    const missing = p.lat === null || p.lng === null;
    // Someone else already filled it in (two maps looking the same house up at once): nothing to do.
    if (!missing && !can.editContact(me, c)) return { id, lat: p.lat, lng: p.lng };
    const b = (req.body ?? {}) as { lat?: unknown; lng?: unknown };
    const coords = validCoord(b.lat, b.lng);
    if (!coords) throw badRequest('Invalid location');
    db.update(properties).set(coords).where(eq(properties.id, id)).run();
    return { id, ...coords };
  });

  app.post('/api/properties/:id/jobs', async (req) => {
    const me = currentUser(req);
    const id = toId((req.params as { id: string }).id);
    const p = db.select().from(properties).where(eq(properties.id, id)).get();
    if (!p) throw notFound('Property not found');
    const c = db.select().from(contacts).where(eq(contacts.id, p.contactId)).get()!;
    if (!can.editContact(me, c)) throw forbidden();
    const job = db.transaction((tx) => createJobRow(tx, id, me.id));
    return { jobId: job.id };
  });

  // Users that a lead can be assigned to (everyone active except crew).
  app.get('/api/assignable-users', async (req) => {
    currentUser(req);
    return db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(eq(users.active, true))
      .orderBy(asc(users.name))
      .all()
      .filter((u) => u.role !== 'crew');
  });
}

export function isStage(s: unknown): s is Stage {
  return typeof s === 'string' && (STAGES as readonly string[]).includes(s);
}
