import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { ZipArchive } from 'archiver';
import type { Ctx } from '../context';
import { contacts, jobs, photos, photoTags, properties, type Photo } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, HttpError, notFound, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { formatAddress, loadJob, loadPhoto } from '../lib/access';
import { readMultipart, contentDisposition } from '../lib/multipart';
import { readPhotoMeta, validCoord } from '../lib/exif';
import { forReport, isSupportedImage } from '../lib/images';
import { buildPhotosPdf } from '../lib/photosPdf';
import { saveDocument, serializeDocs } from './documents';
import { companyInfo } from './settings';
import { copyPhoto, deletePhoto, extFor, newestFirst, serializePhotos, storeImageFiles } from '../lib/photos';
import { ALBUMS, PHOTO_TAGS, type Album } from '../../shared/constants';
import type { FileStorage } from '../storage';

const isAlbum = (a: unknown): a is Album => typeof a === 'string' && (ALBUMS as readonly string[]).includes(a);

export function sendStored(reply: FastifyReply, storage: FileStorage, key: string, mime: string, disposition?: string) {
  reply.header('Content-Type', mime);
  reply.header('Cache-Control', 'private, max-age=31536000, immutable');
  if (disposition) reply.header('Content-Disposition', disposition);
  return reply.send(storage.getStream(key));
}

export function photoFileName(p: Pick<Photo, 'id' | 'album' | 'takenAt' | 'mimeType' | 'fileName'>) {
  return `${p.album}-${p.takenAt.slice(0, 10)}-${p.id}.${extFor(p.mimeType, p.fileName)}`;
}

