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
const CAPTION_SIZE = 11;
const CAPTION_LH = 14;
const CAPTION_MAX_LINES = 8;

/**
 * One photo per page, as large as the page allows. Landscape photos get a landscape page.
 * A photo's caption is printed right below it. Each page's footer has the address, the page count
 * and when the photo was taken.
 */
export async function buildPhotosPdf(title: { address: string; companyName: string }, items: PhotosPdfPhoto[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Photos - ${title.address}`);
  pdf.setAuthor(title.companyName);
  pdf.setCreator(title.companyName);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const grey = rgb(0.4, 0.43, 0.48);
  const dark = rgb(0.1, 0.12, 0.15);

  for (const [i, item] of items.entries()) {
    const landscape = item.width > item.height;
    const [w, h] = landscape ? [LONG, SHORT] : [SHORT, LONG];
    const page = pdf.addPage([w, h]);
    const img = await pdf.embedJpg(item.jpeg);
    const boxW = w - 2 * M;
    // The caption sits right under the photo, so its space comes out of the photo's box.
    let captionLines = item.caption?.trim() ? wrap(regular, item.caption.trim(), CAPTION_SIZE, boxW) : [];
    if (captionLines.length > CAPTION_MAX_LINES) {
      captionLines = captionLines.slice(0, CAPTION_MAX_LINES);
      captionLines[CAPTION_MAX_LINES - 1] = `${captionLines[CAPTION_MAX_LINES - 1].replace(/\s*\S*$/, '')}...`;
    }
    const captionH = captionLines.length ? 10 + captionLines.length * CAPTION_LH : 0;
    const boxH = h - 2 * M - FOOTER - captionH;
    const scale = Math.min(boxW / item.width, boxH / item.height);
    const iw = item.width * scale;
    const ih = item.height * scale;
    // Photo and caption together are centred in the space above the footer.
    const top = h - M - (boxH - ih) / 2;
    page.drawImage(img, { x: (w - iw) / 2, y: top - ih, width: iw, height: ih });
    captionLines.forEach((line, n) => {
      const lw = regular.widthOfTextAtSize(line, CAPTION_SIZE);
      page.drawText(line, { x: (w - lw) / 2, y: top - ih - 10 - CAPTION_SIZE - n * CAPTION_LH, size: CAPTION_SIZE, font: regular, color: dark });
    });

    const count = `Photo ${i + 1} of ${items.length}`;
    page.drawText(safe(bold, title.address), { x: M, y: M + 26, size: 9, font: bold, color: dark });
    page.drawText(count, { x: w - M - regular.widthOfTextAtSize(count, 9), y: M + 26, size: 9, font: regular, color: grey });
    page.drawText(safe(regular, item.taken), { x: M, y: M + 13, size: 8.5, font: regular, color: grey });
  }
  return pdf.save();
}
