import fs from 'node:fs';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, setCharacterSpacing, type PDFFont, type PDFImage, type PDFPage, type RGB } from 'pdf-lib';
import { parseDescription, type EstimateItem, type EstimateTemplate, type Run } from '../../shared/estimates';
import { money } from './invoicePdf';

/*
 * The estimate PDF, laid out like the company's own estimates: a photo cover, the line items, a
 * summary with the signature lines, the color chart, and the Terms and Conditions (the company's own
 * pages, server/assets/estimates/terms.pdf). The rep's signature is put in automatically; the
 * homeowner's goes in when they sign online, with a signature certificate page at the end.
 */

export interface EstimatePdfData {
  number: number;
  template: Pick<EstimateTemplate, 'coverTitle' | 'cover' | 'colorPages' | 'colorTitle'>;
  title: string;
  preparedOn: string; // "December 16, 2026"
  homeowner: { name: string; email: string; phone: string; street: string; cityLine: string };
  rep: { name: string; signedOn: string };
  company: { name: string; address: string; phone: string; website: string; email: string };
  items: EstimateItem[];
  totalCents: number;
  notes: string;
  signed?: {
    name: string;
    signedOn: string;
    signaturePng: Buffer;
    certificate: [string, string][]; // label, value rows for the signature certificate
  };
}

const W = 612;
const H = 792;
const INK = rgb(0.157, 0.216, 0.243); // #28373e
const GREY = rgb(0.42, 0.475, 0.502); // #6b7980
const LIGHT = rgb(0.455, 0.514, 0.545); // #74838b
const RULE = rgb(0.8, 0.8, 0.8);
const CARD = rgb(0.929, 0.941, 0.949);
const PEN = rgb(0.09, 0.16, 0.36);
const WHITE = rgb(1, 1, 1);

const dir = (...p: string[]) => path.resolve('server/assets', ...p);
const cache = new Map<string, Buffer>();
const file = (...p: string[]) => {
  const k = p.join('/');
  if (!cache.has(k)) cache.set(k, fs.readFileSync(dir(...p)));
  return cache.get(k)!;
};

/** Removes characters the fonts can't draw (so a pasted emoji doesn't break the PDF). */
const clean = (s: string) => s.replace(/\t/g, ' ').replace(/[™℠]/g, '').replace(/[^\x20-\x7e -ɏ‐-‧‰-›€®©]/g, '');

interface Fonts {
  reg: PDFFont;
  bold: PDFFont;
  black: PDFFont;
  sansReg: PDFFont;
  sansBold: PDFFont;
  script: PDFFont;
}

type Word = { text: string; font: PDFFont; space: boolean };

/** Breaks runs of text into lines that fit `width`. */
function wrapRuns(runs: Run[], f: Fonts, size: number, width: number): Word[][] {
  const words: Word[] = [];
  for (const r of runs) {
    const font = r.bold ? f.black : f.reg;
    const parts = clean(r.text).split(/(\s+)/);
    for (const p of parts) {
      if (!p) continue;
      if (/^\s+$/.test(p)) words.push({ text: ' ', font: f.reg, space: true });
      else words.push({ text: p, font, space: false });
    }
  }
  const lines: Word[][] = [];
  let line: Word[] = [];
  let x = 0;
  for (const w of words) {
    const wd = w.font.widthOfTextAtSize(w.text, size);
    if (w.space) {
      if (line.length) {
        line.push(w);
        x += wd;
      }
      continue;
    }
    if (x + wd > width && line.length) {
      while (line.length && line[line.length - 1].space) line.pop();
      lines.push(line);
      line = [];
      x = 0;
    }
    line.push(w);
    x += wd;
  }
  while (line.length && line[line.length - 1].space) line.pop();
  if (line.length) lines.push(line);
  return lines;
}

