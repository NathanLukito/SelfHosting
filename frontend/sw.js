// Service worker for both the blog and the writing desk.
//
// The point of this file is that the server is a phone. It sleeps, it loses
// signal, it gets carried out of wifi range. Caching the shell and the posts a
// reader has already opened means the site keeps working through all of that.
//
// Bump VERSION on any change to the shell. The old cache is deleted on
// activate, so a deploy never leaves a visitor on a half-old set of files.

const VERSION = "v5";
const SHELL = `shell-${VERSION}`;
const CONTENT = `content-${VERSION}`;
const MEDIA = `media-${VERSION}`;

// Relative so this works both at the custom domain root and under the
// /SelfHosting/ project path on github.io.
const SHELL_FILES = [
  "./",
  "./index.html",
  "./dashboard.html",
  "./post.html",
  "./manifest.webmanifest",
  "./styles/base.css",
  "./styles/console.css",
  "./styles/read.css",
  "./shared/tokens.css",
  "./shared/api.js",
  "./shared/config.js",
  "./js/home.js",
  "./js/stats.js",
  "./js/post.js",
  "./js/pwa.js",
  "./js/lib/dom.js",
  "./js/lib/format.js",
  "./js/lib/states.js",
  "./js/lib/theme.js",
  "./js/lib/blocks.js",
  "./js/lib/engagement.js",
  "./js/lib/telemetry.js",
  "./js/lib/activity-chart.js",
  "./icons/blog-192.png",
  "./icons/blog-512.png",
  "./shared/designs.js",
  "./js/lib/motion.js",
  "./js/lib/signup.js",
  "./styles/editorial.css",
  "./styles/layouts.css",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // addAll fails the whole install if any single file 404s, which would
      // leave the worker permanently broken. Fetch them individually instead.
      await Promise.all(
        SHELL_FILES.map(async (url) => {
          try {
            const res = await fetch(url, { cache: "reload" });
            if (res.ok) await cache.put(url, res);
          } catch {
            /* a missing shell file is not worth failing the install over */
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL, CONTENT, MEDIA]);
      for (const key of await caches.keys()) {
        if (!keep.has(key)) await caches.delete(key);
      }
      await self.clients.claim();
    })()
  );
});

/** Strip Set-Cookie before storing, so a cached reply can never re-apply a
 *  stale visitor cookie later. */
async function cacheable(res) {
  const headers = new Headers();
  for (const [k, v] of res.headers.entries()) {
    if (k.toLowerCase() !== "set-cookie") headers.append(k, v);
  }
  return new Response(await res.clone().blob(), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/**
 * `fresh` bypasses the browser's own HTTP cache.
 *
 * GitHub Pages serves everything with `Cache-Control: max-age=600`, and a
 * plain fetch() inside a worker still goes through that cache - so
 * "network-first" could hand back a ten-minute-old script and look like it
 * had checked. For code that is the difference between a deploy landing and
 * appearing not to.
 */
async function networkFirst(request, cacheName, { fresh = false } = {}) {
  const cache = await caches.open(cacheName);
  try {
    const req =
      fresh && request.mode !== "navigate"
        ? new Request(request.url, { cache: "reload", credentials: "same-origin" })
        : request;
    const res = await fetch(req);
    if (res && res.ok) cache.put(request, await cacheable(res));
    return res;
  } catch (err) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res && res.ok) cache.put(request, await cacheable(res));
  return res;
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  const fetching = fetch(request)
    .then(async (res) => {
      if (res && res.ok) cache.put(request, await cacheable(res));
      return res;
    })
    .catch(() => null);
  return hit || (await fetching) || Response.error();
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;
  const path = url.pathname;

  // ---- the phone's API ----
  if (!sameOrigin) {
    // Live readings and anything auth-related must never be served stale, and
    // the writing desk must never read a cached draft.
    if (
      path.startsWith("/api/telemetry") ||
      path.startsWith("/api/health") ||
      path.startsWith("/api/auth") ||
      path.startsWith("/api/media")
    ) {
      return; // straight to the network
    }

    // Uploaded files are immutable by construction - the id never gets reused.
    if (path.startsWith("/media/")) {
      event.respondWith(cacheFirst(request, MEDIA));
      return;
    }

    // Posts, comments and hearts: fresh when the phone answers, last-known
    // when it does not. This is what lets a reader keep reading while the
    // phone is asleep.
    if (path.startsWith("/api/posts")) {
      event.respondWith(networkFirst(request, CONTENT));
      return;
    }
    return;
  }

  // ---- our own static files ----
  // Documents go network-first so a deploy is picked up on the next visit
  // rather than after a cache expiry.
  if (request.mode === "navigate" || request.destination === "document") {
    event.respondWith(networkFirst(request, SHELL, { fresh: true }));
    return;
  }

  // Code must never be served stale while the network is there.
  //
  // This used to be stale-while-revalidate for everything, which meant the
  // first visit after a deploy ran the PREVIOUS build and only picked up the
  // new one on the visit after that. For a script or a stylesheet that is a
  // bug, not a cache hit: the editor shipped a feature that did not appear.
  // These files come from a CDN, not from the phone, so going to the network
  // first costs almost nothing and the cache still covers being offline.
  // `destination` is "script"/"style" for a tag or an import, but "" for a
  // programmatic fetch of the same file, so match the path as well.
  const isCode =
    request.destination === "script" ||
    request.destination === "style" ||
    /\.(m?js|css)(\?|$)/.test(path);
  if (isCode) {
    event.respondWith(networkFirst(request, SHELL, { fresh: true }));
    return;
  }

  // Images, fonts and the rest change rarely and are expensive to refetch.
  event.respondWith(staleWhileRevalidate(request, SHELL));
});
