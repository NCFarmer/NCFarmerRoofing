export function daysSince(iso: string, now = Date.now()) {
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 86_400_000));
}

export function daysLabel(iso: string) {
  const d = daysSince(iso);
  if (d === 0) return 'Today in stage';
  return `${d} day${d === 1 ? '' : 's'} in stage`;
}

export function fmtDateTime(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function fmtDate(iso: string | null | undefined) {
  if (!iso) return '';
  // Plain dates ("2026-05-01") are shown as written, not shifted by time zone.
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Local calendar date (YYYY-MM-DD) of an ISO timestamp. */
export function localDay(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function fmtLocation(lat: number | null, lng: number | null) {
  if (lat === null || lng === null) return 'No location';
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

export function directionsUrl(address: string) {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
}

/** (919) 555-0101 for a plain 10-digit US number; anything else is shown as typed. */
export function fmtPhone(phone: string | null | undefined) {
  const raw = (phone ?? '').trim();
  const d = raw.replace(/\D/g, '');
  const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  if (ten.length !== 10 || /[a-z/,;]/i.test(raw)) return raw;
  return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
}

export function telHref(phone: string) {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

export function smsHref(phone: string) {
  return `sms:${phone.replace(/[^\d+]/g, '')}`;
}

export function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function fullAddress(p: { street: string; city: string; state: string; zip: string }) {
  return [p.street, p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

/** $14,500 (cents shown only when there are some). */
export function fmtMoney(cents: number | null | undefined) {
  if (cents === null || cents === undefined) return '';
  const whole = cents % 100 === 0;
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
}

/** Compact for tight spots: $1.2M, $48K, $950. */
export function fmtMoneyShort(cents: number) {
  const d = cents / 100;
  if (d >= 1_000_000) return `$${(d / 1_000_000).toFixed(d >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (d >= 10_000) return `$${Math.round(d / 1000)}K`;
  return fmtMoney(Math.round(d) * 100);
}
