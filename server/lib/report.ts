import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export interface ReportHeader {
  companyName: string;
  companyAddress: string;
  logoPng: Buffer | null;
  jobAddress: string;
  homeownerName: string;
  claimNumber: string | null;
  date: string; // already formatted for display
}

export interface ReportItem {
  jpeg: Buffer;
  width: number;
  height: number;
  caption: string;
  stamp: string;
}

const PAGE_W = 612; // US Letter
const PAGE_H = 792;
const M = 40;

/** Replaces characters the standard PDF fonts can't encode, instead of failing the whole report. */
export function safe(font: PDFFont, text: string) {
  let out = '';
  for (const ch of text.replace(/[\r\n\t]+/g, ' ')) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += ch === '’' || ch === '‘' ? "'" : ch === '“' || ch === '”' ? '"' : '?';
    }
  }
  return out;
}

export function wrap(font: PDFFont, text: string, size: number, maxWidth: number): string[] {
  const words = safe(font, text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= maxWidth) line = next;
    else {
      if (line) lines.push(line);
      line = w;
      while (font.widthOfTextAtSize(line, size) > maxWidth && line.length > 1) {
        // Very long word: hard-break it.
        let cut = line.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > maxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

export async function buildPhotoReport(header: ReportHeader, items: ReportItem[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Photo report - ${header.jobAddress}`);
  pdf.setAuthor(header.companyName);
  pdf.setCreator(header.companyName);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = header.logoPng ? await pdf.embedPng(header.logoPng) : null;
  const dark = rgb(0.1, 0.12, 0.15);
  const grey = rgb(0.4, 0.42, 0.45);

  let page: PDFPage = pdf.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - M;

  // Header: logo, company, then job details.
  let textX = M;
  if (logo) {
    const s = Math.min(64 / logo.height, 140 / logo.width);
    page.drawImage(logo, { x: M, y: y - logo.height * s, width: logo.width * s, height: logo.height * s });
    textX = M + logo.width * s + 14;
  }
  page.drawText(safe(bold, header.companyName), { x: textX, y: y - 18, size: 18, font: bold, color: dark });
  if (header.companyAddress) {
    page.drawText(safe(regular, header.companyAddress), { x: textX, y: y - 36, size: 10, font: regular, color: grey });
  }
  y -= logo ? 78 : 52;
  page.drawLine({ start: { x: M, y }, end: { x: PAGE_W - M, y }, thickness: 1, color: rgb(0.85, 0.86, 0.88) });
  y -= 22;
  page.drawText('Photo report', { x: M, y, size: 15, font: bold, color: dark });
  y -= 20;
  const rows: [string, string][] = [
    ['Homeowner', header.homeownerName],
    ['Job address', header.jobAddress],
    ['Claim number', header.claimNumber || '-'],
    ['Date', header.date],
  ];
  for (const [label, value] of rows) {
    page.drawText(`${label}:`, { x: M, y, size: 10, font: bold, color: dark });
    page.drawText(safe(regular, value), { x: M + 82, y, size: 10, font: regular, color: dark });
    y -= 15;
  }
  y -= 10;

  const maxW = PAGE_W - 2 * M;
  const maxH = 270;
  for (const item of items) {
    const img = await pdf.embedJpg(item.jpeg);
    const s = Math.min(maxW / item.width, maxH / item.height, 1);
    const w = item.width * s;
    const h = item.height * s;
    const captionLines = item.caption ? wrap(regular, item.caption, 10, maxW) : [];
    const needed = h + 18 + captionLines.length * 13 + 22;
    if (y - needed < M) {
      page = pdf.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - M;
    }
    page.drawImage(img, { x: M + (maxW - w) / 2, y: y - h, width: w, height: h });
    y -= h + 14;
    // The caption goes right under its photo, then the small date stamp.
    for (const line of captionLines) {
      page.drawText(line, { x: M, y, size: 10, font: regular, color: dark });
      y -= 13;
    }
    page.drawText(safe(regular, item.stamp), { x: M, y, size: 8, font: regular, color: grey });
    y -= 29;
  }

  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const label = `${safe(regular, header.companyName)} - page ${i + 1} of ${pages.length}`;
    p.drawText(label, { x: M, y: 20, size: 8, font: regular, color: grey });
  });
  return pdf.save();
}