function drawWords(page: PDFPage, words: Word[], x: number, top: number, size: number, color: RGB, underline = false) {
  let cx = x;
  for (const w of words) {
    page.drawText(w.text, { x: cx, y: H - top, size, font: w.font, color });
    cx += w.font.widthOfTextAtSize(w.text, size);
  }
  if (underline) page.drawLine({ start: { x, y: H - top - 3 }, end: { x: cx, y: H - top - 3 }, thickness: 1, color });
  return cx;
}

const text = (page: PDFPage, s: string, x: number, top: number, size: number, font: PDFFont, color: RGB = INK) =>
  page.drawText(clean(s), { x, y: H - top, size, font, color });
const right = (page: PDFPage, s: string, rx: number, top: number, size: number, font: PDFFont, color: RGB = INK) =>
  page.drawText(clean(s), { x: rx - font.widthOfTextAtSize(clean(s), size), y: H - top, size, font, color });
const box = (page: PDFPage, x: number, top: number, w: number, h: number, opts: { fill?: RGB; border?: RGB; borderWidth?: number; opacity?: number; borderOpacity?: number }) =>
  page.drawRectangle({ x, y: H - top - h, width: w, height: h, color: opts.fill, borderColor: opts.border, borderWidth: opts.borderWidth ?? (opts.border ? 1 : 0), opacity: opts.opacity, borderOpacity: opts.borderOpacity });

function fitText(font: PDFFont, s: string, size: number, width: number) {
  let z = size;
  while (z > 6 && font.widthOfTextAtSize(clean(s), z) > width) z -= 0.25;
  return z;
}

