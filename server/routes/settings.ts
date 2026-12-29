import type { FastifyInstance } from 'fastify';
import { eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { photos, settings } from '../db/schema';
import { currentUser, requireRole } from '../auth';
import { badRequest, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { readMultipart } from '../lib/multipart';
import { forReport, logoIcon, normalizeLogo } from '../lib/images';
import { formatAddress, loadJob } from '../lib/access';
import { buildPhotoReport } from '../lib/report';
import { newestFirst } from '../lib/photos';
import { userNames } from '../lib/contacts';
import { forbidden } from '../lib/http';
import { saveDocument, serializeDocs } from './documents';
import { DEFAULT_COMPANY_NAME, DEFAULT_ROOF_SYSTEM } from '../../shared/constants';
import { sendStored } from './photos';

export function getSetting(db: DB, key: string) {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
}

/** Company details used on screens, reports and invoices. */
export function companyInfo(db: DB) {
  const logoKey = getSetting(db, 'logoKey');
  return {
    companyName: getSetting(db, 'companyName') || DEFAULT_COMPANY_NAME,
    companyAddress: getSetting(db, 'companyAddress') ?? '',
    companyPhone: getSetting(db, 'companyPhone') ?? '',
    companyWebsite: getSetting(db, 'companyWebsite') ?? '',
    // Used on the warranty (and in emails) for jobs whose own roof system is empty.
    roofSystemDefault: getSetting(db, 'warrantyRoofSystem') || DEFAULT_ROOF_SYSTEM,
    logoKey,
    // Public: the logo is shown on the sign-in screen and in shared galleries.
    logoUrl: logoKey ? `/api/public/logo?v=${encodeURIComponent(logoKey)}` : null,
  };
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
    const { logoKey: _key, ...info } = companyInfo(db);
    return info;
  });

  app.put('/api/settings', async (req) => {
    requireRole(req, 'owner');
    const b = (req.body ?? {}) as { companyName?: string; companyAddress?: string; companyPhone?: string; companyWebsite?: string };
    const name = String(b.companyName ?? '').trim();
    if (!name) throw badRequest('Company name is required.');
    setSetting(db, 'companyName', name.slice(0, 200));
    setSetting(db, 'companyAddress', String(b.companyAddress ?? '').trim().slice(0, 300));
    if (b.companyPhone !== undefined) setSetting(db, 'companyPhone', String(b.companyPhone).trim().slice(0, 40));
    if (b.companyWebsite !== undefined) setSetting(db, 'companyWebsite', String(b.companyWebsite).trim().slice(0, 200));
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
    return { logoUrl: companyInfo(db).logoUrl };
  });

  // ---- Branding, public (used before signing in and by the phone's Home Screen) ----
  app.get('/api/public/logo', async (_req, reply) => {
    const key = getSetting(db, 'logoKey');
    if (!key || !(await storage.exists(key))) return reply.code(404).send({ message: 'No logo' });
    return sendStored(reply, storage, key, 'image/png');
  });

  const iconCache = new Map<string, Buffer>();
  app.get('/api/public/icon/:size', async (req, reply) => {
    const size = Number(String((req.params as { size: string }).size).replace(/\.png$/, ''));
    if (![180, 192, 512].includes(size)) return reply.code(404).send({ message: 'Not found' });
    const key = getSetting(db, 'logoKey');
    // No logo uploaded yet: the built-in icon.
    if (!key || !(await storage.exists(key))) return reply.redirect(size === 512 ? '/icon-512.png' : '/icon-192.png');
    const cacheKey = `${key}:${size}`;
    if (!iconCache.has(cacheKey)) iconCache.set(cacheKey, await logoIcon(await storage.getBuffer(key), size));
    reply.header('Content-Type', 'image/png').header('Cache-Control', 'no-cache');
    return reply.send(iconCache.get(cacheKey));
  });

  // The installed app's name and icons come from Settings, so the Home Screen shows your logo.
  app.get('/api/public/manifest.webmanifest', async (_req, reply) => {
    const { companyName } = companyInfo(db);
    reply.header('Content-Type', 'application/manifest+json').header('Cache-Control', 'no-cache');
    return {
      name: companyName,
      short_name: companyName.length > 14 ? companyName.split(' ').slice(-2).join(' ') : companyName,
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#181818',
      icons: [
        { src: '/api/public/icon/192.png', sizes: '192x192', type: 'image/png' },
        { src: '/api/public/icon/512.png', sizes: '512x512', type: 'image/png' },
        { src: '/api/public/icon/512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    };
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
    // Newest first, whatever the album: the most recent photo is at the top of the report.
    const ordered = items.map((item) => ({ item, p: byId.get(toId(item.photoId))! })).sort((a, b) => newestFirst(a.p, b.p));
    for (const { item, p } of ordered) {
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
        homeownerName: `${contact.firstName} ${contact.lastName}`.trim(),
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
