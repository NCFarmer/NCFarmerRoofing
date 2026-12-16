import { ZipArchive } from 'archiver';

/*
 * A small Excel (.xlsx) writer: sheets of text, numbers, money and dates, bold headers, frozen
 * header rows, filters, column widths, and bar/line charts. Enough for the quarterly reports,
 * with no extra dependency (the file is a zip of XML parts, built with archiver).
 */

export type Cell =
  | string
  | number
  | null
  | undefined
  | { v: number; f: 'money' | 'date' | 'pct' | 'int' }
  | { v: string; f: 'bold' | 'title' | 'muted' };

export interface ChartSpec {
  type: 'bar' | 'line';
  title: string;
  /** Sheet holding the data (its name). */
  sheet: string;
  /** Category labels: column letter and first/last row (1-based). */
  cat: { col: string; from: number; to: number };
  series: { name: string; col: string }[];
  /** Where to draw it on this sheet: top-left cell (0-based col/row) and size in cells. */
  at: { col: number; row: number; width: number; height: number };
}

export interface SheetSpec {
  name: string;
  rows: Cell[][];
  widths?: number[];
  /** Data table with a header row: freeze it and add filters. */
  table?: boolean;
  charts?: ChartSpec[];
}

const esc = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function colLetter(i: number) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// Style ids (cellXfs order in styles.xml below).
const STYLE = { normal: 0, header: 1, money: 2, date: 3, title: 4, pct: 5, int: 6, bold: 7, muted: 8 };

/** Excel's serial day number for a YYYY-MM-DD date. */
export function excelDate(ymd: string) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

function cellXml(ref: string, c: Cell, header: boolean) {
  if (c === null || c === undefined || c === '') return '';
  if (typeof c === 'number') return Number.isFinite(c) ? `<c r="${ref}"${header ? ` s="${STYLE.header}"` : ''}><v>${c}</v></c>` : '';
  if (typeof c === 'string') return `<c r="${ref}" t="inlineStr"${header ? ` s="${STYLE.header}"` : ''}><is><t xml:space="preserve">${esc(c)}</t></is></c>`;
  if (typeof c.v === 'number') return Number.isFinite(c.v) ? `<c r="${ref}" s="${STYLE[c.f as 'money']}"><v>${c.v}</v></c>` : '';
  return `<c r="${ref}" t="inlineStr" s="${STYLE[c.f as 'bold']}"><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`;
}

