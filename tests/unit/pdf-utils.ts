import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';

/** Text of every page, for checking generated reports. */
export async function pdfText(buf: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise;
  let out = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    out += content.items.map((it) => ('str' in it ? it.str : '')).join(' ') + '\n';
  }
  return out;
}

export async function pdfImageCount(buf: Buffer) {
  const doc = await PDFDocument.load(buf);
  // Counts drawn images; a PNG's alpha channel is a separate soft-mask image and is not counted.
  let images = 0;
  let masks = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) {
      images++;
      if (obj.dict.get(PDFName.of('SMask'))) masks++;
    }
  }
  return images - masks;
}
