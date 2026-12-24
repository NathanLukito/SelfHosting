// Is the phone answering? This is the one genuinely live value in the admin
// panel, so it is the one place --live (amber) is allowed, per docs/DESIGN.md.

import { api, ApiError } from "../../shared/api.js";
import { TELEMETRY_INTERVAL } from "../../shared/config.js";
import { el } from "./dom.js";

const watchers = new Set();
let state = "unknown"; // unknown | up | down
let timer = 0;

async function probe() {
  try {
    await api("/api/health");
    state = "up";
  } catch (err) {
    state = err instanceof ApiError && err.offline ? "down" : "up";
  }
  watchers.forEach((fn) => fn(state));
}

export function startHealth() {
  if (timer) return;
  probe();
  timer = setInterval(probe, Math.max(10000, TELEMETRY_INTERVAL));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) probe();
  });
}

/** A dot plus a word. The dot is amber only while the phone is answering. */
export function healthIndicator({ withText = true } = {}) {
  const dot = el("span.health__dot");
  const text = withText ? el("span.health__text") : null;
  const node = el("span.health", { title: "Checking the phone…" }, [dot, text]);

  const paint = (s) => {
    node.dataset.state = s;
    const label =
      s === "up" ? "phone answering" : s === "down" ? "phone not answering" : "checking the phone";
    if (text) text.textContent = label;
    node.title = label;
    node.setAttribute("aria-label", "Server status: " + label);
  };

  paint(state);
  watchers.add(paint);
  startHealth();
  return node;
}
