import sharp from 'sharp';

export interface ProcessedImage {
  thumb: Buffer;
  display: Buffer;
  width: number | null;
  height: number | null;
}

/** Thumbnails for the grid and a screen-sized copy for the viewer. The original is stored untouched. */
export async function processImage(original: Buffer): Promise<ProcessedImage> {
  const img = sharp(original, { failOn: 'none' }).rotate();
  const meta = await sharp(original, { failOn: 'none' }).metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const [thumb, display] = await Promise.all([
    img.clone().resize(480, 480, { fit: 'cover' }).jpeg({ quality: 78 }).toBuffer(),
    img.clone().resize(1800, 1800, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer(),
  ]);
  return {
    thumb,
    display,
    width: (swap ? meta.height : meta.width) ?? null,
    height: (swap ? meta.width : meta.height) ?? null,
  };
}

export async function isSupportedImage(buf: Buffer): Promise<boolean> {
  try {
    const meta = await sharp(buf).metadata();
    return ['jpeg', 'png', 'webp', 'gif', 'tiff', 'avif'].includes(meta.format ?? '');
  } catch {
    return false;
  }
}

/** JPEG sized for embedding in a PDF report. */
export function forReport(buf: Buffer) {
  return sharp(buf, { failOn: 'none' })
    .rotate()
    .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer({ resolveWithObject: true });
}

/** Logo as PNG (so PDFs can embed it), with empty margins trimmed so it sits tight in headers. */
export async function normalizeLogo(buf: Buffer) {
  const png = await sharp(buf).flatten({ background: '#ffffff' }).png().toBuffer();
  let trimmed = png;
  try {
    trimmed = await sharp(png).trim({ threshold: 20 }).toBuffer();
  } catch {
    /* nothing to trim (e.g. a plain image) */
  }
  return sharp(trimmed).resize(900, 600, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
}

/** A square app icon from the logo: white background, a little padding. */
export async function logoIcon(logo: Buffer, size: number) {
  const inner = Math.round(size * 0.84);
  const fitted = await sharp(logo).resize(inner, inner, { fit: 'inside' }).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 3, background: '#ffffff' } })
    .composite([{ input: fitted, gravity: 'center' }])
    .png()
    .toBuffer();
}
