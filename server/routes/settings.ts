import type { FastifyInstance } from 'fastify';
import { eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { photos, settings } from '../db/schema';
import { currentUser, requireRole } from '../auth';
import { badRequest, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { readMultipart } from '../lib/multipart';
import { forReport, normalizeLogo } from '../lib/images';
import { formatAddress, loadJob } from '../lib/access';
import { buildPhotoReport } from '../lib/report';
import { userNames } from '../lib/contacts';
import { forbidden } from '../lib/http';
import { saveDocument, serializeDocs } from './documents';
import { DEFAULT_COMPANY_NAME } from '../../shared/constants';
import { sendStored } from './photos';

export function getSetting(db: DB, key: string) {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
}

export function setSetting(db: DB, key: string, value: string | null) {
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date().toISOString() } }).run();
}

function formatStamp(takenAt: string, lat: number | null, lng: number | null, by: string, tzOffset: number) {
  const d = new Date(new Date(takenAt).getTime() - tzOffset * 60_000);
  const date = d.toISOString().slice(0, 16).replace('T', ' ');
  const loc = lat !== null && lng !== null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : 'No location';
  return `${date} | ${loc} | Taken by ${by}`;
}

export function settingsRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, storage, config } = ctx;

  app.get('/api/settings', async (req) => {
    currentUser(req);
    const logoKey = getSetting(db, 'logoKey');
    return {
      companyName: getSetting(db, 'companyName') ?? DEFAULT_COMPANY_NAME,
      companyAddress: getSetting(db, 'companyAddress') ?? '',
      logoUrl: logoKey ? `/api/settings/logo?v=${encodeURIComponent(logoKey)}` : null,
    };
  });

  app.put('/api/settings', async (req) => {
    requireRole(req, 'owner');
    const b = (req.body ?? {}) as { companyName?: string; companyAddress?: string };
    const name = String(b.companyName ?? '').trim();
    if (!name) throw badRequest('Company name is required.');
    setSetting(db, 'companyName', name.slice(0, 200));
    setSetting(db, 'companyAddress', String(b.companyAddress ?? '').trim().slice(0, 300));
    return { ok: true };
  });

  app.post('/api/settings/logo', async (req) => {
    requireRole(req, 'owner');
    const { file } = await readMultipart(req, config.maxUploadMb);
    if (!file) throw badRequest('Choose a logo image');
    let png: Buffer;
    try {
      png = await normalizeLogo(file.buffer);
    } catch {
      throw badRequest('That file is not an image we can read.');
    }
    const old = getSetting(db, 'logoKey');
    const key = `settings/logo-${Date.now()}.png`;
    await storage.put(key, png);
    setSetting(db, 'logoKey', key);
    if (old) await storage.delete(old);
    return { logoUrl: `/api/settings/logo?v=${encodeURIComponent(key)}` };
  });

  app.get('/api/settings/logo', async (req, reply) => {
    currentUser(req);
    const key = getSetting(db, 'logoKey');
    if (!key) return reply.code(404).send({ message: 'No logo' });
    return sendStored(reply, storage, key, 'image/png');
  });

  // PDF photo report: downloads and is saved to the job's Files as "Other".
  app.post('/api/jobs/:id/report', async (req) => {
    const me = currentUser(req);
    const { job, property, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.share(me, contact)) throw forbidden();
    const b = (req.body ?? {}) as { items?: { photoId: unknown; caption?: unknown }[]; tzOffset?: unknown };
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) throw badRequest('Pick at least one photo.');
    const ids = items.map((i) => toId(i.photoId));
    const rows = db.select().from(photos).where(inArray(photos.id, ids)).all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    if (ids.some((id) => byId.get(id)?.jobId !== job.id)) throw badRequest('Those photos are not on this job.');
    const tz = Number.isFinite(Number(b.tzOffset)) ? Number(b.tzOffset) : 0;
    const names = userNames(db, rows.map((r) => r.takenByUserId));

    const logoKey = getSetting(db, 'logoKey');
    const logoPng = logoKey && (await storage.exists(logoKey)) ? await storage.getBuffer(logoKey) : null;
    const today = new Date(Date.now() - tz * 60_000);
    const dateLabel = today.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

    const reportItems = [];
    for (const item of items) {
      const p = byId.get(toId(item.photoId))!;
      const { data, info } = await forReport(await storage.getBuffer(p.fileKey));
      reportItems.push({
        jpeg: data,
        width: info.width,
        height: info.height,
        caption: String(item.caption ?? '').trim().slice(0, 1000),
        stamp: formatStamp(p.takenAt, p.lat, p.lng, names.get(p.takenByUserId) ?? '', tz),
      });
    }
    const pdf = await buildPhotoReport(
      {
        companyName: getSetting(db, 'companyName') ?? DEFAULT_COMPANY_NAME,
        companyAddress: getSetting(db, 'companyAddress') ?? '',
        logoPng,
        jobAddress: formatAddress(property),
        homeownerName: `${contact.firstName} ${contact.lastName}`,
        claimNumber: job.claimNumber,
        date: dateLabel,
      },
      reportItems,
    );
    const fileName = `Photo report ${today.toISOString().slice(0, 10)} - ${property.street}.pdf`;
    const doc = await saveDocument(ctx, job.id, 'other', fileName, 'application/pdf', Buffer.from(pdf), me.id);
    return serializeDocs(db, [doc])[0];
  });
}
