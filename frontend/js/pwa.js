// Registers the service worker, and keeps the installed app up to date.
//
// An installed PWA can happily run a months-old build: the browser only
// re-checks the worker on its own schedule, and a home-screen app is often
// never "reloaded" at all. So this file checks for a new worker whenever the
// app is opened or brought back to the foreground, and reloads once when a
// new one takes over.
//
// The worker is registered from the site root so one worker covers the blog
// and the writing desk. `base` comes from this module's own URL, so it is
// correct at the custom domain and under the /SelfHosting/ project path.

const base = new URL("../", import.meta.url);

// Do not hammer the network on every tab focus.
const CHECK_EVERY_MS = 15 * 60 * 1000;
let lastCheck = 0;
let reloading = false;

function secureEnough() {
  return (
    location.protocol === "https:" ||
    location.hostname === "localhost" ||
    location.hostname === "127.0.0.1"
  );
}

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !secureEnough()) return;

  window.addEventListener("load", async () => {
    let reg;
    try {
      reg = await navigator.serviceWorker.register(new URL("sw.js", base), {
        scope: base.pathname,
      });
    } catch {
      return; // Caching is an enhancement; the site works without it.
    }

    // A new worker calls skipWaiting, so it activates as soon as it installs.
    // When it takes control, the page is still running the old code - reload
    // once so the app is actually on the new build.
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // No controller before means this is the first install, not an update:
      // reloading then would be a pointless flash on a first visit.
      if (reloading || !sessionStorage.getItem("sw_seen")) return;
      reloading = true;
      location.reload();
    });

    try {
      sessionStorage.setItem("sw_seen", "1");
    } catch {
      /* private mode: we simply never auto-reload, which is safe */
    }

    const check = () => {
      const now = Date.now();
      if (now - lastCheck < CHECK_EVERY_MS) return;
      lastCheck = now;
      reg.update().catch(() => {
        /* offline, or the server is the phone and it is asleep */
      });
    };

    check();
    // Opening the installed app from the home screen fires this rather than a
    // fresh load, so it is the main moment an update can be picked up.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") check();
    });
    window.addEventListener("online", check);
  });
}

registerServiceWorker();
