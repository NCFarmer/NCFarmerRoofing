/* NC Farmer Roofing CRM service worker.
 * - App shell: index.html and its /assets/* bundles are cached so the app opens with no signal.
 * - API GETs: network first, falling back to the last good copy when offline.
 * - Photo thumbnails/screen copies: cache first (their keys never change).
 * Uploads are not handled here: the page keeps a queue in IndexedDB (see src/uploadQueue.ts)
 * and sends it when the connection returns.
 */
const VERSION = 'v1';
const SHELL = `shell-${VERSION}`;
const DATA = `data-${VERSION}`;
const IMAGES = `images-${VERSION}`;

async function cacheShell() {
  const cache = await caches.open(SHELL);
  const res = await fetch('/', { cache: 'no-store' });
  if (!res.ok) return;
  const html = await res.clone().text();
  await cache.put('/index.html', res);
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await cache.addAll([...new Set([...assets, '/manifest.webmanifest', '/icon.svg', '/icon-192.png'])]);
}

self.addEventListener('install', (event) => {
  event.waitUntil(cacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL, DATA, IMAGES]);
      for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    // Public share links are never cached: a turned-off link must stop working.
    if (url.pathname.startsWith('/s/')) return;
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok) {
            const cache = await caches.open(SHELL);
            await cache.put('/index.html', res.clone());
          }
          return res;
        } catch {
          return (await caches.match('/index.html')) || Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) (await caches.open(SHELL)).put(req, res.clone());
        return res;
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/api/public/')) return;

  if (/^\/api\/photos\/\d+\/(thumb|display)$/.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) (await caches.open(IMAGES)).put(req, res.clone());
        return res;
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/api/') && !url.pathname.includes('/original') && !url.pathname.includes('/file') && !url.pathname.startsWith('/api/photo-zip')) {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
            (await caches.open(DATA)).put(req, res.clone());
          }
          return res;
        } catch (err) {
          const hit = await caches.match(req);
          if (hit) return hit;
          throw err;
        }
      })(),
    );
  }
});

self.addEventListener('message', (event) => {
  // Sent when the person switches user, so one user's cached lists are not shown to the next.
  if (event.data === 'clear-data') event.waitUntil(caches.delete(DATA));
});
