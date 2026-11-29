import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { documents, type DocumentRow } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, toId } from '../lib/http';
import { can } from '../lib/permissions';
import { loadDocument, loadJob } from '../lib/access';
import { contentDisposition, readMultipart, safeFileName } from '../lib/multipart';
import { userNames } from '../lib/contacts';
import { DOC_TYPES, type DocType } from '../../shared/constants';
import { sendStored } from './photos';

const isDocType = (t: unknown): t is DocType => typeof t === 'string' && (DOC_TYPES as readonly string[]).includes(t);

function sniffMime(buf: Buffer, declared: string): string | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (declared === 'image/heic' || declared === 'image/heif') return declared;
  return null;
}

export function serializeDocs(db: Ctx['db'], rows: DocumentRow[]) {
  const names = userNames(db, rows.map((r) => r.uploadedByUserId));
  return rows.map((d) => ({
    id: d.id,
    jobId: d.jobId,
    type: d.type,
    fileName: d.fileName,
    mimeType: d.mimeType,
    size: d.size,
    uploadedByUserId: d.uploadedByUserId,
    uploadedByName: names.get(d.uploadedByUserId) ?? '',
    createdAt: d.createdAt,
  }));
}

export async function saveDocument(
  ctx: Ctx,
  jobId: number,
  type: DocType,
  fileName: string,
  mimeType: string,
  buffer: Buffer,
  userId: number,
) {
  const ext = fileName.match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toLowerCase() ?? (mimeType === 'application/pdf' ? 'pdf' : 'bin');
  const fileKey = `documents/${jobId}/${crypto.randomUUID()}.${ext}`;
  await ctx.storage.put(fileKey, buffer);
  return ctx.db
    .insert(documents)
    .values({ jobId, type, fileKey, fileName: safeFileName(fileName), mimeType, size: buffer.length, uploadedByUserId: userId })
    .returning()
    .get();
}

export function documentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, storage, config } = ctx;

  app.get('/api/jobs/:id/documents', async (req) => {
    currentUser(req);
    const { job } = loadJob(db, toId((req.params as { id: string }).id));
    const rows = db.select().from(documents).where(eq(documents.jobId, job.id)).orderBy(desc(documents.createdAt), desc(documents.id)).all();
    return serializeDocs(db, rows);
  });

  app.post('/api/jobs/:id/documents', async (req) => {
    const me = currentUser(req);
    const { job, contact } = loadJob(db, toId((req.params as { id: string }).id));
    if (!can.manageDocuments(me, contact)) throw forbidden();
    const { fields, file } = await readMultipart(req, config.maxUploadMb);
    if (!file) throw badRequest('No file attached');
    if (!isDocType(fields.type)) throw badRequest('Choose a document type');
    const mime = sniffMime(file.buffer, file.mimetype);
    if (!mime) throw badRequest('Upload a PDF or an image (JPEG, PNG, WebP, GIF).');
    const row = await saveDocument(ctx, job.id, fields.type, file.filename, mime, file.buffer, me.id);
    return serializeDocs(db, [row])[0];
  });

  app.get('/api/documents/:id/file', async (req, reply) => {
    currentUser(req);
    const { doc } = loadDocument(db, toId((req.params as { id: string }).id));
    const download = (req.query as { download?: string }).download === '1';
    reply.header('X-Content-Type-Options', 'nosniff');
    return sendStored(reply, storage, doc.fileKey, doc.mimeType, contentDisposition(download ? 'attachment' : 'inline', doc.fileName));
  });

  app.patch('/api/documents/:id', async (req) => {
    const me = currentUser(req);
    const { doc, contact } = loadDocument(db, toId((req.params as { id: string }).id));
    if (!can.manageDocuments(me, contact)) throw forbidden();
    const b = (req.body ?? {}) as { fileName?: string; type?: string };
    const patch: Partial<DocumentRow> = {};
    if (b.fileName !== undefined) {
      const name = safeFileName(String(b.fileName));
      if (!String(b.fileName).trim()) throw badRequest('Name is required');
      // Keep the extension so the file still opens after a rename.
      const ext = doc.fileName.match(/\.[a-z0-9]{1,6}$/i)?.[0];
      patch.fileName = ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? `${name}${ext}` : name;
    }
    if (b.type !== undefined) {
      if (!isDocType(b.type)) throw badRequest('Unknown document type');
      patch.type = b.type;
    }
    const row = db.update(documents).set(patch).where(eq(documents.id, doc.id)).returning().get();
    return serializeDocs(db, [row])[0];
  });

  app.delete('/api/documents/:id', async (req) => {
    const me = currentUser(req);
    const { doc, contact } = loadDocument(db, toId((req.params as { id: string }).id));
    if (!can.manageDocuments(me, contact)) throw forbidden();
    db.delete(documents).where(eq(documents.id, doc.id)).run();
    await storage.delete(doc.fileKey);
    return { ok: true };
  });
}
