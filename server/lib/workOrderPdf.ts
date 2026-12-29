import fs from 'node:fs';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { WORK_ORDER_SECTIONS, type WorkOrderFields, type WorkOrderRun } from '../../shared/workOrders';

/*
 * The Work Order Agreement PDF, laid out like the company's own form: logo and address, the title,
 * the filled-in blanks, the five sections, and the signature lines. The rep's side is signed
 * automatically; a signed copy gets the homeowner's drawn signature and a signature certificate page.
 */

export interface WorkOrderPdfData {
  fields: WorkOrderFields;
  company: { name: string; street: string; cityZip: string; phone: string; website: string };
  rep: { name: string; signedOn: string };
  signed?: { name: string; signedOn: string; signaturePng: Buffer; certificate: [string, string][] };
}

const W = 612;
const H = 792;
const INK = rgb(0.07, 0.07, 0.07);
const GREY = rgb(0.4, 0.4, 0.4);
const PEN = rgb(0.09, 0.16, 0.36);
const asset = (...p: string[]) => fs.readFileSync(path.resolve('server/assets', ...p));
const clean = (s: string) => s.replace(/\t/g, ' ').replace(/[^\x20-\x7e -ɏ‐-‧‰-›€®©]/g, '');

export async function workOrderPdf(d: WorkOrderPdfData): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const reg = await doc.embedFont(asset('estimates', 'OpenSans-Regular.ttf'), { features: { liga: false } });
  const bold = await doc.embedFont(asset('estimates', 'OpenSans-Bold.ttf'), { features: { liga: false } });
  const script = await doc.embedFont(asset('warranty', 'GreatVibes-Regular.ttf'), { subset: true });
  const logo = await doc.embedPng(asset('estimates', 'logo.png'));
  const page = doc.addPage([W, H]);
  const t = (s: string, x: number, top: number, size: number, font: PDFFont = reg, color = INK) => page.drawText(clean(s), { x, y: H - top, size, font, color });
  const line = (x1: number, x2: number, top: number, p: PDFPage = page) => p.drawLine({ start: { x: x1, y: H - top }, end: { x: x2, y: H - top }, thickness: 0.9, color: INK });
  const fit = (font: PDFFont, s: string, size: number, width: number) => {
    let z = size;
    while (z > 6 && font.widthOfTextAtSize(clean(s), z) > width) z -= 0.25;
    return z;
  };

  // Header: logo and the company's address.
  const lw = 86;
  page.drawImage(logo, { x: 52, y: H - 62 - (lw * logo.height) / logo.width, width: lw, height: (lw * logo.height) / logo.width });
  [d.company.street, d.company.cityZip, `Phone: ${d.company.phone}`, d.company.website].forEach((l, i) => t(l, 148, 76 + i * 16.5, 9.5, bold));

  const title = 'Work Order Agreement Form';
  t(title, (W - bold.widthOfTextAtSize(title, 22)) / 2, 190, 22, bold);

  // The blanks, filled in.
  const field = (label: string, value: string, x: number, top: number, end: number) => {
    t(label, x, top, 11, bold);
    const lx = x + bold.widthOfTextAtSize(label, 11) + 3;
    line(lx, end, top + 2);
    if (value) t(value, lx + 4, top - 1, fit(reg, value, 10.5, end - lx - 8), reg);
  };
  const f = d.fields;
  const mid = 302;
  field('Owner Name:', f.ownerName, 52, 250, mid - 6);
  field('Insurance Company:', f.insuranceCompany, mid, 250, 560);
  field('Property Address:', f.address, 52, 283, 560);
  field('Phone Number:', f.phone, 52, 316, mid - 6);
  field('Email:', f.email, mid, 316, 560);
  field('Policy #:', f.policyNumber, 52, 349, mid - 6);
  field('Claim #:', f.claimNumber, mid, 349, 560);

  // The five sections, word for word.
  const size = 10.2;
  const lh = 15.4;
  let y = 395;
  const left = 70;
  const width = 560 - left;
  WORK_ORDER_SECTIONS.forEach((s, i) => {
    t(`${i + 1}.`, 56, y, size, reg);
    t(s.title, left, y, size, bold);
    if (s.underline) line(left, left + bold.widthOfTextAtSize(s.title, size), y + 2);
    y += lh;
    // Word wrap across runs.
    type Word = { text: string; run: WorkOrderRun };
    const words: Word[] = [];
    for (const run of s.body) for (const w of run.text.split(/(?<= )/)) if (w) words.push({ text: w, run });
    let x = left;
    for (const w of words) {
      const font = w.run.bold ? bold : reg;
      const ww = font.widthOfTextAtSize(w.text.trimEnd(), size);
      if (x + ww > left + width && x > left) {
        x = left;
        y += lh;
      }
      t(w.text, x, y, size, font);
      const full = font.widthOfTextAtSize(w.text, size);
      if (w.run.underline) line(x, x + (w.text.endsWith(' ') ? full : ww), y + 2);
      x += full;
    }
    y += lh + 2;
  });

  // Signatures.
  const sigTop = Math.min(Math.max(y + 30, 660), 715);
  t('Owner  Signature:', 52, sigTop, 9.5, bold);
  line(52 + bold.widthOfTextAtSize('Owner  Signature:', 9.5) + 4, 470, sigTop + 2);
  t('Date:', 476, sigTop, 9.5, bold);
  line(504, 560, sigTop + 2);
  const repLabel = `${d.company.name.replace(/ LLC$/, '')} Rep Signature:`;
  t(repLabel, 52, sigTop + 30, 9.5, bold);
  const repX = 52 + bold.widthOfTextAtSize(repLabel, 9.5) + 4;
  line(repX, 470, sigTop + 32);
  t('Date:', 476, sigTop + 30, 9.5, bold);
  line(504, 560, sigTop + 32);
  t(d.rep.name, repX + 6, sigTop + 28, fit(script, d.rep.name, 20, 470 - repX - 12), script, PEN);
  t(d.rep.signedOn, 506, sigTop + 29, 8.5, reg);
  t(`${d.rep.name}`, repX, sigTop + 42, 7, reg, GREY);

  if (d.signed) {
    const img = await doc.embedPng(d.signed.signaturePng);
    const ox = 52 + bold.widthOfTextAtSize('Owner  Signature:', 9.5) + 8;
    const h = Math.min(32, (img.height / img.width) * 300);
    const w = Math.min((img.width / img.height) * h, 470 - ox - 4);
    page.drawImage(img, { x: ox, y: H - sigTop + 1, width: w, height: h });
    t(d.signed.signedOn, 506, sigTop - 1, 8.5, reg);
    t(d.signed.name, ox, sigTop + 12, 7, reg, GREY);

    const cert = doc.addPage([W, H]);
    const ct = (s: string, x: number, top: number, sz: number, font: PDFFont = reg) => cert.drawText(clean(s), { x, y: H - top, size: sz, font, color: INK });
    ct('Signature Certificate', 52, 70, 18, bold);
    ct('This Work Order Agreement was signed electronically. This page is part of the signed document.', 52, 94, 9.5);
    let cy = 128;
    const wrap = (s: string, sz: number, wd: number) => {
      const out: string[] = [];
      let cur = '';
      for (const word of clean(s).split(/\s+/)) {
        const next = cur ? `${cur} ${word}` : word;
        if (reg.widthOfTextAtSize(next, sz) > wd && cur) {
          out.push(cur);
          cur = word;
        } else cur = next;
      }
      if (cur) out.push(cur);
      return out;
    };
    for (const [label, value] of d.signed.certificate) {
      ct(label, 52, cy, 9.5, bold);
      const lines = wrap(value, 9.5, 380);
      lines.forEach((l, i) => ct(l, 190, cy + i * 13, 9.5));
      cy += Math.max(1, lines.length) * 13 + 9;
    }
    ct('Signature', 52, cy + 16, 9.5, bold);
    const h2 = Math.min(60, (img.height / img.width) * 300);
    cert.drawImage(img, { x: 190, y: H - cy - h2, width: Math.min((img.width / img.height) * h2, 370), height: h2 });
  }

  doc.setTitle(`Work Order Agreement - ${d.fields.ownerName || d.fields.address}`);
  doc.setAuthor(d.company.name);
  return Buffer.from(await doc.save());
}
