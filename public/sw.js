/*
 * Worship+ service worker — Phase 1: installable app shell only.
 *
 * Strategy:
 *   - Cross-origin requests (Supabase song data, Stripe, Anthropic, etc.) are
 *     never intercepted — they pass straight to the network and are NEVER
 *     cached. This is what keeps song data out of the cache (Phase 2 territory).
 *   - Same-origin navigations / app shell: network-first with a cached fallback
 *     so the app opens instantly and still loads when offline.
 *   - Same-origin static assets (/_next/static, icons, fonts, images): cache-first
 *     since they are content-hashed and immutable.
 *   - Same-origin /api/* routes: network-first WITHOUT writing to cache, so no
 *     dynamic/song-related responses are persisted.
 */

// The version is the build/commit id passed in the registration URL
// (/sw.js?v=<sha> — see ServiceWorkerRegister). It changes every deploy, so:
//   • the browser sees a new SW script URL → installs the new worker,
//   • install skipWaiting()s and activate clients.claim()s (below),
//   • activate deletes every cache whose name isn't in the current-version list,
//   • the client's controllerchange handler reloads once → fresh code.
// Falls back to "static" for legacy registrations without the query param.
const VERSION = new URL(self.location.href).searchParams.get("v") || "static";
// Bump REVISION whenever the worker's caching behaviour changes. Any byte change
// to this file makes the browser install the new worker on its own navigation-
// time update check — even when an old page is too broken to boot and run
// ServiceWorkerRegister — and the new cache names make activate purge every
// cache the old worker filled (a stale shell can't survive an update).
const REVISION = 5; // r5: cache purge to deliver pinned-header blur fix (r4: iOS status-bar fix; r3: manifest no longer precached / intercepted)
const STATIC_CACHE = `wp-static-${VERSION}-r${REVISION}`;
const PAGES_CACHE = `wp-pages-${VERSION}-r${REVISION}`;
// A navigation that hasn't answered in this long is served from the cached
// shell (when there is one) instead of leaving the launch splash up.
const NAV_TIMEOUT_MS = 6000;

// Minimal precache: icons. The HTML shell is cached at runtime (it is an
// authenticated SSR page, so we don't precache it at install time). The web
// app manifest is deliberately NOT cached or intercepted (see the fetch
// handler): installs and WebAPK updates must always see the live file.
const PRECACHE_URLS = [
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      // Best-effort precache: one failed URL must not abort the install (that
      // would pin the device to the old worker indefinitely).
      .then((cache) => Promise.all(PRECACHE_URLS.map((u) => cache.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => ![STATIC_CACHE, PAGES_CACHE].includes(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isStaticAsset(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/_next/image") ||
    /\.(?:css|js|woff2?|ttf|otf|eot|png|jpe?g|svg|webp|avif|gif|ico)$/i.test(
      url.pathname
    )
  );
}

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok) {
    const cache = await caches.open(cacheName);
    cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request, cacheName, { store = true } = {}) {
  try {
    const network = fetch(request);
    network.catch(() => {}); // a late failure after the timeout fallback is fine
    let response;
    if (request.mode === "navigate") {
      // Slow network: fall back to the cached page/shell after NAV_TIMEOUT_MS,
      // but only if one exists — otherwise keep waiting for the network.
      const timedOut = new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT_MS));
      response = await Promise.race([network, timedOut]);
      if (!response) {
        const fallback = (await caches.match(request)) || (await caches.match("/app"));
        if (fallback) return fallback;
        response = await network;
      }
    } else {
      response = await network;
    }
    if (store && response && response.ok && response.type === "basic") {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await caches.match(request);
    if (cached) return cached;
    if (request.mode === "navigate") {
      const shell = await caches.match("/app");
      if (shell) return shell;
    }
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Only handle GET — POST/PUT/etc. (Stripe, AI generation, mutations) pass through.
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Web app manifest: never cached, never intercepted — the browser fetches it
  // straight from the network, so orientation / icon / colour changes reach
  // installs and WebAPK updates immediately.
  if (url.pathname === "/manifest.webmanifest") return;

  // Never intercept cross-origin requests (Supabase song data, Stripe, fonts CDN…).
  if (url.origin !== self.location.origin) return;

  // API routes: network-first, but do not persist responses (no song data caching).
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(networkFirst(request, PAGES_CACHE, { store: false }));
    return;
  }

  // Static, content-hashed assets: cache-first.
  if (isStaticAsset(url)) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  // Navigations and everything else same-origin: network-first with cached fallback.
  event.respondWith(networkFirst(request, PAGES_CACHE));
});
