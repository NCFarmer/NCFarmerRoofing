import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { safe, wrap } from './report';

export interface PhotosPdfPhoto {
  jpeg: Buffer;
  width: number;
  height: number;
  caption: string | null;
  /** Already formatted, e.g. "Dec 5, 2026, 2:14 PM". */
  taken: string;
}

const LONG = 792; // US Letter, 8.5 x 11 in
const SHORT = 612;
const M = 36;
const FOOTER = 44;

/**
 * One photo per page, as large as the page allows. Landscape photos get a landscape page.
 * Each page's footer has the address, the page count, when the photo was taken, and its caption.
 */
export async function buildPhotosPdf(title: { address: string; companyName: string }, items: PhotosPdfPhoto[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Photos - ${title.address}`);
  pdf.setAuthor(title.companyName);
  pdf.setCreator(title.companyName);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const grey = rgb(0.4, 0.43, 0.48);

  for (const [i, item] of items.entries()) {
    const landscape = item.width > item.height;
    const [w, h] = landscape ? [LONG, SHORT] : [SHORT, LONG];
    const page = pdf.addPage([w, h]);
    const img = await pdf.embedJpg(item.jpeg);
    const boxW = w - 2 * M;
    const boxH = h - 2 * M - FOOTER;
    const scale = Math.min(boxW / item.width, boxH / item.height);
    const iw = item.width * scale;
    const ih = item.height * scale;
    page.drawImage(img, { x: (w - iw) / 2, y: M + FOOTER + (boxH - ih) / 2, width: iw, height: ih });

    const count = `Photo ${i + 1} of ${items.length}`;
    page.drawText(safe(bold, title.address), { x: M, y: M + 26, size: 9, font: bold, color: rgb(0.1, 0.12, 0.15) });
    page.drawText(count, { x: w - M - regular.widthOfTextAtSize(count, 9), y: M + 26, size: 9, font: regular, color: grey });
    const detail = [item.taken, item.caption?.trim()].filter(Boolean).join('  ·  ');
    const lines = wrap(regular, detail, 8.5, boxW).slice(0, 2);
    lines.forEach((line, n) => page.drawText(line, { x: M, y: M + 13 - n * 11, size: 8.5, font: regular, color: grey }));
  }
  return pdf.save();
}
