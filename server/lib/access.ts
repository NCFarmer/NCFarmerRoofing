import { eq } from 'drizzle-orm';
import type { DB } from '../db';
import { contacts, jobs, photos, properties, documents, type Contact, type Job, type Property } from '../db/schema';
import { notFound } from './http';

export interface JobScope {
  job: Job;
  property: Property;
  contact: Contact;
}

/** Loads a job with its property and contact (used for permission checks). */
export function loadJob(db: DB, jobId: number): JobScope {
  const row = db
    .select({ job: jobs, property: properties, contact: contacts })
    .from(jobs)
    .innerJoin(properties, eq(jobs.propertyId, properties.id))
    .innerJoin(contacts, eq(properties.contactId, contacts.id))
    .where(eq(jobs.id, jobId))
    .get();
  if (!row) throw notFound('Job not found');
  return row;
}

export function loadPhoto(db: DB, photoId: number) {
  const photo = db.select().from(photos).where(eq(photos.id, photoId)).get();
  if (!photo) throw notFound('Photo not found');
  return { photo, ...loadJob(db, photo.jobId) };
}

export function loadDocument(db: DB, docId: number) {
  const doc = db.select().from(documents).where(eq(documents.id, docId)).get();
  if (!doc) throw notFound('Document not found');
  return { doc, ...loadJob(db, doc.jobId) };
}

export function formatAddress(p: Pick<Property, 'street' | 'city' | 'state' | 'zip'>) {
  // Leaves out whatever is missing (some imported contacts have no city or ZIP).
  return [p.street, p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}