function sheetXml(s: SheetSpec, drawing: boolean) {
  const cols = s.widths?.length ? `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const rows = s.rows
    .map((r, ri) => {
      const cells = r.map((c, ci) => cellXml(`${colLetter(ci)}${ri + 1}`, c, !!s.table && ri === 0)).join('');
      return cells ? `<row r="${ri + 1}">${cells}</row>` : '';
    })
    .join('');
  const width = Math.max(1, ...s.rows.map((r) => r.length));
  const pane = s.table ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  const filter = s.table && s.rows.length > 1 ? `<autoFilter ref="A1:${colLetter(width - 1)}${s.rows.length}"/>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${pane}${cols}<sheetData>${rows}</sheetData>${filter}${drawing ? '<drawing r:id="rId1"/>' : ''}</worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/><numFmt numFmtId="166" formatCode="0%"/></numFmts>
<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="16"/><name val="Calibri"/></font><font><sz val="10"/><color rgb="FF64748B"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="9">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const quoteSheet = (name: string) => `'${name.replace(/'/g, "''")}'`;
const COLORS = ['1E3A8A', 'F97316', '16A34A', 'DC2626', '7C3AED'];

function chartXml(ch: ChartSpec, sheets: SheetSpec[]) {
  const src = sheets.find((s) => s.name === ch.sheet)!;
  const rows = src.rows;
  const colIdx = (l: string) => l.split('').reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
  const n = Math.max(0, ch.cat.to - ch.cat.from + 1);
  const valueOf = (c: Cell) => (typeof c === 'number' ? c : c && typeof c === 'object' && typeof c.v === 'number' ? c.v : 0);
  const textOf = (c: Cell) => (typeof c === 'string' ? c : c && typeof c === 'object' ? String(c.v) : c === null || c === undefined ? '' : String(c));
  const cats = Array.from({ length: n }, (_, i) => textOf(rows[ch.cat.from - 1 + i]?.[colIdx(ch.cat.col)]));
  const catRef = `${quoteSheet(ch.sheet)}!$${ch.cat.col}$${ch.cat.from}:$${ch.cat.col}$${ch.cat.to}`;
  const ser = ch.series
    .map((s, i) => {
      const vals = Array.from({ length: n }, (_, k) => valueOf(rows[ch.cat.from - 1 + k]?.[colIdx(s.col)]));
      const color = COLORS[i % COLORS.length];
      const look =
        ch.type === 'bar'
          ? `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/>`
          : `<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr></c:marker>`;
      return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${esc(s.name)}</c:v></c:tx>${look}
<c:cat><c:strRef><c:f>${esc(catRef)}</c:f><c:strCache><c:ptCount val="${n}"/>${cats.map((c, k) => `<c:pt idx="${k}"><c:v>${esc(c)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>
<c:val><c:numRef><c:f>${esc(`${quoteSheet(ch.sheet)}!$${s.col}$${ch.cat.from}:$${s.col}$${ch.cat.to}`)}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${n}"/>${vals.map((v, k) => `<c:pt idx="${k}"><c:v>${v}</c:v></c:pt>`).join('')}</c:numCache></c:numRef></c:val>${ch.type === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
    })
    .join('');
  const plot =
    ch.type === 'bar'
      ? `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${ser}<c:gapWidth val="80"/><c:axId val="111"/><c:axId val="222"/></c:barChart>`
      : `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${ser}<c:marker val="1"/><c:axId val="111"/><c:axId val="222"/></c:lineChart>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<c:roundedCorners val="0"/>
<c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1300" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="1300" b="1"/><a:t>${esc(ch.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}
<c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="0"/><c:tickLblPos val="nextTo"/><c:crossAx val="222"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx>
<c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="E2E8F0"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="General" sourceLinked="1"/><c:tickLblPos val="nextTo"/><c:crossAx val="111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>
</c:plotArea>${ch.series.length > 1 ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : ''}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
}

function drawingXml(charts: { spec: ChartSpec; rid: string }[]) {
  const anchors = charts
    .map(
      ({ spec, rid }, i) => `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${spec.at.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${spec.at.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${spec.at.col + spec.at.width}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${spec.at.row + spec.at.height}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors}</xdr:wsDr>`;
}

const rels = (items: { id: string; type: string; target: string }[]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map((r) => `<Relationship Id="${r.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${r.type}" Target="${r.target}"/>`).join('')}</Relationships>`;

/** Filter ranges for the data sheets (left out when there are none: Excel dislikes an empty list). */
function definedNames(sheets: SheetSpec[]) {
  const names = sheets
    .map((s, i) => (s.table && s.rows.length > 1 ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(quoteSheet(sheetName(s.name)))}!$A$1:$${colLetter(Math.max(1, ...s.rows.map((r) => r.length)) - 1)}$${s.rows.length}</definedName>` : ''))
    .join('');
  return names ? `<definedNames>${names}</definedNames>` : '';
}

/** Sheet names: at most 31 characters, none of : \ / ? * [ ] */
export const sheetName = (s: string) => s.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31);

export async function buildXlsx(sheets: SheetSpec[], meta: { title: string; author: string }): Promise<Buffer> {
  const files: { name: string; data: string }[] = [];
  let chartNo = 0;
  const overrides: string[] = [];
  sheets.forEach((s, i) => {
    const n = i + 1;
    const charts = s.charts ?? [];
    files.push({ name: `xl/worksheets/sheet${n}.xml`, data: sheetXml(s, charts.length > 0) });
    overrides.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    if (!charts.length) return;
    files.push({ name: `xl/worksheets/_rels/sheet${n}.xml.rels`, data: rels([{ id: 'rId1', type: 'drawing', target: `../drawings/drawing${n}.xml` }]) });
    const items = charts.map((spec, k) => ({ spec, rid: `rId${k + 1}`, no: ++chartNo }));
    files.push({ name: `xl/drawings/drawing${n}.xml`, data: drawingXml(items) });
    files.push({ name: `xl/drawings/_rels/drawing${n}.xml.rels`, data: rels(items.map((c) => ({ id: c.rid, type: 'chart', target: `../charts/chart${c.no}.xml` }))) });
    overrides.push(`<Override PartName="/xl/drawings/drawing${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
    for (const c of items) {
      files.push({ name: `xl/charts/chart${c.no}.xml`, data: chartXml(c.spec, sheets) });
      overrides.push(`<Override PartName="/xl/charts/chart${c.no}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
    }
  });

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  files.push(
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${overrides.join('')}</Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
    },
    {
      name: 'docProps/core.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(meta.title)}</dc:title><dc:creator>${esc(meta.author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`,
    },
    {
      name: 'docProps/app.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>${esc(meta.author)} CRM</Application></Properties>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${esc(sheetName(s.name))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${definedNames(sheets)}</workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: rels([...sheets.map((_, i) => ({ id: `rId${i + 1}`, type: 'worksheet', target: `worksheets/sheet${i + 1}.xml` })), { id: `rId${sheets.length + 1}`, type: 'styles', target: 'styles.xml' }]),
    },
    { name: 'xl/styles.xml', data: STYLES },
  );

  const zip = new ZipArchive({ zlib: { level: 9 } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    zip.on('data', (c: Buffer) => chunks.push(c));
    zip.on('end', () => resolve(Buffer.concat(chunks)));
    zip.on('error', reject);
  });
  // [Content_Types].xml first, as Excel expects.
  files.sort((a, b) => (a.name === '[Content_Types].xml' ? -1 : b.name === '[Content_Types].xml' ? 1 : 0));
  for (const f of files) zip.append(Buffer.from(f.data, 'utf8'), { name: f.name });
  void zip.finalize();
  return done;
}
