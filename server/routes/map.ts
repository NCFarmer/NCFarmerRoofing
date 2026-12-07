import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { contacts, jobs, properties, users } from '../db/schema';
import { currentUser } from '../auth';
import { formatAddress } from '../lib/access';

/** Every property of every active (not archived) homeowner, with its jobs, for the jobs map. Everyone can see it. */
export function mapRoutes(app: FastifyInstance, { db }: Ctx) {
  app.get('/api/map', async (req) => {
    currentUser(req);
    const rows = db
      .select({ job: jobs, property: properties, contact: contacts, repName: users.name })
      .from(jobs)
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .innerJoin(contacts, eq(properties.contactId, contacts.id))
      .innerJoin(users, eq(contacts.assignedRepId, users.id))
      .where(eq(contacts.archived, false))
      .orderBy(asc(properties.id), asc(jobs.id))
      .all();
    const byProperty = new Map<number, {
      propertyId: number;
      contactId: number;
      homeownerName: string;
      address: string;
      lat: number | null;
      lng: number | null;
      repName: string;
      stormTag: string | null;
      jobs: { id: number; stage: string; jobType: string; totalValueCents: number | null }[];
    }>();
    for (const { job, property, contact, repName } of rows) {
      let entry = byProperty.get(property.id);
      if (!entry) {
        entry = {
          propertyId: property.id,
          contactId: contact.id,
          homeownerName: `${contact.firstName} ${contact.lastName}`.trim(),
          address: formatAddress(property),
          lat: property.lat,
          lng: property.lng,
          repName,
          stormTag: contact.stormTag,
          jobs: [],
        };
        byProperty.set(property.id, entry);
      }
      entry.jobs.push({ id: job.id, stage: job.stage, jobType: job.jobType, totalValueCents: job.totalValueCents });
    }
    return [...byProperty.values()];
  });
}
