// Supervisor-owned. Agents read this, never edit it.
// Swap API_BASE to the real tunnel host once the domain is live.

const HOSTS = {
  // Local dev: backend reachable over the tailnet or a port-forward.
  local: "http://127.0.0.1:5000",
  // Production: the phone, behind Cloudflare Tunnel.
  // Same registrable domain as the Pages site, which is what lets the `vt`
  // visitor cookie work with SameSite=Lax. See docs/DOMAIN.md.
  prod: "https://api.nathanspersonal.win",
};

export const API_BASE =
  location.hostname === "localhost" || location.hostname === "127.0.0.1"
    ? HOSTS.local
    : HOSTS.prod;

// Where media is served from. Deliberately not under /api/.
export const MEDIA_BASE = API_BASE;

// How often the dashboard console refreshes live telemetry, in ms.
export const TELEMETRY_INTERVAL = 15000;
