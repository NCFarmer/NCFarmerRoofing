import fs from 'node:fs';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

/*
 * The Limited Lifetime Workmanship Warranty certificate, filled in for one job. The certificate
 * itself is the company's own PDF (server/assets/warranty/warranty-template.pdf); this writes the
 * homeowner, dates, address and roof system into its boxes, and the owners' signatures (Great Vibes,
 * a script font) on the signature line. Fonts are SIL Open Font License (see the OFL files there).
 */

export interface WarrantyData {
  homeowner: string;
  completedOn: string; // already formatted, e.g. "December 3, 2026"
  address: string;
  roofSystem: string;
  issuedOn: string;
  signers: string[];
}

export const WARRANTY_SIGNERS = ['Niko F', 'David M'];

const dir = () => path.resolve('server/assets/warranty');
let assets: { template: Buffer; text: Buffer; script: Buffer } | null = null;
const load = () =>
  (assets ??= {
    template: fs.readFileSync(path.join(dir(), 'warranty-template.pdf')),
    text: fs.readFileSync(path.join(dir(), 'Carlito-Regular.ttf')),
    script: fs.readFileSync(path.join(dir(), 'GreatVibes-Regular.ttf')),
  });

const INK = rgb(0.133, 0.133, 0.133); // the certificate's body text (#222)
const PEN = rgb(0.09, 0.16, 0.36); // blue-black ink for the signatures
const H = 792; // US Letter; positions below are measured from the top, like the template's layout

/** Writes text in a box, shrinking it to fit the width if it's long. */
function put(page: PDFPage, font: PDFFont, text: string, x: number, top: number, width: number, size: number, color = INK) {
  const clean = text.replace(/\s+/g, ' ').trim();
  let s = size;
  while (s > 7 && font.widthOfTextAtSize(clean, s) > width) s -= 0.25;
  page.drawText(clean, { x, y: H - top, size: s, font, color });
}

export async function warrantyPdf(d: WarrantyData): Promise<Buffer> {
  const a = load();
  const doc = await PDFDocument.load(a.template);
  doc.registerFontkit(fontkit);
  // Whole (pdf-lib's subsetting drops letters from this font), and no ligatures so the text copies cleanly.
  const text = await doc.embedFont(a.text, { features: { liga: false, clig: false } });
  const script = await doc.embedFont(a.script, { subset: true });
  const [p1, p2] = doc.getPages();

  // Page 1: the boxes under HOMEOWNER NAME, INSTALLATION COMPLETION DATE, PROPERTY ADDRESS, ROOF SYSTEM.
  put(p1, text, d.homeowner, 59.5, 287, 236, 12);
  put(p1, text, d.completedOn, 304.5, 287, 246, 12);
  put(p1, text, d.address, 59.5, 328, 491, 12);
  put(p1, text, d.roofSystem, 59.5, 369, 491, 12);

  // Page 2: signatures on the line above AUTHORIZED REPRESENTATIVE SIGNATURE, and the date of issuance.
  const signers = d.signers.filter(Boolean);
  const slot = 255 / Math.max(signers.length, 1);
  signers.forEach((name, i) => put(p2, script, name, 300 + i * slot, 538, slot - 12, 24, PEN));
  put(p2, text, d.issuedOn, 375, 590.5, 180, 11);

  doc.setTitle(`Limited Lifetime Workmanship Warranty - ${d.homeowner}`);
  doc.setSubject(d.address);
  return Buffer.from(await doc.save());
}