export function photoRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, storage, config } = ctx;
  app.get('/api/jobs/:id/photos', async (req) => {
    currentUser(req);
    const { job } = loadJob(db, toId((req.params as { id: string }).id));
    const rows = db.select().from(photos).where(eq(photos.jobId, job.id)).orderBy(desc(photos.takenAt), desc(photos.id)).all();
    return serializePhotos(db, rows);
  });

  app.post('/api/jobs/:id/photos', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.uploadPhoto(me, contact)) throw forbidden('You can only add photos to your own jobs.');
    const { fields, file } = await readMultipart(req, config.maxUploadMb);
    if (!file) throw badRequest('No photo attached');

    // The device queue sends a clientId; a retry after a dropped connection returns the stored photo.
    const clientId = fields.clientId?.slice(0, 80) || null;
    if (clientId) {
      const existing = db.select().from(photos).where(eq(photos.clientId, clientId)).get();
      if (existing) return serializePhotos(db, [existing])[0];
    }
    if (!(await isSupportedImage(file.buffer))) {
      throw badRequest('That file is not a supported image (JPEG, PNG, WebP, GIF, TIFF or AVIF).');
    }
    const album = isAlbum(fields.album) ? fields.album : 'inspection';
    const source = fields.source === 'camera' ? 'camera' : 'roll';
    const tz = fields.tzOffset !== undefined && fields.tzOffset !== '' ? Number(fields.tzOffset) : null;
    const clientTime = fields.takenAt && !Number.isNaN(Date.parse(fields.takenAt)) ? new Date(fields.takenAt).toISOString() : null;

    let takenAt: string;
    let coords: { lat: number; lng: number } | null;
    if (source === 'camera') {
      // Taken in the app: the device clock and location at capture time.
      takenAt = clientTime ?? new Date().toISOString();
      coords = validCoord(fields.lat, fields.lng);
    } else {
      // From the camera roll: the photo's own EXIF date and GPS. No GPS => no location (never a guess).
      const meta = await readPhotoMeta(file.buffer, tz, fields.timeZone?.slice(0, 64) || null);
      takenAt = meta.takenAt ?? clientTime ?? new Date().toISOString();
      coords = meta.lat !== null && meta.lng !== null ? { lat: meta.lat, lng: meta.lng } : null;
    }

    // "Who took it" is the signed-in person sending the photo (the app won't sign out while photos wait to upload).
    const takenBy = me.id;

    const stored = await storeImageFiles(storage, job.id, file.buffer, file.mimetype, file.filename);
    const row = db
      .insert(photos)
      .values({
        jobId: job.id,
        album,
        ...stored,
        mimeType: file.mimetype.startsWith('image/') ? file.mimetype : 'image/jpeg',
        fileName: file.filename.slice(0, 180),
        takenAt,
        lat: coords?.lat ?? null,
        lng: coords?.lng ?? null,
        takenByUserId: takenBy,
        source,
        clientId,
      })
      .returning()
      .get();
    return serializePhotos(db, [row])[0];
  });

  app.get('/api/photos/:id/:variant', async (req, reply) => {
    currentUser(req);
    const { id, variant } = req.params as { id: string; variant: string };
    const { photo } = loadPhoto(db, toId(id));
    const download = (req.query as { download?: string }).download === '1';
    if (variant === 'thumb') return sendStored(reply, storage, photo.thumbKey, 'image/jpeg');
    if (variant === 'display') return sendStored(reply, storage, photo.displayKey, 'image/jpeg');
    if (variant === 'original') {
      return sendStored(reply, storage, photo.fileKey, photo.mimeType, contentDisposition(download ? 'attachment' : 'inline', photoFileName(photo)));
    }
    throw notFound();
  });

  app.patch('/api/photos/:id', async (req) => {
    const me = currentUser(req);
    const { photo, contact } = loadPhoto(db, toId((req.params as { id: string }).id));
    if (!can.editPhoto(me, contact)) throw forbidden();
    const b = (req.body ?? {}) as { caption?: string | null; album?: string };
    const patch: Partial<Photo> = {};
    if ('caption' in b) patch.caption = b.caption ? String(b.caption).trim().slice(0, 1000) || null : null;
    if (b.album !== undefined) {
      if (!isAlbum(b.album)) throw badRequest('Unknown album');
      patch.album = b.album;
    }
    const row = db.update(photos).set(patch).where(eq(photos.id, photo.id)).returning().get();
    return serializePhotos(db, [row])[0];
  });

  app.post('/api/photos/:id/tags', async (req) => {
    const me = currentUser(req);
    const { photo, contact } = loadPhoto(db, toId((req.params as { id: string }).id));
    if (!can.editPhoto(me, contact)) throw forbidden();
    const tag = (req.body as { tag?: string })?.tag;
    if (!tag || !(PHOTO_TAGS as readonly string[]).includes(tag)) throw badRequest('Unknown tag');
    db.insert(photoTags).values({ photoId: photo.id, tag }).onConflictDoNothing().run();
    return serializePhotos(db, [photo])[0];
  });

  app.delete('/api/photos/:id/tags/:tag', async (req) => {
    const me = currentUser(req);
    const { id, tag } = req.params as { id: string; tag: string };
    const { photo, contact } = loadPhoto(db, toId(id));
    if (!can.editPhoto(me, contact)) throw forbidden();
    db.delete(photoTags).where(and(eq(photoTags.photoId, photo.id), eq(photoTags.tag, decodeURIComponent(tag)))).run();
    return serializePhotos(db, [photo])[0];
  });

  app.delete('/api/photos/:id', async (req) => {
    const me = currentUser(req);
    const { photo, contact } = loadPhoto(db, toId((req.params as { id: string }).id));
    if (!can.deletePhoto(me, contact, photo)) throw forbidden();
    await deletePhoto(db, storage, photo);
    return { ok: true };
  });

  // Mark up: saving creates a new photo; the original is never touched.
  app.post('/api/photos/:id/markup', async (req) => {
    const me = currentUser(req);
    const { photo, contact } = loadPhoto(db, toId((req.params as { id: string }).id));
    if (!can.editPhoto(me, contact)) throw forbidden();
    const { file } = await readMultipart(req, config.maxUploadMb);
    if (!file || !(await isSupportedImage(file.buffer))) throw badRequest('No marked-up image received');
    const stored = await storeImageFiles(storage, photo.jobId, file.buffer, file.mimetype, file.filename);
    const tags = db.select().from(photoTags).where(eq(photoTags.photoId, photo.id)).all();
    const row = db.transaction((tx) => {
      const r = tx
        .insert(photos)
        .values({
          jobId: photo.jobId,
          album: photo.album,
          ...stored,
          mimeType: file.mimetype,
          fileName: `marked-up-${photo.fileName.replace(/\.[^.]+$/, '')}.jpg`,
          takenAt: photo.takenAt,
          lat: photo.lat,
          lng: photo.lng,
          takenByUserId: photo.takenByUserId,
          caption: photo.caption,
          originalPhotoId: photo.originalPhotoId ?? photo.id,
          source: 'markup',
        })
        .returning()
        .get();
      if (tags.length) tx.insert(photoTags).values(tags.map((t) => ({ photoId: r.id, tag: t.tag }))).run();
      return r;
    });
    return serializePhotos(db, [row])[0];
  });

  app.post('/api/photos/bulk', async (req) => {
    const me = currentUser(req);
    const b = (req.body ?? {}) as { action?: string; ids?: unknown[]; album?: string; tag?: string; targetJobId?: unknown };
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
    if (!ids.length) throw badRequest('Select at least one photo');
    const items = ids.map((id) => loadPhoto(db, id));

    if (b.action === 'move') {
      if (!isAlbum(b.album)) throw badRequest('Choose an album');
      if (items.some((i) => !can.editPhoto(me, i.contact))) throw forbidden();
      db.update(photos).set({ album: b.album }).where(inArray(photos.id, ids)).run();
      return { count: ids.length };
    }
    if (b.action === 'tag') {
      if (!b.tag || !(PHOTO_TAGS as readonly string[]).includes(b.tag)) throw badRequest('Choose a tag');
      if (items.some((i) => !can.editPhoto(me, i.contact))) throw forbidden();
      db.insert(photoTags).values(ids.map((photoId) => ({ photoId, tag: b.tag! }))).onConflictDoNothing().run();
      return { count: ids.length };
    }
    if (b.action === 'delete') {
      if (items.some((i) => !can.deletePhoto(me, i.contact, i.photo))) throw forbidden();
      for (const i of items) await deletePhoto(db, storage, i.photo);
      return { count: ids.length };
    }
    if (b.action === 'copy') {
      const target = loadJob(db, toId(b.targetJobId));
      if (!can.uploadPhoto(me, target.contact)) throw forbidden('You can only copy photos into your own jobs.');
      const album = isAlbum(b.album) ? b.album : null;
      const created = [];
      for (const i of items) created.push(await copyPhoto(db, storage, i.photo, target.job.id, album ?? i.photo.album));
      return { count: created.length, ids: created.map((c) => c.id) };
    }
    throw badRequest('Unknown action');
  });

  app.get('/api/photo-zip', async (req, reply) => {
    currentUser(req);
    const raw = String((req.query as { ids?: string }).ids ?? '');
    const ids = [...new Set(raw.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) throw badRequest('Select at least one photo');
    const rows = db.select().from(photos).where(inArray(photos.id, ids)).all();
    if (rows.length !== ids.length) throw notFound('Some photos no longer exist');
    const archive = new ZipArchive({ store: true });
    archive.on('error', (err: Error) => req.log.error(err));
    for (const p of rows) archive.append(storage.getStream(p.fileKey), { name: photoFileName(p) });
    void archive.finalize();
    reply.header('Content-Type', 'application/zip');
    reply.header('Content-Disposition', contentDisposition('attachment', `photos-${new Date().toISOString().slice(0, 10)}.zip`));
    return reply.send(archive);
  });

  // "Make PDF": the selected photos, one per page, newest first, saved to the job's Files.
  app.post('/api/jobs/:id/photo-pdf', async (req) => {
    const me = currentUser(req);
    const { job, contact, property } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.manageDocuments(me, contact)) throw forbidden('Only owners, office staff and the assigned rep can save files to this job.');
    const raw = (req.body as { photoIds?: unknown } | null)?.photoIds;
    const ids = [...new Set((Array.isArray(raw) ? raw : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) throw badRequest('Select at least one photo');
    if (ids.length > 150) throw badRequest('Select 150 photos or fewer for one PDF.');
    const rows = db.select().from(photos).where(and(inArray(photos.id, ids), eq(photos.jobId, job.id))).all();
    if (rows.length !== ids.length) throw notFound('Some photos no longer exist');
    const byId = new Map(rows.map((p) => [p.id, p]));
    const zone = process.env.TZ || undefined;
    const items = [];
    // Newest first, whatever the album: the most recent photo is on page 1.
    const ordered = ids.map((id) => byId.get(id)!).sort(newestFirst);
    for (const p of ordered) {
      const { data, info } = await forReport(await storage.getBuffer(p.fileKey));
      const taken = new Date(p.takenAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone });
      items.push({ jpeg: data, width: info.width, height: info.height, caption: p.caption, taken: `Taken ${taken}` });
    }
    const pdf = await buildPhotosPdf({ address: formatAddress(property), companyName: companyInfo(db).companyName }, items);
    const day = new Date().toLocaleDateString('en-CA', { timeZone: zone }); // YYYY-MM-DD
    const name = `Photos - ${property.street} - ${day}.pdf`;
    const doc = await saveDocument(ctx, job.id, 'photos', name, 'application/pdf', Buffer.from(pdf), me.id);
    return serializeDocs(db, [doc])[0];
  });

  // Company-wide feed of the latest photos (owner view).
  app.get('/api/feed', async (req) => {
    const me = currentUser(req);
    if (!can.viewFeed(me)) throw new HttpError(403, 'Only owners can see the photo feed.');
    const rows = db
      .select({ photo: photos, property: properties, contact: contacts })
      .from(photos)
      .innerJoin(jobs, eq(photos.jobId, jobs.id))
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .innerJoin(contacts, eq(properties.contactId, contacts.id))
      .orderBy(desc(photos.createdAt), desc(photos.id))
      .limit(120)
      .all();
    const serialized = serializePhotos(db, rows.map((r) => r.photo));
    return serialized.map((p, i) => ({
      ...p,
      address: formatAddress(rows[i].property),
      homeownerName: `${rows[i].contact.firstName} ${rows[i].contact.lastName}`.trim(),
    }));
  });
}
