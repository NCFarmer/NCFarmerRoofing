// Normalization used for search and duplicate matching. Pure functions; unit tested.

export function phoneKey(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  // Drop a leading US country code so "+1 919..." matches "919...".
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

const WORDS: Record<string, string> = {
  street: 'st',
  str: 'st',
  avenue: 'ave',
  av: 'ave',
  road: 'rd',
  drive: 'dr',
  lane: 'ln',
  court: 'ct',
  boulevard: 'blvd',
  circle: 'cir',
  place: 'pl',
  parkway: 'pkwy',
  highway: 'hwy',
  terrace: 'ter',
  trail: 'trl',
  square: 'sq',
  north: 'n',
  south: 's',
  east: 'e',
  west: 'w',
  northeast: 'ne',
  northwest: 'nw',
  southeast: 'se',
  southwest: 'sw',
  apartment: 'apt',
  suite: 'ste',
  unit: 'unit',
};

export function streetKey(street: string | null | undefined): string {
  return (street ?? '')
    .toLowerCase()
    .replace(/[.,#]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => WORDS[w] ?? w)
    .join(' ');
}

export function zipKey(zip: string | null | undefined): string {
  return (zip ?? '').replace(/\D/g, '').slice(0, 5);
}

export interface AddressLike {
  street: string;
  city: string;
  zip: string;
}

/** Same street, and the same ZIP or the same city. */
export function sameAddress(a: AddressLike, b: AddressLike): boolean {
  const sa = streetKey(a.street);
  if (!sa || sa !== streetKey(b.street)) return false;
  const za = zipKey(a.zip);
  const zb = zipKey(b.zip);
  if (za && zb && za === zb) return true;
  return a.city.trim().toLowerCase() !== '' && a.city.trim().toLowerCase() === b.city.trim().toLowerCase();
}

/** Phones match when both have at least 7 digits and the normalized digits are equal. */
export function samePhone(a: string, b: string): boolean {
  const ka = phoneKey(a);
  return ka.length >= 7 && ka === phoneKey(b);
}

const STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO',
  connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID',
  illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA',
  maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD',
  tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA',
  'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'district of columbia': 'DC',
};

export function normalizeState(state: string): string {
  const s = state.trim();
  if (/^[a-z]{2}$/i.test(s)) return s.toUpperCase();
  return STATES[s.toLowerCase()] ?? s;
}

/** Parses "123 Main St, Raleigh, NC 27601[, USA]" into parts. Returns null if it can't. */
export function parseFullAddress(full: string): { street: string; city: string; state: string; zip: string } | null {
  const cleaned = full
    .trim()
    .replace(/,?\s*(USA|United States( of America)?)\s*$/i, '')
    .trim();
  const m = cleaned.match(/^(.+?),\s*([^,]+?),\s*([A-Za-z][A-Za-z ]*?)\s*,?\s+(\d{5})(?:-\d{4})?$/);
  if (!m) return null;
  return { street: m[1].trim(), city: m[2].trim(), state: normalizeState(m[3]), zip: m[4] };
}
