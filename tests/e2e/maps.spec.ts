import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, OWNER, uid, rand7, authCookie, newSessionToken } from './fixtures';

/*
 * Google Maps can't be reached from tests (and needs a real key), so a stand-in
 * script answers in its place. It behaves like Places API (New), the Geocoding API
 * and Maps JavaScript API for the calls the app makes, and records what it was asked.
 */
const FAKE_GOOGLE = `
(function () {
  const cap = (s) => s.replace(/\\b\\w/g, (c) => c.toUpperCase());
  const LIB = {
    places: {
      AutocompleteSessionToken: class {},
      AutocompleteSuggestion: {
        fetchAutocompleteSuggestions: async ({ input, includedRegionCodes }) => {
          window.__ac = (window.__ac || []).concat(input);
          const m = input.trim().match(/^(\\d+)\\s+(.+)$/);
          if (!m || String(includedRegionCodes) !== 'us') return { suggestions: [] };
          const street = cap(m[2]);
          return {
            suggestions: [
              {
                placePrediction: {
                  text: { text: m[1] + ' ' + street + ', Raleigh, NC, USA' },
                  toPlace() {
                    return {
                      async fetchFields({ fields }) {
                        window.__fields = fields;
                        this.addressComponents = [
                          { types: ['street_number'], longText: m[1], shortText: m[1] },
                          { types: ['route'], longText: street, shortText: street },
                          { types: ['locality', 'political'], longText: 'Raleigh', shortText: 'Raleigh' },
                          { types: ['administrative_area_level_1'], longText: 'North Carolina', shortText: 'NC' },
                          { types: ['postal_code'], longText: '27606', shortText: '27606' },
                        ];
                        this.location = { lat: () => 35.7123, lng: () => -78.6789 };
                      },
                    };
                  },
                },
              },
            ],
          };
        },
      },
    },
    geocoding: {
      Geocoder: class {
        async geocode({ address }) {
          window.__geocoded = (window.__geocoded || []).concat(address);
          if (/nowhere/i.test(address)) throw new Error('ZERO_RESULTS');
          return { results: [{ geometry: { location: { lat: () => 35.1111, lng: () => -78.2222 } } }] };
        }
      },
    },
    maps: {
      Map: class {
        constructor(el, o) {
          this.el = el;
          el.dataset.mapType = o.mapTypeId || 'roadmap';
          el.dataset.zoom = String(o.zoom);
        }
        setCenter(c) { this.el.dataset.center = c.lat.toFixed(4) + ',' + c.lng.toFixed(4); }
        setZoom(z) { this.el.dataset.zoom = String(z); }
        getZoom() { return Number(this.el.dataset.zoom); }
        panTo(c) { this.setCenter(c); }
        fitBounds(b) { this.el.dataset.fitted = String(b.points.length); }
      },
    },
  };
  // Markers are recorded so tests can check their colour and "click" them.
  window.__markers = [];
  class Marker {
    constructor(o) { this.o = o; this.listeners = {}; this.onMap = true; window.__markers.push(this); }
    addListener(ev, fn) { this.listeners[ev] = fn; }
    setOptions(o) { Object.assign(this.o, o); }
    setMap(m) { this.onMap = !!m; }
  }
  window.__markerInfo = () => window.__markers.filter((m) => m.onMap).map((m) => ({ title: m.o.title, color: m.o.icon.fillColor }));
  window.__clickMarker = (text) => window.__markers.find((m) => m.onMap && m.o.title.includes(text)).listeners.click();
  class LatLngBounds { constructor() { this.points = []; } extend(p) { this.points.push(p); } }
  window.google = { maps: { importLibrary: async (n) => LIB[n], Marker, LatLngBounds, SymbolPath: { CIRCLE: 0 } } };
})();
`;

async function fakeGoogle(context: BrowserContext) {
  await context.route('https://maps.googleapis.com/maps/api/js**', (route) => {
    const url = new URL(route.request().url());
    const cb = url.searchParams.get('callback') ?? '';
    const ok = url.searchParams.get('key') === 'test-maps-key';
    route.fulfill({ contentType: 'text/javascript', body: ok ? `${FAKE_GOOGLE}\nwindow[${JSON.stringify(cb)}]();` : 'throw new Error("bad key")' });
  });
}

const calls = (page: Page, name: string) => page.evaluate((n) => (window as unknown as Record<string, unknown[]>)[n] ?? [], name);

