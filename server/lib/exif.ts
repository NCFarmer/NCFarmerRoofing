import exifr from 'exifr';

export interface PhotoMeta {
  takenAt: string | null;
  lat: number | null;
  lng: number | null;
}

/**
 * Converts an EXIF local time ("2024:05:01 14:30:00") to an ISO UTC string.
 * EXIF stores the camera's wall-clock time. If the photo carries its own
 * offset (OffsetTimeOriginal, "+05:00") that is used; otherwise the uploading
 * device's offset (JS getTimezoneOffset minutes, west-positive) is used.
 */
export function exifLocalToIso(local: string, exifOffset?: string | null, deviceTzOffsetMinutes?: number | null): string | null {
  const m = local.trim().match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as unknown as number[];
  if (y < 1990 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  let offsetMinutesEast: number;
  const om = exifOffset?.trim().match(/^([+-])(\d{2}):?(\d{2})$/);
  if (om) {
    offsetMinutesEast = (om[1] === '-' ? -1 : 1) * (Number(om[2]) * 60 + Number(om[3]));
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

export async function readPhotoMeta(buf: Buffer, deviceTzOffsetMinutes?: number | null): Promise<PhotoMeta> {
  const out: PhotoMeta = { takenAt: null, lat: null, lng: null };
  try {
    const raw = await exifr.parse(buf, {
      pick: ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'OffsetTime'],
      reviveValues: false,
    });
    const local = raw?.DateTimeOriginal ?? raw?.CreateDate;
    if (typeof local === 'string') {
      out.takenAt = exifLocalToIso(local, raw?.OffsetTimeOriginal ?? raw?.OffsetTime ?? null, deviceTzOffsetMinutes);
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
