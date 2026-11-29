import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exifLocalToIso, readPhotoMeta, validCoord } from '../../server/lib/exif';
import { FIXTURES } from './helpers';

describe('EXIF reading', () => {
  it('converts EXIF local time using the photo offset first', () => {
    expect(exifLocalToIso('2026:05:14 10:23:45', '-04:00', 0)).toBe('2026-05-14T14:23:45.000Z');
    expect(exifLocalToIso('2026:05:14 10:23:45', '+02:00', 300)).toBe('2026-05-14T08:23:45.000Z');
  });

  it('falls back to the device time zone, then UTC', () => {
    // getTimezoneOffset() for US Eastern daylight time is 240.
    expect(exifLocalToIso('2026:06:02 16:05:00', null, 240)).toBe('2026-06-02T20:05:00.000Z');
    expect(exifLocalToIso('2026:06:02 16:05:00', null, null)).toBe('2026-06-02T16:05:00.000Z');
    expect(exifLocalToIso('0000:00:00 00:00:00', null, 0)).toBeNull();
  });

  it('uses the device time zone as it was on the photo date (daylight saving)', () => {
    // Uploaded in November (EST, offset 300) but taken in June (EDT, UTC-4).
    expect(exifLocalToIso('2026:06:02 16:05:00', null, 300, 'America/New_York')).toBe('2026-06-02T20:05:00.000Z');
    expect(exifLocalToIso('2026:12:02 16:05:00', null, 240, 'America/New_York')).toBe('2026-12-02T21:05:00.000Z');
    expect(exifLocalToIso('2026:06:02 16:05:00', null, 300, 'Not/AZone')).toBe('2026-06-02T21:05:00.000Z');
  });

  it('rejects empty GPS fixes', () => {
    expect(validCoord(0, 0)).toBeNull();
    expect(validCoord(91, 0)).toBeNull();
    expect(validCoord('35.1', '-78.2')).toEqual({ lat: 35.1, lng: -78.2 });
  });

  it('reads date and GPS from a camera-roll photo', async () => {
    const meta = await readPhotoMeta(fs.readFileSync(path.join(FIXTURES, 'roof-gps.jpg')), 300);
    expect(meta.takenAt).toBe('2026-05-14T14:23:45.000Z');
    expect(meta.lat).toBeCloseTo(35.77959, 4);
    expect(meta.lng).toBeCloseTo(-78.638179, 4);
  });

  it('returns no location when the photo has no GPS', async () => {
    const meta = await readPhotoMeta(fs.readFileSync(path.join(FIXTURES, 'roof-nogps.jpg')), 240);
    expect(meta).toEqual({ takenAt: '2026-06-02T20:05:00.000Z', lat: null, lng: null });
    const plain = await readPhotoMeta(fs.readFileSync(path.join(FIXTURES, 'roof-plain.jpg')), 240);
    expect(plain).toEqual({ takenAt: null, lat: null, lng: null });
  });
});
