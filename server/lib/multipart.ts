import type { FastifyRequest } from 'fastify';
import { HttpError } from './http';

export interface UploadedFile {
  buffer: Buffer;
  filename: string;
  mimetype: string;
}

/** Reads all fields and the first file of a multipart request into memory. */
export async function readMultipart(req: FastifyRequest, maxMb: number) {
  if (!req.isMultipart()) throw new HttpError(400, 'Expected a file upload');
  const fields: Record<string, string> = {};
  let file: UploadedFile | undefined;
  try {
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buffer = await part.toBuffer();
        if (!file) file = { buffer, filename: part.filename || 'file', mimetype: part.mimetype || 'application/octet-stream' };
      } else {
        fields[part.fieldname] = String(part.value ?? '');
      }
    }
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT') {
      throw new HttpError(413, `File is larger than the ${maxMb} MB limit.`);
    }
    throw err;
  }
  return { fields, file };
}

export function safeFileName(name: string) {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return (cleaned || 'file').slice(0, 180);
}

export function contentDisposition(kind: 'inline' | 'attachment', fileName: string) {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
