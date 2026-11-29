import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { photos, settings, shareLinks, type ShareLink } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, HttpError, notFound, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { formatAddress, loadJob } from '../lib/access';
import { userNames } from '../lib/contacts';
import { contentDisposition } from '../lib/multipart';
import { photoFileName, sendStored } from './photos';

function parseIds(s: string | null): number[] | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(Number) : null;
  } catch {
    return null;
  }
}

export function shareRoutes(app: FastifyInstance, { db, storage }: Ctx) {
  const serialize = (rows: ShareLink[]) => {
    const names = userNames(db, rows.map((r) => r.createdByUserId));
    return rows.map((r) => {
      const ids = parseIds(r.photoIds);
      return {
        id: r.id,
        jobId: r.jobId,
        token: r.token,
        path: `/s/${r.token}`,
        scope: ids ? 'selected' : 'all',
        photoCount: ids ? ids.length : null,
        active: r.active,
        createdAt: r.createdAt,
        createdByName: names.get(r.createdByUserId) ?? '',
      };
    });
  };

  app.get('/api/jobs/:id/share-links', async (req) => {
    currentUser(req);
    const { job } = loadJob(db, toId((req.params as { id: string }).id));
    return serialize(db.select().from(shareLinks).where(eq(shareLinks.jobId, job.id)).orderBy(desc(shareLinks.createdAt), desc(shareLinks.id)).all());
  });

  app.post('/api/jobs/:id/share-links', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.share(me, contact)) throw forbidden();
    const raw = (req.body as { photoIds?: unknown[] } | undefined)?.photoIds;
    let photoIds: number[] | null = null;
    if (Array.isArray(raw) && raw.length) {
      photoIds = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      const found = db.select({ id: photos.id, jobId: photos.jobId }).from(photos).where(inArray(photos.id, photoIds)).all();
      if (found.length !== photoIds.length || found.some((p) => p.jobId !== job.id)) throw badRequest('Those photos are not on this job.');
    }
    const row = db
      .insert(shareLinks)
      .values({
        jobId: job.id,
        token: crypto.randomBytes(18).toString('base64url'),
        photoIds: photoIds ? JSON.stringify(photoIds) : null,
        createdByUserId: me.id,
        active: true,
      })
      .returning()
      .get();
    return serialize([row])[0];
  });

  app.post('/api/share-links/:id/deactivate', async (req) => {
    const me = currentUser(req);
    const link = db.select().from(shareLinks).where(eq(shareLinks.id, toId((req.params as { id: string }).id))).get();
    if (!link) throw notFound('Link not found');
    const { contact } = loadJob(db, link.jobId);
    if (!can.share(me, contact)) throw forbidden();
    const row = db.update(shareLinks).set({ active: false }).where(eq(shareLinks.id, link.id)).returning().get();
    return serialize([row])[0];
  });

  // ---- Public, read-only. No user, no site password. ----

  const activeLink = (token: string) => {
    const link = db.select().from(shareLinks).where(eq(shareLinks.token, token)).get();
    if (!link) throw new HttpError(404, 'This link does not exist.', { code: 'not_found' });
    if (!link.active) throw new HttpError(410, 'This link is no longer active.', { code: 'inactive' });
    return link;
  };

  const linkPhotos = (link: ShareLink) => {
    const ids = parseIds(link.photoIds);
    const q = db.select().from(photos);
    const rows = ids ? q.where(inArray(photos.id, ids)).orderBy(asc(photos.takenAt)).all() : q.where(eq(photos.jobId, link.jobId)).orderBy(asc(photos.takenAt)).all();
    return rows.filter((p) => p.jobId === link.jobId);
  };

  // Answers 200 even for unknown or turned-off links so the gallery page can say so plainly.
  app.get('/api/public/share/:token', async (req) => {
    const token = (req.params as { token: string }).token;
    const found = db.select().from(shareLinks).where(eq(shareLinks.token, token)).get();
    if (!found) return { status: 'not_found', message: 'This link does not exist.' };
    if (!found.active) return { status: 'inactive', message: 'This link is no longer active.' };
    const link = activeLink(token);
    const { property } = loadJob(db, link.jobId);
    const company = db.select().from(settings).where(eq(settings.key, 'companyName')).get();
    return {
      status: 'active',
      companyName: company?.value ?? '',
      address: formatAddress(property),
      photos: linkPhotos(link).map((p) => ({ id: p.id, caption: p.caption, takenAt: p.takenAt, album: p.album, width: p.width, height: p.height })),
    };
  });

  app.get('/api/public/share/:token/photos/:photoId/:variant', async (req, reply) => {
    const { token, photoId, variant } = req.params as { token: string; photoId: string; variant: string };
    const link = activeLink(token);
    const photo = linkPhotos(link).find((p) => p.id === toId(photoId));
    if (!photo) throw notFound();
    reply.header('Cache-Control', 'no-store');
    if (variant === 'thumb') return sendStored(reply, storage, photo.thumbKey, 'image/jpeg').header('Cache-Control', 'no-store');
    if (variant === 'display') return sendStored(reply, storage, photo.displayKey, 'image/jpeg').header('Cache-Control', 'no-store');
    if (variant === 'original') {
      return sendStored(reply, storage, photo.fileKey, photo.mimeType, contentDisposition('attachment', photoFileName(photo))).header('Cache-Control', 'no-store');
    }
    throw notFound();
  });
}
