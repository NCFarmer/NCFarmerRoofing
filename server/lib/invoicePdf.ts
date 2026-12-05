import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export interface InvoicePdfData {
  company: { name: string; address: string; phone: string; website: string; logoPng: Buffer | null };
  number: number;
  issuedOn: string; // already formatted, e.g. "December 3, 2026"
  billTo: { name: string; address: string; email: string | null; phone: string | null };
  job: { id: number; claimNumber: string | null; insuranceCompany: string | null };
  items: { title: string; description: string; amountCents: number }[];
  totalCents: number;
  depositCents: number | null;
  finalKind: 'due' | 'paid';
  finalCents: number;
  notes: string | null;
}

export const money = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });

/** 9196915444 -> (919) 691-5444; anything else is shown as typed. */
export function formatPhone(p: string) {
  const d = p.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p;
}

const W = 612; // US Letter
const H = 792;
const M = 48;
const INK = rgb(0.094, 0.094, 0.094); // logo black
const GREY = rgb(0.42, 0.42, 0.42);
const RULE = rgb(0.85, 0.85, 0.85);
const RED = rgb(0.533, 0.145, 0.153); // logo barn red

function safe(font: PDFFont, text: string) {
  let out = '';
  for (const ch of text.replace(/\t/g, ' ')) {
    if (ch === '\n') {
      out += ch;
      continue;
    }
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += ch === '’' || ch === '‘' ? "'" : ch === '“' || ch === '”' ? '"' : ch === '–' || ch === '—' ? '-' : '?';
    }
  }
  return out;
}

function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const para of safe(font, text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) line = next;
      else {
        if (line) lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

export async function buildInvoicePdf(d: InvoicePdfData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Invoice ${d.number}`);
  pdf.setAuthor(d.company.name);
  pdf.setCreator(d.company.name);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = d.company.logoPng ? await pdf.embedPng(d.company.logoPng) : null;

  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - M;
  const text = (t: string, x: number, yy: number, size = 10, font = regular, color = INK) => page.drawText(safe(font, t), { x, y: yy, size, font, color });
  const right = (t: string, xRight: number, yy: number, size = 10, font = regular, color = INK) =>
    text(t, xRight - font.widthOfTextAtSize(safe(font, t), size), yy, size, font, color);

  // ---- Header: logo, company details; "INVOICE" on the right ----
  let leftBottom = y;
  if (logo) {
    const s = Math.min(170 / logo.width, 95 / logo.height);
    page.drawImage(logo, { x: M, y: y - logo.height * s, width: logo.width * s, height: logo.height * s });
    leftBottom = y - logo.height * s - 8;
  } else {
    text(d.company.name, M, y - 18, 18, bold);
    leftBottom = y - 30;
  }
  const contact = [d.company.address, d.company.phone && formatPhone(d.company.phone), d.company.website].filter(Boolean) as string[];
  for (const line of contact) {
    leftBottom -= 12;
    text(line, M, leftBottom, 9.5, regular, GREY);
  }

  right('INVOICE', W - M, y - 22, 26, bold, RED);
  right(`Invoice #${d.number}`, W - M, y - 44, 11, bold);
  right(`Date: ${d.issuedOn}`, W - M, y - 59, 10, regular, GREY);
  if (d.finalKind === 'paid') right('PAID', W - M, y - 80, 14, bold, rgb(0.08, 0.45, 0.25));

  y = Math.min(leftBottom, y - 90) - 22;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: RULE });
  y -= 20;

  // ---- Bill to / Job ----
  text('BILL TO', M, y, 8.5, bold, GREY);
  text('PROJECT', W / 2 + 20, y, 8.5, bold, GREY);
  y -= 15;
  const billLines = [d.billTo.name, ...wrap(regular, d.billTo.address, 10, W / 2 - M - 10), d.billTo.email, d.billTo.phone && formatPhone(d.billTo.phone)].filter(Boolean) as string[];
  const jobLines = [`Job #${d.job.id}`, d.job.insuranceCompany && `Insurance: ${d.job.insuranceCompany}`, d.job.claimNumber && `Claim #: ${d.job.claimNumber}`].filter(Boolean) as string[];
  const rows = Math.max(billLines.length, jobLines.length);
  for (let i = 0; i < rows; i++) {
    if (billLines[i]) text(billLines[i], M, y, 10, i === 0 ? bold : regular);
    if (jobLines[i]) text(jobLines[i], W / 2 + 20, y, 10);
    y -= 13;
  }
  y -= 14;

  // ---- Items ----
  const descWidth = W - 2 * M - 120;
  const tableHeader = () => {
    page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 20, color: rgb(0.95, 0.95, 0.95) });
    text('DESCRIPTION', M + 8, y, 8.5, bold, GREY);
    right('AMOUNT', W - M - 8, y, 8.5, bold, GREY);
    y -= 24;
  };
  tableHeader();
  for (const item of d.items) {
    const descLines = item.description ? wrap(regular, item.description, 9, descWidth) : [];
    const titleLines = wrap(bold, item.title, 10.5, descWidth);
    const need = titleLines.length * 14 + descLines.length * 11.5 + 14;
    if (y - need < M + 140) {
      page = pdf.addPage([W, H]);
      y = H - M;
      tableHeader();
    }
    titleLines.forEach((l, i) => {
      text(l, M + 8, y, 10.5, bold);
      if (i === 0) right(money(item.amountCents), W - M - 8, y, 10.5, bold);
      y -= 14;
    });
    for (const l of descLines) {
      text(l, M + 8, y, 9, regular, GREY);
      y -= 11.5;
    }
    y -= 4;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: RULE });
    y -= 16;
  }

  // ---- Totals ----
  if (y < M + 120) {
    page = pdf.addPage([W, H]);
    y = H - M;
  }
  const labelX = W - M - 230;
  const total = (label: string, value: string, strong = false) => {
    text(label, labelX, y, strong ? 12 : 10.5, strong ? bold : regular);
    right(value, W - M - 8, y, strong ? 12 : 10.5, strong ? bold : regular);
    y -= strong ? 20 : 16;
  };
  total('Total', money(d.totalCents));
  if (d.depositCents !== null) total('Deposit Made', `-${money(d.depositCents)}`);
  page.drawLine({ start: { x: labelX, y: y + 8 }, end: { x: W - M, y: y + 8 }, thickness: 1, color: INK });
  y -= 4;
  total(d.finalKind === 'paid' ? 'Final Amount Paid' : 'Final Amount Due', money(d.finalCents), true);

  // ---- Notes ----
  if (d.notes?.trim()) {
    y -= 16;
    const lines = wrap(regular, d.notes.trim(), 10, W - 2 * M);
    if (y - lines.length * 13 - 20 < M + 30) {
      page = pdf.addPage([W, H]);
      y = H - M;
    }
    text('NOTES', M, y, 8.5, bold, GREY);
    y -= 15;
    for (const l of lines) {
      text(l, M, y, 10);
      y -= 13;
    }
  }

  // ---- Footer on every page ----
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const footer = `Thank you for your business!${d.company.website ? `  ·  ${d.company.website}` : ''}${pages.length > 1 ? `  ·  Page ${i + 1} of ${pages.length}` : ''}`;
    const f = safe(regular, footer);
    p.drawText(f, { x: (W - regular.widthOfTextAtSize(f, 9)) / 2, y: 28, size: 9, font: regular, color: GREY });
  });
  return pdf.save();
}
