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

/** Puts one photo on the clipboard as an image (desktop browsers). */
export async function copyPhotoToClipboard(photoId: number) {
  // Passing the promise keeps the click's user activation in Safari.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(photoId) })]);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
