/*
 * Estimate templates: what a new estimate starts with. Every line item (title, description, price)
 * can be changed on the estimate itself; these are only the defaults.
 *
 * Descriptions use a few simple marks, shown as the reps type them:
 *   **bold words**        bold
 *   - a line              a bullet
 *   *** FULL ROOF ***     an underlined callout line
 *   (blank line)          a new paragraph
 */

export interface EstimateItem {
  title: string;
  description: string;
  amountCents: number | null;
}

export interface EstimateTemplate {
  key: 'landmark' | 'landmark_pro' | 'jd_metal';
  name: string;
  coverTitle: string;
  cover: string; // file in server/assets/estimates
  colorPages: string[]; // images, one page each (two stacked when they're wide)
  colorTitle: string;
  colors: string[];
  roofSystem: string; // for the warranty certificate
  items: EstimateItem[];
}

const WORKMANSHIP = `- **NC Farmer Roofing Lifetime Limited Workmanship Warranty**: For as long as you own your home, we cover installation errors, and any leaks or damage caused by our work. Leaks or damage caused by acts of nature (storms, hail, high wind, falling trees and the like) aren't covered by this warranty. It can be transferred one time if you sell. Warranty inspections are free for the first 12 months. After that, a service call is $85, and it's waived if the problem turns out to be our workmanship. The workmanship warranty takes effect once the job is paid in full.`;

const SHINGLE_SCOPE = (shingle: string) => `*** FULL ROOF REPLACEMENT ***

**Scope of Work Includes**:
- **Tear-Off & Disposal**: Remove all existing roofing down to the deck and haul away all job-related debris.
- **Deck Inspection**: Inspect all roof decking for damage or rot. Replace any compromised decking as needed. **2 sheets of plywood are included at no charge**; any additional sheets are $60 per sheet.
- **Ice & Water Shield**: Install ice and water shield in all valleys and around chimneys, skylights, and other roof penetrations, plus along the eaves where required by code.
- **Synthetic Underlayment**: Install synthetic underlayment over the rest of the roof deck for a second layer of protection under the shingles.
- **Drip Edge (as needed)**: Install new drip edge along the eaves and rakes where needed to protect the roof edges and fascia.
- **Starter, Shingles & Ridge**: Install CertainTeed starter shingles, ${shingle}, and matching CertainTeed hip and ridge cap shingles.
- **Perma-Boot Pipe Boots**: Install Perma-Boot pipe boots on all plumbing vents. They fit over the vent pipe for a long-lasting, leak-proof seal and won't dry out and crack like standard rubber boots.
- **Upgraded Ventilation**: Upgrade the attic ventilation to a balanced intake and exhaust system (ridge vent or roof vents, as the roof allows). Good ventilation keeps the attic cooler in summer, cuts moisture in winter, and helps the shingles last longer.
- **Flashing**: Replace step, wall, and chimney flashing as needed for a weather-tight seal.
- **Cleanup & Final Inspection**: Perform a magnetic nail sweep, remove all job-related debris, and complete a thorough final inspection to ensure workmanship quality and compliance with specifications.`;

const CERTAINTEED_WARRANTY = (line: string, algaeYears: number) => `**Warranty**
- **CertainTeed Lifetime Limited Warranty**: ${line} shingles are covered by CertainTeed's lifetime limited warranty against manufacturing defects for as long as you own your home.
- **SureStart Protection (first 10 years)**: If a manufacturing defect shows up in the first 10 years, CertainTeed covers the full cost to repair or replace the defective shingles, labor included.
- **Wind**: Warranted against blow-off in winds up to 110 mph, and up to 130 mph when installed with CertainTeed starter and hip and ridge shingles, which we use on every roof.
- **Algae Resistance**: StreakFighter protection against the black streaks caused by algae for ${algaeYears} years.
- **Registration**: After your roof is installed, we'll send you the link and steps to register your CertainTeed warranty. Please register within 60 days of installation.
${WORKMANSHIP}`;

