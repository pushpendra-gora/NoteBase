const CACHE_VERSION = 'notebase-shell-v10';
const SHELL_URLS = ['/', '/results', '/logo.png?v=4', '/favicon.ico?v=4'];
const PUBLIC_CACHEABLE_PAGES = new Set(['/', '/results']);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => {
      return Promise.all(
        SHELL_URLS.map((url) => cache.add(url).catch(() => null))
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API routes (real-time data & server deletion sync live in JS/localStorage)
  if (url.pathname.startsWith('/api/')) return;

  // Immutable Next.js hashed assets: Cache-First for instant cold/warm starts
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.open(CACHE_VERSION).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response && response.ok) {
            cache.put(request, response.clone());
          }
          return response;
        } catch (err) {
          throw err;
        }
      })
    );
    return;
  }

  // Page navigations ('/' and '/results?...'): Network-First so updates appear immediately online,
  // falling back cleanly to cached public app shell when offline. Never cache private portal routes (/admin, /coordinator/*).
  if (request.mode === 'navigate') {
    const isPublicShellRoute = PUBLIC_CACHEABLE_PAGES.has(url.pathname);
    event.respondWith(
      caches.open(CACHE_VERSION).then(async (cache) => {
        try {
          const response = await fetch(request);
          if (response && response.ok && isPublicShellRoute) {
            const shellKey = url.pathname === '/results' ? '/results' : url.pathname;
            cache.put(shellKey, response.clone());
          }
          return response;
        } catch {
          if (isPublicShellRoute) {
            const fallbackPath = url.pathname === '/results' ? '/results' : url.pathname;
            const exact = await cache.match(request, { ignoreSearch: true });
            if (exact) return exact;
            const shell = await cache.match(fallbackPath, { ignoreSearch: true });
            if (shell) return shell;
            return (
              (await cache.match('/')) ||
              new Response('Offline - Please reconnect to load NoteBase.', {
                status: 503,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
              })
            );
          }
          // Non-public portal routes (/admin, /coordinator/*) must fail as network errors offline so native/browser offline UI triggers
          return Response.error();
        }
      })
    );
    return;
  }

  // For Next.js RSC client-side transitions, cache only public student routes for offline back/forward
  if (request.headers.get('RSC')) {
    const isPublicShellRoute = PUBLIC_CACHEABLE_PAGES.has(url.pathname);
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response && response.ok && isPublicShellRoute) {
            const cache = await caches.open(CACHE_VERSION);
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_VERSION);
          return (await cache.match(request)) || Response.error();
        })
    );
    return;
  }

  // Other same-origin static assets (logo, manifest, chunks): Stale-While-Revalidate
  event.respondWith(
    caches.open(CACHE_VERSION).then(async (cache) => {
      const cached = await cache.match(request);
      const fetchPromise = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => cached || Response.error());
      return cached || fetchPromise;
    })
  );
});
