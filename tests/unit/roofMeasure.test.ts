import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeApp, OWNER, REP } from './helpers';
import { compass, pitch12, toMeasurement } from '../../app/src/roofMeasure';

describe('roof measure (Solar API → roof numbers)', () => {
  it('pitch in degrees becomes rise over 12', () => {
    expect(pitch12(26.57)).toBe(6); // 6/12
    expect(pitch12(18.43)).toBe(4);
    expect(pitch12(45)).toBe(12);
    expect(pitch12(0)).toBe(0);
  });

  it('azimuth becomes a compass direction', () => {
    expect(compass(0)).toBe('N');
    expect(compass(92)).toBe('E');
    expect(compass(181)).toBe('S');
    expect(compass(350)).toBe('N');
  });

  it('turns a building answer into square feet, main pitch and facets (largest first)', () => {
    const m = toMeasurement(
      {
        center: { latitude: 35.78, longitude: -78.64 },
        boundingBox: { sw: { latitude: 35.7799, longitude: -78.6401 }, ne: { latitude: 35.7801, longitude: -78.6399 } },
        imageryDate: { year: 2024, month: 3, day: 9 },
        imageryQuality: 'HIGH',
        solarPotential: {
          wholeRoofStats: { areaMeters2: 250, groundAreaMeters2: 220 },
          roofSegmentStats: [
            { pitchDegrees: 18.43, azimuthDegrees: 90, stats: { areaMeters2: 60 }, center: { latitude: 35.78, longitude: -78.6399 } },
            { pitchDegrees: 26.57, azimuthDegrees: 180, stats: { areaMeters2: 120 } },
            { pitchDegrees: 26.57, azimuthDegrees: 0, stats: { areaMeters2: 70 } },
          ],
        },
      },
      { lat: 35.78, lng: -78.64 },
    );
    expect(Math.round(m.areaSqft)).toBe(2691); // 250 m² × 10.7639
    expect(Math.round(m.groundSqft!)).toBe(2368);
    expect(m.mainPitch12).toBe(6);
    expect(m.facets.map((f) => [f.n, f.direction, f.pitch12])).toEqual([
      [1, 'S', 6],
      [2, 'N', 6],
      [3, 'E', 4],
    ]);
    expect(m.offsetFt).toBeLessThan(1);
    expect(m.imageryQuality).toBe('HIGH');
    expect(m.imageryDate).toBe('March 2024');
  });

  it('a building with no roof area is an error, not a zero', () => {
    expect(() => toMeasurement({ center: { latitude: 0, longitude: 0 }, solarPotential: { roofSegmentStats: [] } }, { lat: 0, lng: 0 })).toThrow(/no roof measurements/);
  });
});


describe('roof measure API (/api/roof-measure)', () => {
  let on: Awaited<ReturnType<typeof makeApp>>;
  let off: Awaited<ReturnType<typeof makeApp>>;
  let noKey: Awaited<ReturnType<typeof makeApp>>;
  let crew: number;
  beforeAll(async () => {
    on = await makeApp({ googleMapsApiKey: 'maps', roofMeasure: true, solarApiKey: 'solar-test-key' });
    off = await makeApp({ googleMapsApiKey: 'maps' });
    noKey = await makeApp({ roofMeasure: true });
    crew = (await on.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    on.close();
    off.close();
    noKey.close();
  });

  it('asks Google with the server-only key and passes the answer back; the key never reaches the browser', async () => {
    const answer = { center: { latitude: 35.78, longitude: -78.64 }, solarPotential: { wholeRoofStats: { areaMeters2: 200 } } };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await on.as(REP).get('/api/roof-measure?lat=35.78&lng=-78.64');
    expect(r.status).toBe(200);
    expect(r.json).toEqual(answer);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('key=solar-test-key');
    const boot = (await on.as(REP).get('/api/bootstrap')).json;
    expect(boot.roofMeasure).toBe(true);
    expect(JSON.stringify(boot)).not.toContain('solar-test-key');
  });

  it('Google refusing the key or having no data gives a plain message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }), { status: 403 })));
    expect((await on.as(OWNER).get('/api/roof-measure?lat=35.78&lng=-78.64')).json.message).toMatch(/refused the Solar API key/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 })));
    const r = await on.as(OWNER).get('/api/roof-measure?lat=35.78&lng=-78.64');
    expect(r.status).toBe(404);
    expect(r.json.message).toMatch(/no roof data/);
  });

  it('is off unless ROOF_MEASURE=1, closed to crew, and needs the Solar key and a real pin', async () => {
    expect((await off.as(OWNER).get('/api/roof-measure?lat=35.78&lng=-78.64')).status).toBe(403);
    expect((await off.as(OWNER).get('/api/bootstrap')).json.roofMeasure).toBe(false);
    expect((await on.as(crew).get('/api/roof-measure?lat=35.78&lng=-78.64')).status).toBe(403);
    expect((await on.as(crew).get('/api/bootstrap')).json.roofMeasure).toBe(false);
    expect((await noKey.as(OWNER).get('/api/roof-measure?lat=35.78&lng=-78.64')).json.message).toMatch(/SOLAR_API_KEY/);
    expect((await on.as(OWNER).get('/api/roof-measure?lat=abc&lng=1')).status).toBe(400);
  });

  it('without SOLAR_API_KEY it uses the Maps key, sent with the CRM site address', async () => {
    const mapsOnly = await makeApp({ googleMapsApiKey: 'maps-key', roofMeasure: true });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ center: { latitude: 1, longitude: 1 } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await mapsOnly.as(OWNER).get('/api/roof-measure?lat=35.78&lng=-78.64')).status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(url).toContain('key=maps-key');
    expect(init.headers.Referer).toMatch(/^https?:\/\/[^/]+\/$/);
    mapsOnly.close();
  });
});
