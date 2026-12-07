const CACHE_VERSION = 'notebase-shell-v13';
const SHELL_URLS = ['/', '/results', '/logo.png?v=4', '/favicon.ico?v=4'];
const PUBLIC_CACHEABLE_PAGES = new Set(['/', '/results']);
const STATIC_ASSET_EXT_REGEX = /\.(?:png|jpg|jpeg|webp|gif|svg|ico|css|js|woff2?|ttf|webmanifest)$/i;

function isCacheableStaticResponse(response) {
  if (!response || !response.ok || response.type !== 'basic') return false;
  const cc = (response.headers.get('cache-control') || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private')) return false;
  return true;
}

function buildNormalizedRscKey(requestUrl) {
  const cleanUrl = new URL(requestUrl);
  cleanUrl.searchParams.delete('_rsc');
  cleanUrl.searchParams.set('__sw_rsc', '1');
  return cleanUrl.toString();
}

async function warmHtmlStaticAssets(cache, htmlText) {
  const assetUrls = new Set();
  const assetRegex = /(?:src|href)=["'](\/_next\/static\/[^"']+)["']/gi;
  let match;
  while ((match = assetRegex.exec(htmlText)) !== null) {
    assetUrls.add(match[1]);
  }
  await Promise.all(
    Array.from(assetUrls).map(async (assetPath) => {
      try {
        const existing = await cache.match(assetPath);
        if (existing) return;
        const res = await fetch(assetPath);
        if (isCacheableStaticResponse(res)) {
          await cache.put(assetPath, res);
        }
      } catch {}
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async (cache) => {
      await Promise.all(
        SHELL_URLS.map(async (url) => {
          try {
            const res = await fetch(url);
            if (isCacheableStaticResponse(res)) {
              const copy = res.clone();
              await cache.put(url, res);
              if ((copy.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
                const html = await copy.text();
                await warmHtmlStaticAssets(cache, html);
              }
            }
          } catch {}
        })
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
          const ct = (response.headers.get('content-type') || '').toLowerCase();
          const isValidAssetType =
            ct.includes('javascript') ||
            ct.includes('css') ||
            ct.includes('font') ||
            ct.includes('image/') ||
            ct.includes('wasm') ||
            ct.includes('json');
          if (isCacheableStaticResponse(response) && isValidAssetType) {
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
          const ct = (response.headers.get('content-type') || '').toLowerCase();
          if (isCacheableStaticResponse(response) && isPublicShellRoute && ct.includes('text/html')) {
            const shellKey = url.pathname === '/results' ? '/results' : url.pathname;
            cache.put(shellKey, response.clone());
          }
          return response;
        } catch {
          if (isPublicShellRoute) {
            const fallbackPath = url.pathname === '/results' ? '/results' : url.pathname;
            const shell = await cache.match(fallbackPath, { ignoreSearch: true });
            if (shell && (shell.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
              return shell;
            }
            const rootShell = await cache.match('/');
            if (rootShell && (rootShell.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
              return rootShell;
            }
            return new Response('Offline - Please reconnect to load NoteBase.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            });
          }
          // Non-public portal routes (/admin, /coordinator/*) must fail as network errors offline so native/browser offline UI triggers
          return Response.error();
        }
      })
    );
    return;
  }

  // For Next.js RSC client-side transitions, normalize _rsc param & match ignoring Vary so offline transitions work
  if (request.headers.get('RSC')) {
    const isPublicShellRoute = PUBLIC_CACHEABLE_PAGES.has(url.pathname);
    const rscKey = buildNormalizedRscKey(request.url);
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (isCacheableStaticResponse(response) && isPublicShellRoute) {
            const cache = await caches.open(CACHE_VERSION);
            cache.put(rscKey, response.clone());
          }
          return response;
        })
        .catch(async () => {
          if (!isPublicShellRoute) return Response.error();
          const cache = await caches.open(CACHE_VERSION);
          return (await cache.match(rscKey, { ignoreVary: true })) || Response.error();
        })
    );
    return;
  }

  // Only cache static asset extensions on same-origin Stale-While-Revalidate (never private HTML/JSON responses)
  if (!STATIC_ASSET_EXT_REGEX.test(url.pathname)) {
    return;
  }

  event.respondWith(
    caches.open(CACHE_VERSION).then(async (cache) => {
      const cached = await cache.match(request);
      const fetchPromise = fetch(request)
        .then((response) => {
          if (isCacheableStaticResponse(response)) {
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => cached || Response.error());
      return cached || fetchPromise;
    })
  );
});
