import exifr from 'exifr';

export interface PhotoMeta {
  takenAt: string | null;
  lat: number | null;
  lng: number | null;
}

/** Minutes east of UTC for an IANA zone at a given instant (handles daylight saving). */
export function zoneOffsetMinutes(timeZone: string, at: number): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(at));
    const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
    return Math.round((asUtc - Math.floor(at / 1000) * 1000) / 60_000);
  } catch {
    return null;
  }
}

/**
 * Converts an EXIF local time ("2024:05:01 14:30:00") to an ISO UTC string.
 * EXIF stores the camera's wall-clock time. In order of preference: the photo's
 * own offset (OffsetTimeOriginal, "+05:00"); the device's IANA time zone as it was
 * on that date; the device's current offset (getTimezoneOffset, west-positive).
 */
export function exifLocalToIso(
  local: string,
  exifOffset?: string | null,
  deviceTzOffsetMinutes?: number | null,
  deviceTimeZone?: string | null,
): string | null {
  const m = local.trim().match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as unknown as number[];
  if (y < 1990 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  let offsetMinutesEast: number;
  const om = exifOffset?.trim().match(/^([+-])(\d{2}):?(\d{2})$/);
  if (om) {
    offsetMinutesEast = (om[1] === '-' ? -1 : 1) * (Number(om[2]) * 60 + Number(om[3]));
  } else if (deviceTimeZone && zoneOffsetMinutes(deviceTimeZone, asUtc) !== null) {
    // The device's zone as it was on the photo's date (a June photo uploaded in November is still EDT).
    const guess = zoneOffsetMinutes(deviceTimeZone, asUtc)!;
    offsetMinutesEast = zoneOffsetMinutes(deviceTimeZone, asUtc - guess * 60_000) ?? guess;
  } else if (typeof deviceTzOffsetMinutes === 'number' && Number.isFinite(deviceTzOffsetMinutes)) {
    offsetMinutesEast = -deviceTzOffsetMinutes;
  } else {
    offsetMinutesEast = 0;
  }
  return new Date(asUtc - offsetMinutesEast * 60_000).toISOString();
}

export function validCoord(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const a = typeof lat === 'string' ? Number(lat) : lat;
  const b = typeof lng === 'string' ? Number(lng) : lng;
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  if (a === 0 && b === 0) return null; // "null island" means the camera had no fix
  return { lat: a, lng: b };
}

export async function readPhotoMeta(buf: Buffer, deviceTzOffsetMinutes?: number | null, deviceTimeZone?: string | null): Promise<PhotoMeta> {
  const out: PhotoMeta = { takenAt: null, lat: null, lng: null };
  try {
    const raw = await exifr.parse(buf, {
      pick: ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'OffsetTime'],
      reviveValues: false,
    });
    const local = raw?.DateTimeOriginal ?? raw?.CreateDate;
    if (typeof local === 'string') {
      out.takenAt = exifLocalToIso(local, raw?.OffsetTimeOriginal ?? raw?.OffsetTime ?? null, deviceTzOffsetMinutes, deviceTimeZone);
    }
  } catch {
    // No EXIF or unreadable EXIF: fall through with nulls.
  }
  try {
    const gps = await exifr.gps(buf);
    const c = validCoord(gps?.latitude, gps?.longitude);
    if (c) {
      out.lat = c.lat;
      out.lng = c.lng;
    }
  } catch {
    // No GPS block.
  }
  return out;
}
