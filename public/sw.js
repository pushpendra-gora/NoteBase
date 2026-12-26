const CACHE_VERSION = 'notebase-shell-v17';
const STATIC_CACHE_NAME = 'notebase-static-v1';
const MAX_STATIC_CACHE_ENTRIES = 160;
const SHELL_URLS = ['/', '/results', '/download', '/pdf.worker.min.mjs', '/logo.png?v=4', '/favicon.ico?v=4'];
const PUBLIC_CACHEABLE_PAGES = new Set(['/', '/results', '/download']);
const STATIC_ASSET_EXT_REGEX = /\.(?:png|jpg|jpeg|webp|gif|svg|ico|css|js|mjs|woff2?|ttf|webmanifest)$/i;

function isCacheableStaticResponse(response) {
  if (!response || !response.ok || response.redirected || response.type !== 'basic') return false;
  const cc = (response.headers.get('cache-control') || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private')) return false;
  return true;
}

function buildNormalizedRscKey(requestUrl) {
  const cleanUrl = new URL(requestUrl);
  const clean = new URL(cleanUrl.pathname, self.location.origin);
  for (const k of ['year', 'branch', 'semester', 'type']) {
    const val = cleanUrl.searchParams.get(k);
    if (val) clean.searchParams.set(k, val);
  }
  clean.searchParams.set('__sw_rsc', '1');
  return clean.toString();
}

async function pruneShellCacheIfNeeded(cache) {
  try {
    const keys = await cache.keys();
    const rscKeys = keys.filter((k) => k.url.includes('__sw_rsc=1'));
    const maxRsc = 80;
    if (rscKeys.length > maxRsc) {
      const excess = rscKeys.length - maxRsc;
      await Promise.all(rscKeys.slice(0, excess).map((k) => cache.delete(k)));
    }
  } catch {}
}

async function warmHtmlStaticAssets(staticCache, htmlText) {
  const assetUrls = new Set();
  const assetRegex = /(?:src|href)=["'](\/_next\/static\/[^"']+)["']/gi;
  let match;
  while ((match = assetRegex.exec(htmlText)) !== null) {
    assetUrls.add(match[1]);
  }
  await Promise.all(
    Array.from(assetUrls).map(async (assetPath) => {
      try {
        const existing = await staticCache.match(assetPath);
        if (existing) return;
        const res = await fetch(assetPath);
        if (isCacheableStaticResponse(res)) {
          await staticCache.put(assetPath, res);
        }
      } catch {}
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([caches.open(CACHE_VERSION), caches.open(STATIC_CACHE_NAME)])
      .then(async ([shellCache, staticCache]) => {
        await Promise.all(
          SHELL_URLS.map(async (url) => {
            try {
              const targetCache = url.startsWith('/_next/static/') ? staticCache : shellCache;
              const res = await fetch(url);
              if (isCacheableStaticResponse(res)) {
                const copy = res.clone();
                await targetCache.put(url, res);
                if ((copy.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
                  const html = await copy.text();
                  await warmHtmlStaticAssets(staticCache, html);
                }
              }
            } catch {}
          })
        );

        // Warm RSC transition payloads for core public routes so offline <Link> works
        await Promise.all(
          Array.from(PUBLIC_CACHEABLE_PAGES).map(async (routePath) => {
            try {
              const routeUrl = new URL(routePath, self.location.origin).toString();
              const rscRes = await fetch(routeUrl, { headers: { RSC: '1' } });
              if (isCacheableStaticResponse(rscRes)) {
                await shellCache.put(buildNormalizedRscKey(routeUrl), rscRes);
              }
            } catch {}
          })
        );
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all([
          ...keys
            // Keep STATIC_CACHE_NAME across deploys so open tabs don't lose active /_next/static/* chunks
            .filter((key) => key !== CACHE_VERSION && key !== STATIC_CACHE_NAME)
            .map((key) => caches.delete(key)),
          caches
            .open(STATIC_CACHE_NAME)
            .then(async (staticCache) => {
              const reqs = await staticCache.keys();
              if (reqs.length > MAX_STATIC_CACHE_ENTRIES) {
                const excess = reqs.slice(0, reqs.length - MAX_STATIC_CACHE_ENTRIES);
                await Promise.all(excess.map((req) => staticCache.delete(req)));
              }
            })
            .catch(() => {}),
        ])
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API routes (real-time data & server deletion sync live in JS/localStorage)
  if (url.pathname.startsWith('/api/')) return;

  // Immutable Next.js hashed assets: Cache-First in preserved STATIC_CACHE_NAME
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.open(STATIC_CACHE_NAME).then(async (cache) => {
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
            event.waitUntil(cache.put(request, response.clone()));
          }
          return response;
        } catch (err) {
          throw err;
        }
      })
    );
    return;
  }

  // Page navigations ('/', '/results?...', '/download'): Network-First with timeout & clean route-specific shell fallback
  if (request.mode === 'navigate') {
    const isPublicShellRoute = PUBLIC_CACHEABLE_PAGES.has(url.pathname);
    event.respondWith(
      caches.open(CACHE_VERSION).then(async (cache) => {
        let timerId = null;
        try {
          const timeoutPromise = new Promise((_, reject) => {
            timerId = setTimeout(() => reject(new Error('SW_NAV_TIMEOUT')), 8000);
          });
          const response = await Promise.race([fetch(request), timeoutPromise]);
          if (timerId) clearTimeout(timerId);
          const ct = (response.headers.get('content-type') || '').toLowerCase();
          if (response.status >= 500 && isPublicShellRoute) {
            const fallbackPath = url.pathname === '/results' ? '/results' : url.pathname;
            const shell = await cache.match(fallbackPath, { ignoreSearch: true });
            if (shell && (shell.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
              return shell;
            }
          }
          if (isCacheableStaticResponse(response) && isPublicShellRoute && ct.includes('text/html')) {
            const shellKey = url.pathname === '/results' ? '/results' : url.pathname;
            event.waitUntil(cache.put(shellKey, response.clone()));
          }
          return response;
        } catch {
          if (timerId) clearTimeout(timerId);
          if (isPublicShellRoute) {
            const fallbackPath = url.pathname === '/results' ? '/results' : url.pathname;
            const shell = await cache.match(fallbackPath, { ignoreSearch: true });
            if (shell && (shell.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
              return shell;
            }
            return new Response('Offline - Please reconnect to load NoteBase.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            });
          }
          // Non-public portal routes (/admin, /coordinator/*) must fail as network errors offline
          return Response.error();
        }
      })
    );
    return;
  }

  // For Next.js RSC client-side transitions, time-box network requests (5s) for Lie-Fi and fall back cleanly
  if (request.headers.get('RSC')) {
    const isPublicShellRoute = PUBLIC_CACHEABLE_PAGES.has(url.pathname);
    const rscKey = buildNormalizedRscKey(request.url);
    const pathRscKey = buildNormalizedRscKey(new URL(url.pathname, self.location.origin).toString());
    event.respondWith(
      (async () => {
        let timerId = null;
        try {
          const timeoutPromise = new Promise((_, reject) => {
            timerId = setTimeout(() => reject(new Error('SW_RSC_TIMEOUT')), 5000);
          });
          const response = await Promise.race([fetch(request), timeoutPromise]);
          if (timerId) clearTimeout(timerId);
          const ct = (response.headers.get('content-type') || '').toLowerCase();
          const isValidRscType = !ct.includes('text/html');
          if (response.status >= 500 && isPublicShellRoute) {
            const cache = await caches.open(CACHE_VERSION);
            const cachedRsc =
              (await cache.match(rscKey, { ignoreVary: true })) ||
              (await cache.match(pathRscKey, { ignoreVary: true }));
            if (cachedRsc) return cachedRsc;
          }
          if (isCacheableStaticResponse(response) && isPublicShellRoute && isValidRscType) {
            const cache = await caches.open(CACHE_VERSION);
            event.waitUntil(
              cache.put(rscKey, response.clone()).then(() => pruneShellCacheIfNeeded(cache))
            );
          }
          return response;
        } catch {
          if (timerId) clearTimeout(timerId);
          if (!isPublicShellRoute) return Response.error();
          const cache = await caches.open(CACHE_VERSION);
          return (
            (await cache.match(rscKey, { ignoreVary: true })) ||
            (await cache.match(pathRscKey, { ignoreVary: true })) ||
            Response.error()
          );
        }
      })()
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
        .then(async (response) => {
          const ct = (response.headers.get('content-type') || '').toLowerCase();
          const isValidStaticMime =
            !ct.includes('text/html') &&
            (ct.includes('javascript') ||
              ct.includes('css') ||
              ct.includes('image/') ||
              ct.includes('font') ||
              ct.includes('wasm') ||
              ct.includes('json') ||
              ct.includes('manifest') ||
              ct.includes('octet-stream'));
          if (isCacheableStaticResponse(response) && isValidStaticMime) {
            await cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => cached || Response.error());
      if (cached) {
        event.waitUntil(fetchPromise);
        return cached;
      }
      return fetchPromise;
    })
  );
});
