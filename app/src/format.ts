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
  return `${p.street}, ${p.city}, ${p.state} ${p.zip}`;
}