test.describe('with a Google Maps key', () => {
  let server: ChildProcess;
  let base: string;
  let dataDir: string;

  test.beforeAll(async ({}, info) => {
    const port = 4400 + info.workerIndex * 7 + Math.floor(Math.random() * 6);
    base = `http://localhost:${port}`;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-maps-'));
    server = spawn(process.execPath, ['dist/server.mjs'], {
      env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), LOG: '0', GOOGLE_MAPS_API_KEY: 'test-maps-key' },
      stdio: 'ignore',
    });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) return;
      } catch {
        /* starting */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('maps server did not start');
  });
  test.afterAll(() => {
    server?.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const open = async (page: Page, context: BrowserContext, url: string) => {
    await fakeGoogle(context);
    await context.addCookies([{ name: 'sid', value: newSessionToken(OWNER, dataDir), url: base }]);
    await page.goto(`${base}${url}`);
  };

  test('[A20] Contact form › address suggestions fill the address; satellite view shows the house; coordinates are saved', async ({ page, context, request }) => {
    await open(page, context, '/contacts/new');
    const tag = uid();
    await page.getByLabel('First name *').fill('Map');
    await page.getByLabel('Last name').fill(`Test${tag}`);
    await page.getByLabel('Phone', { exact: true }).fill(`919${rand7()}`);
    await page.getByLabel('Lead source *').selectOption('referral');
    const street = page.getByLabel('Street *');
    await expect(street).toHaveAttribute('role', 'combobox');
    await page.getByLabel('City *').fill('Wrongtown'); // replaced by the suggestion
    await street.fill(`6100 ${tag} beale loop`);
    const list = page.getByRole('listbox', { name: 'Address suggestions' });
    await expect(list.getByRole('option')).toHaveText([`6100 ${tag[0].toUpperCase()}${tag.slice(1)} Beale Loop, Raleigh, NC, USA`]);
    await list.getByRole('option').first().click();
    await expect(street).toHaveValue(`6100 ${tag[0].toUpperCase()}${tag.slice(1)} Beale Loop`);
    await expect(page.getByLabel('City *')).toHaveValue('Raleigh');
    await expect(page.getByLabel('State *')).toHaveValue('NC');
    await expect(page.getByLabel('ZIP *')).toHaveValue('27606');
    expect(await calls(page, '__fields')).toEqual(['addressComponents', 'location']);

    // Satellite preview of the picked house, straight from the suggestion (no extra lookup).
    const view = page.getByTestId('satellite-view');
    await expect(view).toHaveAttribute('data-status', 'ready');
    await expect(view.getByRole('img')).toHaveAttribute('data-map-type', 'hybrid');
    await expect(view.getByRole('img')).toHaveAttribute('data-center', '35.71230,-78.67890');
    expect(await calls(page, '__geocoded')).toEqual([]);

    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: `Map Test${tag}` })).toBeVisible();
    const id = Number(page.url().split('/').pop());
    const saved = await (await request.get(`${base}/api/contacts/${id}`, { headers: { cookie: authCookie(OWNER, dataDir) } })).json();
    expect(saved.properties[0]).toMatchObject({ city: 'Raleigh', zip: '27606', lat: 35.7123, lng: -78.6789 });
    // ...and the new contact's page shows the house too.
    await expect(page.getByTestId('satellite-view')).toHaveAttribute('data-status', 'ready');
  });

  test('[A20] Contact form › keyboard: arrow down and Enter pick a suggestion; typing by hand looks the address up', async ({ page, context }) => {
    await open(page, context, '/contacts/new');
    const street = page.getByLabel('Street *');
    await street.fill('42 keyboard way');
    const options = page.getByRole('listbox', { name: 'Address suggestions' }).getByRole('option');
    await expect(options).toHaveCount(1);
    await street.press('ArrowDown');
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await street.press('Enter');
    await expect(street).toHaveValue('42 Keyboard Way');
    await expect(page.getByLabel('ZIP *')).toHaveValue('27606');
    // Changing the address by hand drops the picked location; the map looks the new one up.
    await page.getByLabel('ZIP *').fill('27601');
    await expect(page.getByTestId('satellite-view').getByRole('img')).toHaveAttribute('data-center', '35.11110,-78.22220');
    expect(await calls(page, '__geocoded')).toEqual(['42 Keyboard Way, Raleigh, NC 27601']);
  });

  test('[A21] Contact page › satellite view of each property; an address typed by hand is looked up once and saved', async ({ page, context, request }) => {
    const res = await request.post(`${base}/api/contacts`, {
      headers: { cookie: authCookie(OWNER, dataDir) },
      data: { firstName: 'Hand', lastName: `Typed${uid()}`, phone: `919${rand7()}`, leadSource: 'referral', assignedRepId: 3, street: '12 Typed St', city: 'Cary', state: 'NC', zip: '27513', force: true },
    });
    const c = await res.json();
    await open(page, context, `/contacts/${c.id}`);
    const view = page.getByTestId('satellite-view');
    await expect(view).toHaveAttribute('data-status', 'ready');
    await expect(view.getByRole('img')).toHaveAttribute('aria-label', 'Satellite view of 12 Typed St, Cary, NC 27513');
    await expect(view.getByRole('img')).toHaveAttribute('data-center', '35.11110,-78.22220');
    await expect
      .poll(async () => (await (await request.get(`${base}/api/contacts/${c.id}`, { headers: { cookie: authCookie(OWNER, dataDir) } })).json()).properties[0].lat)
      .toBe(35.1111);
    // Next visit uses the saved location: no second lookup.
    await page.reload();
    await expect(page.getByTestId('satellite-view')).toHaveAttribute('data-status', 'ready');
    expect(await calls(page, '__geocoded')).toEqual([]);

    // + Add property uses suggestions too.
    await page.getByRole('button', { name: '+ Add property' }).click();
    await page.getByLabel('Street').fill('77 rental row');
    await page.getByRole('listbox', { name: 'Address suggestions' }).getByRole('option').first().click();
    await expect(page.getByLabel('ZIP')).toHaveValue('27606');
    await page.getByRole('button', { name: 'Add property' }).click();
    await expect(page.getByTestId('property')).toHaveCount(2);
    const detail = await (await request.get(`${base}/api/contacts/${c.id}`, { headers: { cookie: authCookie(OWNER, dataDir) } })).json();
    expect(detail.properties[1]).toMatchObject({ street: '77 Rental Row', lat: 35.7123, lng: -78.6789 });
  });

  test('[A21] Contact page › an address Google can\'t find says so', async ({ page, context, request }) => {
    const res = await request.post(`${base}/api/contacts`, {
      headers: { cookie: authCookie(OWNER, dataDir) },
      data: { firstName: 'Lost', lastName: `House${uid()}`, phone: `919${rand7()}`, leadSource: 'referral', assignedRepId: 3, street: '1 Nowhere Rd', city: 'Cary', state: 'NC', zip: '27513', force: true },
    });
    const c = await res.json();
    await open(page, context, `/contacts/${c.id}`);
    await expect(page.getByTestId('satellite-view')).toHaveAttribute('data-status', 'not-found');
    await expect(page.getByText('Google Maps could not find this address.')).toBeVisible();
  });
});