export const ESTIMATE_TEMPLATES: EstimateTemplate[] = [
  {
    key: 'landmark',
    name: 'CertainTeed Landmark (Lifetime Architectural Shingle)',
    coverTitle: 'Architectural Shingle Roof',
    cover: 'cover-shingle.jpg',
    colorPages: ['colors-landmark-1.jpg', 'colors-landmark-2.jpg'],
    colorTitle: 'CertainTeed Landmark® Color Selection',
    colors: [
      'Atlantic Blue', 'Burnt Sienna', 'Charcoal Black', 'Cobblestone Gray', 'Colonial Slate', 'Cottage Red', 'Driftwood', 'Georgetown Gray', 'Heather Blend',
      'Hunter Green', 'Mist White', 'Moire Black', 'Mojave Tan', 'Pewter', 'Resawn Shake', 'Silver Birch', 'Weathered Wood', 'Sunrise Cedar',
    ],
    roofSystem: 'CertainTeed Lifetime Architectural Shingle Roof System',
    items: [
      {
        title: 'CertainTeed Landmark® Lifetime Architectural Shingle Roof',
        description: `Scope of work includes the complete removal and replacement of the existing roofing system with a CertainTeed Landmark® Lifetime Architectural Shingle Roof System, designed for durability, wind resistance, and long-term curb appeal. Installation will be completed in accordance with CertainTeed specifications and local building codes by our CertainTeed ShingleMaster certified team.

${SHINGLE_SCOPE('Landmark® architectural shingles')}

${CERTAINTEED_WARRANTY('Landmark®', 10)}`,
        amountCents: null,
      },
    ],
  },
  {
    key: 'landmark_pro',
    name: 'CertainTeed Landmark Pro (Max Def)',
    coverTitle: 'Landmark Pro Shingle Roof',
    cover: 'cover-shingle.jpg',
    colorPages: ['colors-landmark-pro.jpg'],
    colorTitle: 'CertainTeed Landmark® Pro Color Selection',
    colors: [
      'Max Def Cobblestone Gray', 'Max Def Colonial Slate', 'Max Def Georgetown Gray', 'Max Def Weathered Wood', 'Max Def Driftwood', 'Max Def Pewter', 'Max Def Prairie Wood',
      'Max Def Moire Black', 'Max Def Espresso', 'Max Def Heather Blend', 'Max Def Shenandoah', 'Max Def Burnt Sienna', 'Max Def Resawn Shake', 'Max Def Coastal Blue', 'Max Def Red Oak',
    ],
    roofSystem: 'CertainTeed Lifetime Architectural Shingle Roof System',
    items: [
      {
        title: 'CertainTeed Landmark® Pro Lifetime Architectural Shingle Roof',
        description: `Scope of work includes the complete removal and replacement of the existing roofing system with a CertainTeed Landmark® Pro Lifetime Architectural Shingle Roof System. Landmark Pro is CertainTeed's heavier, premium architectural shingle, with Max Def color blends for deeper color and more dimension. Installation will be completed in accordance with CertainTeed specifications and local building codes by our CertainTeed ShingleMaster certified team.

${SHINGLE_SCOPE('Landmark® Pro architectural shingles')}

${CERTAINTEED_WARRANTY('Landmark® Pro', 15)}`,
        amountCents: null,
      },
    ],
  },
  {
    key: 'jd_metal',
    name: 'JD Metal Standing Seam',
    coverTitle: 'Metal Roof',
    cover: 'cover-metal.jpg',
    colorPages: ['colors-jdmetal.jpg'],
    colorTitle: '',
    colors: [
      'Dark Green', 'Hunter Green', 'Ivy Green', 'Hawaiian Blue', 'Gallery Blue', 'Copper Metallic', 'Antique Bronze', 'Light Brown', 'Brown', 'Charcoal', 'Slate Gray', 'Black',
      'Brite White', 'Bone White', 'Brite Red', 'Brick Red', 'Burgundy', 'Galvanized/Galvalume', 'Ivory', 'Clay', 'Tan', 'Light Gray', 'Light Stone',
    ],
    roofSystem: 'JD Metal Standing Seam Metal Roof System',
    items: [
      {
        title: 'Standing Seam Metal Roof',
        description: `Scope of work includes the complete removal and replacement of the existing roofing system with a Classic Standing Seam Metal Roof, designed for exceptional durability, weather resistance, and long-term performance. Installation will be completed in accordance with manufacturer specifications and local building codes.

*** FULL ROOF REPLACEMENT ***

**Scope of Work Includes**:
- **Deck Inspection**: Inspect all roof decking for damage or rot. Replace any compromised decking as needed. **2 sheets of plywood are included at no charge**; any additional sheets are $60 per sheet.
- **Ice & Water Shield**: Install high-temperature ice and water shield underlayment rated for metal roofing, for a watertight layer under the panels.
- **Flashing & Trim Installation**: Replace all perimeter edge metal, valleys, wall flashing, chimney flashing, and pipe boots with matching prefinished metal for a clean, weather-tight seal. Drip edge is installed as needed.
- **Metal Panel Installation**: Install premium Classic Standing Seam Metal Panels with concealed fasteners and interlocking seams to provide a sleek, modern appearance and maximum wind uplift resistance.
- **Upgraded Ventilation**: Ensure proper attic ventilation with ridge vent systems or equivalent ventilation methods per manufacturer recommendations.
- **Cleanup & Final Inspection**: Perform magnetic nail sweep, remove all job-related debris, and complete a thorough final inspection to ensure workmanship quality and compliance with specifications.

**Warranty**
- **JD Metals Limited Lifetime Paint Warranty**: Panels are finished with the WeatherXL paint system by Sherwin-Williams Coil Coatings, warranted for life against chalking and fading beyond the limits in JD Metals' warranty, for superior weatherability and color retention.
- **Manufacturer Warranty on Metal Panels and Finish**: Covered by the manufacturer's lifetime warranty, subject to the manufacturer's terms.
${WORKMANSHIP}`,
        amountCents: null,
      },
    ],
  },
];

