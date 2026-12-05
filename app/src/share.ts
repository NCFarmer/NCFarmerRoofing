// What this device can do with photos. Buttons are only shown when supported.

export function canShareFiles(): boolean {
  try {
    if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
    const probe = new File([new Blob(['x'], { type: 'image/jpeg' })], 'probe.jpg', { type: 'image/jpeg' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export function canCopyImage(): boolean {
  return typeof window.ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function';
}

export async function photoFiles(photos: { id: number; fileName: string }[]): Promise<File[]> {
  return Promise.all(
    photos.map(async (p) => {
      const res = await fetch(`/api/photos/${p.id}/display`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Could not load the photo');
      const blob = await res.blob();
      const base = p.fileName.replace(/\.[^.]+$/, '') || `photo-${p.id}`;
      return new File([blob], `${base}.jpg`, { type: 'image/jpeg' });
    }),
  );
}

export async function sharePhotos(files: File[]) {
  await navigator.share({ files });
}

async function pngBlob(photoId: number): Promise<Blob> {
  const res = await fetch(`/api/photos/${photoId}/display`, { credentials: 'same-origin' });
  const bitmap = await createImageBitmap(await res.blob());
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not copy'))), 'image/png'));
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Roughly what one email can carry; most providers stop around 20-25 MB. */
export const EMAIL_LIMIT_BYTES = 20 * 1024 * 1024;
const EMAIL_WIDTH = 1280;

function escapeHtml(t: string) {
  return t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

/** A photo sized for email: at most 1280 px wide, JPEG. */
async function emailJpeg(photoId: number): Promise<Blob> {
  const res = await fetch(`/api/photos/${photoId}/display`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('Could not load a photo');
  const bitmap = await createImageBitmap(await res.blob());
  const scale = Math.min(1, EMAIL_WIDTH / bitmap.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not copy'))), 'image/jpeg', 0.82));
}

/**
 * Puts the photos on the clipboard as pictures that paste straight into an email
 * (Gmail, Outlook, Apple Mail), each with its caption under it. One photo is also
 * copied as a plain image, for pasting into texts and other apps.
 */
export async function copyPhotosToClipboard(photos: { id: number; caption: string | null }[]) {
  const html = (async () => {
    const parts: string[] = [];
    let total = 0;
    for (const p of photos) {
      const jpeg = await emailJpeg(p.id);
      total += jpeg.size;
      if (total > EMAIL_LIMIT_BYTES) {
        throw new Error(`That's more than one email can carry (about 20 MB). Pick fewer photos, or use Download or a Share link.`);
      }
      const caption = p.caption ? `<br><span style="font-family:sans-serif;font-size:14px">${escapeHtml(p.caption)}</span>` : '';
      parts.push(`<p><img src="${await blobToDataUrl(jpeg)}" alt="${escapeHtml(p.caption ?? 'Job photo')}" width="640" style="max-width:100%;height:auto">${caption}</p>`);
    }
    return new Blob([`<div>${parts.join('\n')}</div>`], { type: 'text/html' });
  })();
  // Passing promises (not finished blobs) keeps the button tap's permission in Safari.
  const items: Record<string, Promise<Blob>> = { 'text/html': html };
  if (photos.length === 1) items['image/png'] = pngBlob(photos[0].id);
  await navigator.clipboard.write([new ClipboardItem(items)]);
}
