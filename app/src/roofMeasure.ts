import { api } from './api';

/*
 * Roof measurements from Google's Solar API (buildingInsights:findClosest), asked by the server
 * (/api/roof-measure). Nothing is saved: this is a test tool to see how close aerial
 * measurements come to real ones.
 */

const SQFT_PER_M2 = 10.7639;

interface LatLng {
  latitude: number;
  longitude: number;
}
interface SolarSegment {
  pitchDegrees?: number;
  azimuthDegrees?: number;
  stats: { areaMeters2: number; groundAreaMeters2?: number };
  center?: LatLng;
  boundingBox?: { sw: LatLng; ne: LatLng };
  planeHeightAtCenterMeters?: number;
}
interface BuildingInsights {
  center: LatLng;
  boundingBox?: { sw: LatLng; ne: LatLng };
  imageryDate?: { year: number; month: number; day: number };
  imageryQuality?: 'HIGH' | 'MEDIUM' | 'LOW' | string;
  solarPotential?: {
    wholeRoofStats?: { areaMeters2: number; groundAreaMeters2?: number };
    roofSegmentStats?: SolarSegment[];
  };
}

export interface RoofFacet {
  n: number;
  areaSqft: number;
  pitchDegrees: number;
  /** Rise over 12, rounded to the nearest whole number (e.g. 6 for a 6/12 roof). */
  pitch12: number;
  direction: string;
  center: { lat: number; lng: number } | null;
}

export interface RoofMeasurement {
  /** Sloped roof surface (what shingles cover), in square feet. */
  areaSqft: number;
  /** Footprint seen from above, in square feet. */
  groundSqft: number | null;
  /** Pitch of the largest facet, rise over 12. */
  mainPitch12: number;
  facets: RoofFacet[];
  imageryDate: string | null;
  imageryQuality: string | null;
  /** How far Google's building is from the pin, in feet (a big number means it may have picked the wrong house). */
  offsetFt: number;
  buildingBox: { south: number; west: number; north: number; east: number } | null;
}

export const pitch12 = (deg: number) => Math.round(Math.tan((deg * Math.PI) / 180) * 12);

const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const compass = (deg: number) => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

function distanceFt(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h)) * 3.28084;
}

export class MeasureError extends Error {}

export function toMeasurement(b: BuildingInsights, pin: { lat: number; lng: number }): RoofMeasurement {
  const segs = b.solarPotential?.roofSegmentStats ?? [];
  const whole = b.solarPotential?.wholeRoofStats;
  const facets: RoofFacet[] = segs
    .map((s) => ({
      areaSqft: s.stats.areaMeters2 * SQFT_PER_M2,
      pitchDegrees: s.pitchDegrees ?? 0,
      pitch12: pitch12(s.pitchDegrees ?? 0),
      direction: compass(s.azimuthDegrees ?? 0),
      center: s.center ? { lat: s.center.latitude, lng: s.center.longitude } : null,
    }))
    .sort((x, y) => y.areaSqft - x.areaSqft)
    .map((f, i) => ({ ...f, n: i + 1 }));
  const areaSqft = whole ? whole.areaMeters2 * SQFT_PER_M2 : facets.reduce((t, f) => t + f.areaSqft, 0);
  if (!areaSqft) throw new MeasureError('Google found the building but has no roof measurements for it.');
  const d = b.imageryDate;
  return {
    areaSqft,
    groundSqft: whole?.groundAreaMeters2 ? whole.groundAreaMeters2 * SQFT_PER_M2 : null,
    mainPitch12: facets[0]?.pitch12 ?? 0,
    facets,
    imageryDate: d ? new Date(d.year, d.month - 1, d.day || 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : null,
    imageryQuality: b.imageryQuality ?? null,
    offsetFt: distanceFt(pin, { lat: b.center.latitude, lng: b.center.longitude }),
    buildingBox: b.boundingBox
      ? { south: b.boundingBox.sw.latitude, west: b.boundingBox.sw.longitude, north: b.boundingBox.ne.latitude, east: b.boundingBox.ne.longitude }
      : null,
  };
}

export async function measureRoof(pin: { lat: number; lng: number }): Promise<RoofMeasurement> {
  // The server asks Google (the Solar key stays there) and passes the answer back.
  const body = await api.get<BuildingInsights>(`/api/roof-measure?lat=${pin.lat.toFixed(7)}&lng=${pin.lng.toFixed(7)}`);
  return toMeasurement(body, pin);
}