export async function estimatePdf(d: EstimatePdfData): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  // Whole fonts: pdf-lib's subsetting drops letters from some fonts.
  const f: Fonts = {
    reg: await doc.embedFont(file('estimates', 'Urbanist-Regular.ttf'), { features: { liga: false } }),
    bold: await doc.embedFont(file('estimates', 'Urbanist-Bold.ttf'), { features: { liga: false } }),
    black: await doc.embedFont(file('estimates', 'Urbanist-Black.ttf'), { features: { liga: false } }),
    sansReg: await doc.embedFont(file('estimates', 'OpenSans-Regular.ttf'), { features: { liga: false } }),
    sansBold: await doc.embedFont(file('estimates', 'OpenSans-Bold.ttf'), { features: { liga: false } }),
    script: await doc.embedFont(file('warranty', 'GreatVibes-Regular.ttf'), { subset: true }),
  };
  const logo = await doc.embedPng(file('estimates', 'logo.png'));
  const logoH = (w: number) => (w * logo.height) / logo.width;
  let pageNo = 1;

  const footer = (page: PDFPage) => {
    page.drawLine({ start: { x: 24, y: H - 639.5 }, end: { x: 588, y: H - 639.5 }, thickness: 1, color: RULE });
    const lines = [d.rep.name, d.company.name, d.company.address, [d.company.phone, d.company.website].filter(Boolean).join('  |  '), d.company.email].filter(Boolean);
    lines.forEach((l, i) => text(page, l, 25, 701 + i * 12, 10.1, f.reg));
    page.drawImage(logo, { x: W - 28 - 136, y: H - 676 - logoH(136), width: 136, height: logoH(136) });
    text(page, String(pageNo), 11, 780, 10, f.reg, LIGHT);
  };
  const header = (page: PDFPage, title: string, titleFont = f.black) => {
    box(page, 9, 9, 594, 9, { fill: INK });
    text(page, title, 10, 43, fitText(titleFont, title, 20, 590), titleFont);
  };
  const newPage = () => {
    pageNo += 1;
    return doc.addPage([W, H]);
  };

  // 1. Cover.
  {
    const page = doc.addPage([W, H]);
    const photo = await doc.embedJpg(file('estimates', d.template.cover));
    page.drawImage(photo, { x: 0, y: H - 632, width: W, height: 632 });
    box(page, 0, 0, W, 632, { fill: rgb(0.08, 0.1, 0.12), opacity: 0.42 });
    box(page, 0, 632, W, 9, { fill: INK });
    const titleLines = wrapRuns([{ text: d.title || d.template.coverTitle, bold: true }], { ...f, black: f.sansBold }, 31, 285).map((l) => l.map((w) => w.text).join(''));
    const lastBase = 545;
    const firstBase = lastBase - (titleLines.length - 1) * 34;
    titleLines.forEach((l, i) => text(page, l, 57, firstBase + i * 34, 31, f.sansBold, WHITE));
    const who = [d.homeowner.email, d.homeowner.phone, d.homeowner.street, d.homeowner.cityLine].filter(Boolean);
    const whoTop = firstBase - 31 - 34 - who.length * 14.5 - 29;
    text(page, 'Prepared for', 58, whoTop, 11, f.sansBold, WHITE);
    text(page, d.homeowner.name, 58, whoTop + 14.5, 11, f.sansBold, WHITE);
    who.forEach((l, i) => text(page, l, 58, whoTop + 29 + i * 14.5, 11, f.sansReg, WHITE));
    box(page, 58, 566, 166, 50, { border: WHITE, borderWidth: 0.8, borderOpacity: 0.4 });
    page.pushOperators(setCharacterSpacing(2.2));
    text(page, 'DATE PREPARED', 74, 585, 10, f.sansReg, WHITE);
    page.pushOperators(setCharacterSpacing(1.2));
    text(page, d.preparedOn, 74, 601, 10, f.sansBold, WHITE);
    page.pushOperators(setCharacterSpacing(0));
    text(page, [d.company.name, d.rep.name].filter(Boolean).join(' | '), 57, 684, 11.5, f.sansBold, rgb(0.13, 0.13, 0.13));
    [d.company.address, [d.company.phone, d.company.website].filter(Boolean).join('  |  '), d.company.email]
      .filter(Boolean)
      .forEach((l, i) => text(page, l, 57, 701 + i * 17, 11.5, f.sansReg, rgb(0.13, 0.13, 0.13)));
    page.drawImage(logo, { x: W - 44 - 150, y: H - 668 - logoH(150), width: 150, height: logoH(150) });
  }

  // 2. Line items: on one page when a slightly smaller size fits them, else on as many as they need.
  {
    const BOTTOM = 622;
    type Line = { words: Word[]; x: number; bullet: boolean; underline: boolean; amount?: string; gapBefore: number; group: number };
    const layout = (size: number) => {
      const out: Line[] = [];
      let group = 0;
      d.items.forEach((item, idx) => {
        group += 1;
        const titleLines = wrapRuns([{ text: item.title, bold: false }], f, size, 470);
        titleLines.forEach((l, i) => out.push({ words: l, x: 22, bullet: false, underline: false, amount: i === 0 && item.amountCents !== null ? money(item.amountCents) : undefined, gapBefore: i === 0 && idx > 0 ? 18 : 0, group }));
        let prev: string | null = 'title';
        for (const block of parseDescription(item.description)) {
          group += 1;
          const indent = block.kind === 'bullet' ? 30 : 0;
          const gap = prev === 'title' ? 9 : prev === 'bullet' && block.kind === 'bullet' ? 1.5 : prev === 'callout' ? 13 : prev === 'bullet' ? 7 : block.kind === 'callout' ? 10 : 8;
          wrapRuns(block.runs, f, size, 566 - indent).forEach((l, i) =>
            out.push({ words: l, x: 22 + indent, bullet: block.kind === 'bullet' && i === 0, underline: block.kind === 'callout', gapBefore: i === 0 ? gap : 0, group }),
          );
          prev = block.kind;
        }
      });
      return out;
    };
    const height = (lines: Line[], lh: number) => lines.reduce((h, l) => h + lh + l.gapBefore, 0) + 44;
    let size = 9.8;
    let lines = layout(size);
    for (let s = 9.6; s >= 8.8 && height(lines, size * 1.163) > BOTTOM - 131; s -= 0.2) {
      const trial = layout(s);
      if (height(trial, s * 1.163) <= BOTTOM - 131 || s - 0.2 < 8.8) {
        size = s;
        lines = trial;
      }
      if (height(trial, s * 1.163) <= BOTTOM - 131) break;
    }
    const LH = size * 1.163;
    let page = newPage();
    let y = 0;
    const start = () => {
      header(page, d.company.name);
      text(page, d.company.website, 22, 73, 10.8, f.reg);
      text(page, 'Item', 22, 100, 8.2, f.reg, GREY);
      right(page, 'Amount', 590, 100, 8.2, f.reg, GREY);
      page.drawLine({ start: { x: 22, y: H - 110 }, end: { x: 590, y: H - 110 }, thickness: 1, color: INK });
      y = 131;
    };
    const next = () => {
      footer(page);
      page = newPage();
      start();
    };
    start();
    lines.forEach((l, i) => {
      // Keep a bullet or paragraph together when it would split across pages.
      if (l.gapBefore || i === 0) {
        const groupH = lines.filter((x) => x.group === l.group).length * LH;
        if (y + l.gapBefore + groupH > BOTTOM && y > 140) next();
        else y += l.gapBefore;
      } else if (y + LH > BOTTOM) next();
      if (l.gapBefore && l.amount && i > 0) page.drawLine({ start: { x: 22, y: H - (y - 12) }, end: { x: 590, y: H - (y - 12) }, thickness: 0.6, color: CARD });
      if (l.bullet) page.drawCircle({ x: 45, y: H - y + size * 0.33, size: 1.8, color: INK });
      drawWords(page, l.words, l.x, y, size, INK, l.underline);
      if (l.amount) right(page, l.amount, 590, y, size, f.reg);
      y += LH;
    });
    if (y + 44 > BOTTOM + 10) next();
    y += 4;
    page.drawLine({ start: { x: 22, y: H - y }, end: { x: 590, y: H - y }, thickness: 1, color: INK });
    text(page, 'Estimate subtotal', 22, y + 24, 13.5, f.reg);
    right(page, money(d.totalCents), 590, y + 17, 13.5, f.reg);
    footer(page);
  }

  // 3. Summary and signatures.
  {
    const page = newPage();
    header(page, 'Summary');
    text(page, 'Please review and sign the proposal with any notes.', 23, 70, 9.8, f.reg);
    box(page, 24, 96, 564, 59, { border: CARD, borderWidth: 2 });
    text(page, d.company.name, 42, 118, 12.3, f.reg);
    text(page, d.company.website, 42, 137, 12.3, f.reg);
    right(page, money(d.totalCents), 566, 117, 12, f.reg);
    page.drawLine({ start: { x: 306, y: H - 177 }, end: { x: 590, y: H - 177 }, thickness: 1, color: INK });
    text(page, 'Total', 306, 195, 12, f.black);
    right(page, money(d.totalCents), 590, 195, 12, f.black);
    text(page, 'Customer notes', 22, 225, 10, f.reg, GREY);
    box(page, 24, 243, 564, 125, { border: RULE });
    const noteLines = d.notes
      .split('\n')
      .flatMap((p) => (p.trim() ? wrapRuns([{ text: p, bold: false }], f, 10, 540) : [[]]))
      .slice(0, 9);
    noteLines.forEach((l, i) => drawWords(page, l, 32, 262 + i * 12.5, 10, GREY));

    const sigLine = (top: number, label: string) => {
      page.drawLine({ start: { x: 24, y: H - top }, end: { x: 396, y: H - top }, thickness: 0.8, color: GREY });
      page.drawLine({ start: { x: 410, y: H - top }, end: { x: 590, y: H - top }, thickness: 0.8, color: GREY });
      text(page, label, 26, top + 16, 9.7, f.reg);
      text(page, 'Date', 412, top + 16, 9.7, f.reg);
    };
    sigLine(443, d.homeowner.name);
    sigLine(500, `${d.rep.name}, ${d.company.name}`);
    if (d.signed) {
      const img: PDFImage = await doc.embedPng(d.signed.signaturePng);
      const h = Math.min(40, (img.height / img.width) * 300);
      const w = (img.width / img.height) * h;
      page.drawImage(img, { x: 30, y: H - 441, width: Math.min(w, 360), height: h });
      text(page, d.signed.signedOn, 412, 437, 10, f.reg);
    }
    text(page, d.rep.name, 32, 494, fitText(f.script, d.rep.name, 24, 350), f.script, PEN);
    text(page, d.rep.signedOn, 412, 494, 10, f.reg);
    const agree = wrapRuns([{ text: 'By signing this document you agree to the statement of works provided by NC Farmer Roofing and in accordance with any terms described within.', bold: false }], f, 10, 548);
    agree.forEach((l, i) => drawWords(page, l, 22, 555 + i * 19, 10, LIGHT));
    footer(page);
  }

  // 4. Color chart.
  for (const group of d.template.colorTitle ? [d.template.colorPages] : d.template.colorPages.map((p) => [p])) {
    const page = newPage();
    if (!d.template.colorTitle) {
      // A full-page sheet from the manufacturer (JD Metals): shown as it is.
      const img = await doc.embedJpg(file('estimates', group[0]));
      page.drawImage(img, { x: 0, y: 0, width: W, height: H });
      continue;
    }
    header(page, d.template.colorTitle);
    const imgs = await Promise.all(group.map((g) => doc.embedJpg(file('estimates', g))));
    const slot = (622 - 66) / imgs.length;
    imgs.forEach((img, i) => {
      const scale = Math.min(566 / img.width, (slot - 10) / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      page.drawImage(img, { x: (W - w) / 2, y: H - (66 + i * slot) - h, width: w, height: h });
    });
    text(page, 'Colors are shown as closely as a screen or printer allows. Ask us for a sample before you choose.', 22, 630, 8.5, f.reg, GREY);
    footer(page);
  }

  // 5. Terms and Conditions: the company's pages, with this rep in the footer.
  {
    const terms = await PDFDocument.load(file('estimates', 'terms.pdf'));
    const copied = await doc.copyPages(terms, terms.getPageIndices());
    for (const page of copied) {
      pageNo += 1;
      doc.addPage(page);
      box(page, 20, 684, 300, 72, { fill: WHITE });
      box(page, 4, 766, 40, 20, { fill: WHITE });
      const lines = [d.rep.name, d.company.name, d.company.address, [d.company.phone, d.company.website].filter(Boolean).join('  |  '), d.company.email].filter(Boolean);
      lines.forEach((l, i) => text(page, l, 25, 701 + i * 12, 10.1, f.reg));
      text(page, String(pageNo), 11, 780, 10, f.reg, LIGHT);
    }
  }

  // 6. Signature certificate (signed copies only).
  if (d.signed) {
    const page = newPage();
    header(page, 'Signature Certificate');
    text(page, `Estimate #${d.number} was signed electronically. This page is part of the signed document.`, 22, 72, 10, f.reg);
    let y = 104;
    for (const [label, value] of d.signed.certificate) {
      text(page, label, 22, y, 9.5, f.black);
      const lines = wrapRuns([{ text: value, bold: false }], f, 9.5, 400);
      lines.forEach((l, i) => drawWords(page, l, 180, y + i * 12, 9.5, INK));
      y += Math.max(1, lines.length) * 12 + 9;
    }
    y += 6;
    text(page, 'Signature', 22, y + 14, 9.5, f.black);
    const img = await doc.embedPng(d.signed.signaturePng);
    const h = Math.min(60, (img.height / img.width) * 300);
    page.drawImage(img, { x: 180, y: H - y - h, width: Math.min((img.width / img.height) * h, 380), height: h });
    footer(page);
  }

  doc.setTitle(`Estimate #${d.number} - ${d.homeowner.name}`);
  doc.setAuthor(d.company.name);
  return Buffer.from(await doc.save());
}
