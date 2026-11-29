// Generates the files in tests/fixtures. Run with: npm run fixtures
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import piexif from 'piexifjs';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const dir = path.resolve('tests/fixtures');
// piexifjs predates the EXIF 2.31 offset tags; teach it OffsetTimeOriginal.
(piexif as unknown as { TAGS: Record<string, Record<number, unknown>> }).TAGS.Exif[36881] = { name: 'OffsetTimeOriginal', type: 'Ascii' };
fs.mkdirSync(dir, { recursive: true });

async function jpeg(label: string, color: string, w = 1600, h = 1200) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="100%" height="100%" fill="${color}"/>
    <path d="M0 ${h * 0.6} L${w / 2} ${h * 0.2} L${w} ${h * 0.6} Z" fill="rgba(0,0,0,0.25)"/>
    <text x="50%" y="80%" font-family="sans-serif" font-size="96" fill="white" text-anchor="middle">${label}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

const toRational = (deg: number) => {
  const d = Math.floor(deg);
  const mFloat = (deg - d) * 60;
  const m = Math.floor(mFloat);
  const s = Math.round((mFloat - m) * 60 * 100);
  return [
    [d, 1],
    [m, 1],
    [s, 100],
  ];
};

function withExif(buf: Buffer, exif: { date?: string; offset?: string; lat?: number; lng?: number }) {
  const zeroth: Record<number, unknown> = { [piexif.ImageIFD.Make]: 'FixtureCam', [piexif.ImageIFD.Model]: 'Roof 1' };
  const exifIfd: Record<number, unknown> = {};
  if (exif.date) exifIfd[piexif.ExifIFD.DateTimeOriginal] = exif.date;
  if (exif.offset) exifIfd[36881] = exif.offset; // OffsetTimeOriginal
  const gps: Record<number, unknown> = {};
  if (exif.lat !== undefined && exif.lng !== undefined) {
    gps[piexif.GPSIFD.GPSLatitudeRef] = exif.lat >= 0 ? 'N' : 'S';
    gps[piexif.GPSIFD.GPSLatitude] = toRational(Math.abs(exif.lat));
    gps[piexif.GPSIFD.GPSLongitudeRef] = exif.lng >= 0 ? 'E' : 'W';
    gps[piexif.GPSIFD.GPSLongitude] = toRational(Math.abs(exif.lng));
  }
  const bytes = piexif.dump({ '0th': zeroth, Exif: exifIfd, GPS: gps });
  return Buffer.from(piexif.insert(bytes, buf.toString('binary')), 'binary');
}

async function main() {
  // Camera-roll photo with EXIF date, time zone offset and GPS (Raleigh, NC).
  fs.writeFileSync(path.join(dir, 'roof-gps.jpg'), withExif(await jpeg('GPS + date', '#b45309'), { date: '2026:05:14 10:23:45', offset: '-04:00', lat: 35.77959, lng: -78.638179 }));
  // EXIF date but no GPS and no offset.
  fs.writeFileSync(path.join(dir, 'roof-nogps.jpg'), withExif(await jpeg('Date, no GPS', '#1d4ed8'), { date: '2026:06:02 16:05:00' }));
  // No EXIF at all.
  fs.writeFileSync(path.join(dir, 'roof-plain.jpg'), await jpeg('No EXIF', '#047857'));
  fs.writeFileSync(path.join(dir, 'roof-4.jpg'), await jpeg('Photo 4', '#7c3aed', 1200, 1600));
  fs.writeFileSync(path.join(dir, 'roof-5.jpg'), await jpeg('Photo 5', '#be123c'));
  fs.writeFileSync(
    path.join(dir, 'logo.png'),
    await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect width="300" height="120" rx="16" fill="#14532d"/><text x="150" y="75" font-family="sans-serif" font-size="40" fill="#fff" text-anchor="middle">FARMER</text></svg>'))
      .png()
      .toBuffer(),
  );
  fs.writeFileSync(path.join(dir, 'not-an-image.txt'), 'This is not an image.\n');

  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 2; i++) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`Sample insurance scope - page ${i}`, { x: 60, y: 720, size: 20, font });
    page.drawText('Line item: Remove and replace laminated shingles, 32 SQ', { x: 60, y: 680, size: 12, font });
  }
  fs.writeFileSync(path.join(dir, 'sample.pdf'), await pdf.save());

  console.log('Fixtures written to', dir);
}

await main();
