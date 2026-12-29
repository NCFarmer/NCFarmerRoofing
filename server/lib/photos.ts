import crypto from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { DB } from '../db';
import { photos, photoTags, type Photo } from '../db/schema';
import type { FileStorage } from '../storage';
import { processImage } from './images';
import { userNames } from './contacts';
import type { Album } from '../../shared/constants';

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/tiff': 'tif',
  'image/avif': 'avif',
};

export function extFor(mime: string, fileName: string) {
  return EXT[mime] ?? (fileName.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() || 'jpg');
}

export async function storeImageFiles(storage: FileStorage, jobId: number, buffer: Buffer, mime: string, fileName: string) {
  const id = crypto.randomUUID();
  const base = `photos/${jobId}/${id}`;
  const processed = await processImage(buffer);
  const fileKey = `${base}.${extFor(mime, fileName)}`;
  const thumbKey = `${base}_thumb.jpg`;
  const displayKey = `${base}_display.jpg`;
  await storage.put(fileKey, buffer);
  await storage.put(thumbKey, processed.thumb);
  await storage.put(displayKey, processed.display);
  return { fileKey, thumbKey, displayKey, width: processed.width, height: processed.height };
}

/** Duplicates a photo (files included) into another job/album, keeping its stamps and tags. */
export async function copyPhoto(db: DB, storage: FileStorage, src: Photo, targetJobId: number, album: Album): Promise<Photo> {
  const id = crypto.randomUUID();
  const base = `photos/${targetJobId}/${id}`;
  const fileKey = `${base}.${extFor(src.mimeType, src.fileName)}`;
  const thumbKey = `${base}_thumb.jpg`;
  const displayKey = `${base}_display.jpg`;
  await storage.copy(src.fileKey, fileKey);
  await storage.copy(src.thumbKey, thumbKey);
  await storage.copy(src.displayKey, displayKey);
  const tags = db.select().from(photoTags).where(eq(photoTags.photoId, src.id)).all();
  return db.transaction((tx) => {
    const row = tx
      .insert(photos)
      .values({
        jobId: targetJobId,
        album,
        fileKey,
        thumbKey,
        displayKey,
        mimeType: src.mimeType,
        fileName: src.fileName,
        width: src.width,
        height: src.height,
        takenAt: src.takenAt,
        lat: src.lat,
        lng: src.lng,
        takenByUserId: src.takenByUserId,
        caption: src.caption,
        originalPhotoId: src.originalPhotoId,
        source: 'copy',
      })
      .returning()
      .get();
    if (tags.length) tx.insert(photoTags).values(tags.map((t) => ({ photoId: row.id, tag: t.tag }))).run();
    return row;
  });
}

export async function deletePhoto(db: DB, storage: FileStorage, p: Photo) {
  db.transaction((tx) => {
    // Marked-up copies stay; they just lose the link to the deleted original.
    tx.update(photos).set({ originalPhotoId: null }).where(eq(photos.originalPhotoId, p.id)).run();
    tx.delete(photos).where(eq(photos.id, p.id)).run();
  });
  await Promise.all([storage.delete(p.fileKey), storage.delete(p.thumbKey), storage.delete(p.displayKey)]);
}

export function serializePhotos(db: DB, rows: Photo[]) {
  const ids = rows.map((r) => r.id);
  const tags = ids.length ? db.select().from(photoTags).where(inArray(photoTags.photoId, ids)).all() : [];
  const names = userNames(db, rows.map((r) => r.takenByUserId));
  return rows.map((p) => ({
    id: p.id,
    jobId: p.jobId,
    album: p.album,
    takenAt: p.takenAt,
    lat: p.lat,
    lng: p.lng,
    takenByUserId: p.takenByUserId,
    takenByName: names.get(p.takenByUserId) ?? '',
    caption: p.caption,
    originalPhotoId: p.originalPhotoId,
    width: p.width,
    height: p.height,
    fileName: p.fileName,
    mimeType: p.mimeType,
    source: p.source,
    createdAt: p.createdAt,
    tags: tags.filter((t) => t.photoId === p.id).map((t) => t.tag),
  }));
}

export type SerializedPhoto = ReturnType<typeof serializePhotos>[number];

/** Sort order for photo PDFs: most recently taken first (ties: most recently added first). */
export function newestFirst(a: { takenAt: Date | number | string; id: number }, b: { takenAt: Date | number | string; id: number }): number {
  return new Date(b.takenAt).getTime() - new Date(a.takenAt).getTime() || b.id - a.id;
}