export const templateOf = (key: string) => ESTIMATE_TEMPLATES.find((t) => t.key === key);

export const ESTIMATE_STATUSES = ['draft', 'sent', 'signed', 'void'] as const;
export type EstimateStatus = (typeof ESTIMATE_STATUSES)[number];
export const ESTIMATE_STATUS_LABELS: Record<EstimateStatus, string> = { draft: 'Draft', sent: 'Sent, waiting for signature', signed: 'Signed', void: 'Voided' };

/** Splits a description into blocks for the PDF and the signing page. */
export type Run = { text: string; bold: boolean };
export type Block = { kind: 'p' | 'bullet' | 'callout'; runs: Run[] };

export function parseDescription(text: string): Block[] {
  const runs = (s: string): Run[] =>
    s
      .split(/(\*\*[^*]+\*\*)/)
      .filter(Boolean)
      .map((part) => (/^\*\*[^*]+\*\*$/.test(part) ? { text: part.slice(2, -2), bold: true } : { text: part, bold: false }));
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', runs: runs(para.join(' ')) });
    para = [];
  };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) flush();
    else if (/^\*\*\*.*\*\*\*$/.test(line)) {
      flush();
      blocks.push({ kind: 'callout', runs: [{ text: line, bold: true }] });
    } else if (/^[-•]\s+/.test(line)) {
      flush();
      blocks.push({ kind: 'bullet', runs: runs(line.replace(/^[-•]\s+/, '')) });
    } else if (/^\*\*[^*]+\*\*:?$/.test(line)) {
      flush();
      blocks.push({ kind: 'p', runs: runs(line) });
    } else para.push(line);
  }
  flush();
  return blocks;
}
