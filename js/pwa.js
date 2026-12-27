// Registers the service worker that makes the site installable and keeps it
// readable while the phone is asleep. Imported by every page.
//
// The worker is deliberately registered from the site root so one worker
// covers the blog and the writing desk. `base` is worked out from this
// module's own URL, so it is correct at the custom domain and under the
// /SelfHosting/ project path on github.io alike.

const base = new URL("../", import.meta.url);

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // A worker on file:// or over plain http (other than localhost) will be
  // rejected by the browser; skip quietly rather than throwing in the console.
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    return;
  }
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(new URL("sw.js", base), { scope: base.pathname })
      .catch(() => {
        /* Caching is an enhancement. The site works without it. */
      });
  });
}

registerServiceWorker();
