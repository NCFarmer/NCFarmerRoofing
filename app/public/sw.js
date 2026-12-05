/* NC Farmer Roofing CRM service worker.
 * - App shell: index.html and its /assets/* bundles are cached so the app opens with no signal.
 * - API GETs: network first, falling back to the last good copy when offline.
 * - Photo thumbnails/screen copies: cache first (their keys never change).
 * Push: shows "mentioned you" / "completed your task" notifications; tapping one opens the note.
 * Uploads are not handled here: the page keeps a queue in IndexedDB (see src/uploadQueue.ts)
 * and sends it when the connection returns.
 */
const VERSION = 'v4';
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
  await cache.addAll([...new Set([...assets, '/icon.svg', '/icon-192.png'])]);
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
    // Public share links are never cached: a turned-off link must stop working. Server addresses
    // opened in a tab (PDF previews, invoice links, Connect Outlook) aren't the app, so they're left alone.
    if (url.pathname.startsWith('/s/') || url.pathname.startsWith('/api/')) return;
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          // Only a real app page is kept as the offline copy.
          if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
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

self.addEventListener('push', (event) => {
  let msg = { title: 'NC Farmer Roofing', body: '', url: '/reminders', tag: 'crm' };
  try {
    msg = { ...msg, ...event.data.json() };
  } catch {
    /* not JSON: show the default */
  }
  event.waitUntil(
    self.registration.showNotification(msg.title, {
      body: msg.body,
      tag: msg.tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: msg.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/reminders', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const mine = open.find((c) => new URL(c.url).origin === self.location.origin);
      if (mine) {
        await mine.focus();
        return mine.navigate(url);
      }
      return self.clients.openWindow(url);
    })(),
  );
});