test.describe('jobs map', () => {
  // Its own server with a Maps key, so it can run on its own.
  let server: ChildProcess;
  let base: string;
  let dataDir: string;
  test.beforeAll(async ({}, info) => {
    const port = 4500 + info.workerIndex * 7 + Math.floor(Math.random() * 6);
    base = `http://localhost:${port}`;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-jobsmap-'));
    server = spawn(process.execPath, ['dist/server.mjs'], {
      env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), LOG: '0', GOOGLE_MAPS_API_KEY: 'test-maps-key' },
      stdio: 'ignore',
    });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) return;
      } catch {
        /* starting */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('map server did not start');
  });
  test.afterAll(() => {
    server?.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('[R55] Map › every role but crew has a Map tab; houses are green from Build complete on, blue in progress, grey closed; tap a marker to open the job', async ({ page, context, request }) => {
    const h = { cookie: authCookie(OWNER, dataDir) };
    const make = async (first: string, stage: string | null, coords: boolean) => {
      const c = await (
        await request.post(`${base}/api/contacts`, {
          headers: h,
          data: {
            firstName: first,
            lastName: 'Mapper',
            phone: `919${rand7()}`,
            leadSource: 'referral',
            assignedRepId: 3,
            street: `${Math.floor(100 + Math.random() * 900)} ${first} St`,
            city: 'Raleigh',
            state: 'NC',
            zip: '27601',
            force: true,
            ...(coords ? { lat: 35.8, lng: -78.6 } : {}),
          },
        })
      ).json();
      if (stage) await request.post(`${base}/api/jobs/${c.jobId}/stage`, { headers: h, data: { stage } });
      return c;
    };
    await make('Builtcomplete', 'build_complete', true);
    const docs = await make('Docssent', 'completion_docs_sent', true);
    await make('Deprec', 'depreciation_received', true);
    await make('Paidfull', 'paid_in_full', true);
    await make('Scheduled', 'job_scheduled', true);
    await make('Denied', 'denied', true);
    await make('Lostjob', 'closed_lost', true);
    await make('Warmlead', 'follow_up_soon', true);
    const typed = await make('Typedonly', null, false); // no saved location: looked up on the map

    // Reps and office see the map too (crew have only Builds and Needs attention).
    const viewer = await (await request.post(`${base}/api/users`, { headers: h, data: { name: `Office ${uid()}`, role: 'office' } })).json();
    await fakeGoogle(context);
    await context.addCookies([{ name: 'sid', value: newSessionToken(viewer.id, dataDir), url: base }]);
    await page.goto(`${base}/`);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Map' }).click();
    await expect(page.getByRole('heading', { name: 'Map' })).toBeVisible();

    const colorOf = async (name: string) =>
      (await page.evaluate(() => (window as unknown as { __markerInfo?: () => { title: string; color: string }[] }).__markerInfo?.() ?? [])).find((m) => m.title.startsWith(name))?.color;
    await expect.poll(() => colorOf('Typedonly Mapper')).toBe('#2563eb');
    for (const name of ['Builtcomplete', 'Docssent', 'Deprec', 'Paidfull']) expect(await colorOf(`${name} Mapper`)).toBe('#16a34a');
    expect(await colorOf('Scheduled Mapper')).toBe('#2563eb');
    expect(await colorOf('Warmlead Mapper')).toBe('#f97316');
    await expect(page.getByTestId('legend-warm')).toContainText('Warm lead');
    // Denied and lost houses are left off until Show closed is ticked.
    for (const name of ['Denied', 'Lostjob']) expect(await colorOf(`${name} Mapper`)).toBeUndefined();
    await expect(page.getByTestId('map-house').filter({ hasText: 'Lostjob Mapper' })).toHaveCount(0);
    await page.getByLabel(/Show closed/).check();
    for (const name of ['Denied', 'Lostjob']) await expect.poll(() => colorOf(`${name} Mapper`)).toBe('#94a3b8');

    // The looked-up location was saved for next time.
    await expect
      .poll(async () => (await (await request.get(`${base}/api/contacts/${typed.id}`, { headers: h })).json()).properties[0].lat)
      .toBe(35.1111);
    // The list under the map says the same thing in words.
    await expect(page.getByTestId('map-house').filter({ hasText: 'Docssent Mapper' })).toHaveAttribute('data-status', 'built');
    await expect(page.getByTestId('legend-built')).toContainText('Build complete or later');

    // Tapping a marker opens the house's jobs, with a link to each.
    await page.evaluate(() => (window as unknown as { __clickMarker: (t: string) => void }).__clickMarker('Docssent Mapper'));
    const panel = page.getByRole('region', { name: 'Selected house' });
    await expect(panel).toContainText('Docssent Mapper');
    await expect(panel).toContainText('Completion docs sent');
    await panel.getByRole('link', { name: /Job #/ }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${docs.jobId}$`));

    // Picking a house in the list selects it too, and Close hides the panel.
    await page.goBack();
    await page.getByLabel(/Show closed/).check();
    await page.getByTestId('map-house').filter({ hasText: 'Lostjob Mapper' }).click();
    await expect(panel).toContainText('Closed: lost');
    await page.getByTestId('map-house').filter({ hasText: 'Denied Mapper' }).click();
    await expect(panel).toContainText('Closed: denied');
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(panel).toHaveCount(0);
  });
});

test('[A22] Without a Google Maps key, address fields are plain and no map is shown', async ({ page, signIn, api, context }) => {
  let googleAsked = false;
  await context.route('https://maps.googleapis.com/**', (r) => {
    googleAsked = true;
    return r.abort();
  });
  const c = await api.contact();
  await signIn(OWNER);
  await page.goto('/contacts/new');
  await expect(page.getByLabel('Street *')).not.toHaveAttribute('role', 'combobox');
  await page.getByLabel('Street *').fill('100 Plain St');
  await page.getByLabel('City *').fill('Raleigh');
  await page.getByLabel('ZIP *').fill('27601');
  await expect(page.getByTestId('satellite-view')).toHaveCount(0);
  await page.goto(`/contacts/${c.id}`);
  await expect(page.getByTestId('property')).toBeVisible();
  await expect(page.getByTestId('satellite-view')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Map' })).toHaveCount(0);
  expect(googleAsked).toBe(false);
});
