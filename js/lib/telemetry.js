// The live console. Every value here is a reading off the phone, which is why
// every value here is allowed to be amber. Nothing in this file animates
// anything that is not a real change in real data.

import { api, ApiError } from "../../shared/api.js";
import { API_BASE, TELEMETRY_INTERVAL } from "../../shared/config.js";
import { $, el, render, icon, ICONS, reducedMotion, announce } from "./dom.js";
import { uptime, uptimeWords, bytes, count, clockTime } from "./format.js";
import { errorState } from "./states.js";

const MAX_LOG = 8;

/** A value readout. `live` marks it as a direct reading from the phone. */
function dial(key, { note = null } = {}) {
  // Starts stale: a placeholder is not a live reading, so it is not amber yet.
  const v = el("span.dial__v.tele.is-stale", { text: "--", id: `d-${key}` });
  const node = el("div.dial", {}, el("span.dial__k", { text: keyLabel(key) }), v);
  const n = note ? el("span.dial__n", { text: note, id: `n-${key}` }) : null;
  if (n) node.appendChild(n);
  return { node, v, n };
}

function keyLabel(key) {
  return {
    requests: "Requests today",
    posts: "Posts published",
    reply: "Reply time",
    clock: "Phone clock, UTC",
  }[key];
}

function meter(key, label) {
  const right = el("span", { text: "not reported yet", id: `m-${key}-v` });
  const fill = el("span.meter__fill");
  const track = el("span.meter__track", {}, fill);
  const node = el(
    "div.meter",
    // Dead until a reading proves otherwise: battery is null on any phone
    // without Termux:API, which is the likely first-run state.
    { id: `m-${key}`, dataset: { dead: "1" } },
    el("div.meter__top", {}, el("span", { text: label }), right),
    track
  );
  return { node, right, fill };
}

function tween(node, from, to, format) {
  if (reducedMotion() || from === null || from === to) {
    node.textContent = format(to);
    return;
  }
  const start = performance.now();
  const dur = 520;
  const step = (now) => {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    node.textContent = format(Math.round(from + (to - from) * eased));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function flash(node) {
  if (reducedMotion()) return;
  node.classList.remove("flash");
  void node.offsetWidth;
  node.classList.add("flash");
}

export function mountConsole(root) {
  const lamp = $("#lamp", root);
  const host = $("#host", root);
  const rack = $("#rack", root);
  const alertSlot = $("#console-alert", root);
  const gauges = $("#gauges", root);
  const logList = $("#log-list", root);
  const logSummary = $("#log-count", root);
  const live = $("#console-live", root);

  const uptimeVal = $("#uptime", root);
  const uptimeSub = $("#uptime-sub", root);

  host.textContent = API_BASE.replace(/^https?:\/\//, "");

  const dials = {
    requests: dial("requests", { note: "your own polling is not counted" }),
    posts: dial("posts"),
    reply: dial("reply"),
    clock: dial("clock"),
  };
  const meters = {
    battery: meter("battery", "Battery"),
    storage: meter("storage", "Storage"),
  };
  const dialWrap = el(
    "div.dials",
    {},
    dials.requests.node,
    dials.posts.node,
    dials.reply.node,
    dials.clock.node,
    meters.battery.node,
    meters.storage.node
  );
  rack.appendChild(dialWrap);

  const lastContact = el("span.gauge__v.tele", { text: "never", id: "g-contact" });
  const apiVersion = el("span.gauge__v", { text: "unknown", id: "g-version" });
  render(
    gauges,
    el("div.gauge", {}, el("span", { text: "Last contact" }), lastContact),
    el("div.gauge", {}, el("span", { text: "API version" }), apiVersion),
    el(
      "div.gauge",
      {},
      el("span", { text: "Poll interval" }),
      el("span.gauge__v", { text: `${Math.round(TELEMETRY_INTERVAL / 1000)}s` })
    )
  );

  const state = {
    data: null,
    baseUptime: null,
    baseAt: 0,
    lastOkAt: null,
    prev: {},
    log: [],
    paused: false,
    timer: null,
    ticker: null,
    inflight: null,
  };

  // ---- log -------------------------------------------------------------

  function pushLog(ok, text, ms) {
    state.log.unshift({ at: new Date(), ok, text, ms });
    state.log = state.log.slice(0, MAX_LOG);
    render(
      logList,
      state.log.map((entry) =>
        el(
          "li",
          {},
          el("span.log__t", { text: clockTime(entry.at) }),
          el("span.log__r", { text: entry.text, dataset: { ok: entry.ok ? "1" : "0" } }),
          el("span.log__t", { text: entry.ms === null ? "" : `${entry.ms} ms` })
        )
      )
    );
    const fails = state.log.filter((e) => !e.ok).length;
    const n = state.log.length;
    const noun = n === 1 ? "check" : "checks";
    logSummary.textContent = fails ? `${n} recent ${noun}, ${fails} failed` : `${n} recent ${noun}`;
  }

  // ---- rendering --------------------------------------------------------

  // A reading that is frozen, missing, or not taken yet is not live, so it
  // drops out of amber until the phone answers again.
  function setStale(stale) {
    root.dataset.stale = stale ? "1" : "0";
    uptimeVal.classList.toggle("is-stale", stale);
    for (const d of Object.values(dials)) d.v.classList.toggle("is-stale", stale);
    for (const m of Object.values(meters)) m.right.classList.toggle("is-stale", stale);
  }

  function paintUptime() {
    if (state.baseUptime === null) return;
    const secs = state.paused || !state.lastOkAt
      ? state.baseUptime
      : state.baseUptime + Math.floor((Date.now() - state.baseAt) / 1000);
    uptimeVal.textContent = uptime(secs);
    uptimeVal.setAttribute("aria-label", `Backend up for ${uptimeWords(secs)}`);
  }

  function paintContact() {
    if (!state.lastOkAt) {
      lastContact.textContent = "never";
      lastContact.classList.remove("tele");
      return;
    }
    const s = Math.max(0, Math.round((Date.now() - state.lastOkAt) / 1000));
    lastContact.classList.add("tele");
    lastContact.textContent = `${s}s ago`;
  }

  function paintMeter(m, { percent, right, dead, severe }) {
    m.node.dataset.dead = dead ? "1" : "0";
    m.right.textContent = right;
    m.right.classList.toggle("tele", !dead);
    m.fill.style.width = dead ? "0%" : `${Math.max(0, Math.min(100, percent))}%`;
    m.fill.dataset.sev = severe ? "high" : "normal";
  }

  function paint(data, ms) {
    // counters
    const prevReq = state.prev.requests_today ?? null;
    if (Number.isFinite(data.requests_today)) {
      dials.requests.v.classList.add("tele");
      tween(dials.requests.v, prevReq, data.requests_today, (n) => count(n));
      if (prevReq !== null && prevReq !== data.requests_today) flash(dials.requests.node);
    } else {
      setUnavailable(dials.requests.v);
    }

    if (Number.isFinite(data.posts_published)) {
      dials.posts.v.textContent = count(data.posts_published);
      dials.posts.v.classList.add("tele");
      if (state.prev.posts_published !== undefined && state.prev.posts_published !== data.posts_published) {
        flash(dials.posts.node);
      }
    } else {
      setUnavailable(dials.posts.v);
    }

    dials.reply.v.textContent = ms === null ? "unavailable" : `${ms} ms`;
    dials.reply.v.classList.toggle("tele", ms !== null);

    if (data.server_time) {
      const d = new Date(data.server_time);
      dials.clock.v.textContent = Number.isNaN(d.getTime())
        ? "unavailable"
        : d.toLocaleTimeString("en-GB", { hour12: false, timeZone: "UTC" });
      dials.clock.v.classList.add("tele");
    } else {
      setUnavailable(dials.clock.v);
    }

    // battery
    if (Number.isFinite(data.battery_percent)) {
      const pct = data.battery_percent;
      paintMeter(meters.battery, {
        percent: pct,
        right: data.battery_charging ? `${pct}% and charging` : `${pct}%`,
        dead: false,
        severe: pct <= 15 && !data.battery_charging,
      });
    } else {
      paintMeter(meters.battery, { percent: 0, right: "not reported", dead: true, severe: false });
    }

    // storage
    if (Number.isFinite(data.storage_used_bytes) && Number.isFinite(data.storage_total_bytes) && data.storage_total_bytes > 0) {
      const pct = (data.storage_used_bytes / data.storage_total_bytes) * 100;
      paintMeter(meters.storage, {
        percent: pct,
        right: `${bytes(data.storage_used_bytes)} of ${bytes(data.storage_total_bytes)}`,
        dead: false,
        severe: pct >= 90,
      });
    } else {
      paintMeter(meters.storage, { percent: 0, right: "not reported", dead: true, severe: false });
    }

    // uptime
    if (Number.isFinite(data.uptime_seconds)) {
      state.baseUptime = data.uptime_seconds;
      state.baseAt = Date.now();
      paintUptime();
      uptimeSub.textContent = "since the Flask process last started, not since the phone booted";
    } else {
      state.baseUptime = null;
      uptimeVal.textContent = "unavailable";
      uptimeVal.classList.remove("tele");
      uptimeSub.textContent = "the backend did not report an uptime";
    }

    state.prev = data;
  }

  function setUnavailable(node) {
    node.textContent = "unavailable";
    node.classList.remove("tele");
  }

  function beat() {
    if (reducedMotion()) return;
    lamp.dataset.beat = "1";
    setTimeout(() => {
      lamp.dataset.beat = "0";
    }, 620);
  }

  // ---- polling ----------------------------------------------------------

  async function poll({ manual = false } = {}) {
    if (state.inflight) return;
    const started = performance.now();
    state.inflight = true;
    try {
      const data = await api("/api/telemetry");
      const ms = Math.round(performance.now() - started);
      state.lastOkAt = Date.now();
      lamp.dataset.link = "up";
      lamp.textContent = "Phone online";
      setStale(false);
      render(alertSlot);
      paint(data || {}, ms);
      paintContact();
      beat();
      pushLog(true, "telemetry ok", ms);
      if (manual) announce(live, "Readings refreshed.");
      fetchVersion();
    } catch (err) {
      const ms = Math.round(performance.now() - started);
      lamp.dataset.link = "down";
      lamp.textContent = err instanceof ApiError && err.offline ? "No answer" : "Error";
      setStale(true);
      uptimeSub.textContent = state.lastOkAt
        ? `frozen at the last reading, taken ${clockTime(new Date(state.lastOkAt))}`
        : "no reading yet";
      pushLog(false, err && err.offline ? "no answer" : `error: ${err.message}`, ms);
      render(
        alertSlot,
        errorState(err, {
          what: "the live readings",
          retryLabel: "Check now",
          onRetry: () => poll({ manual: true }),
        })
      );
      if (manual) announce(live, "Still no answer from the phone.");
    } finally {
      state.inflight = false;
    }
  }

  let versionDone = false;
  async function fetchVersion() {
    if (versionDone) return;
    try {
      const h = await api("/api/health");
      if (h && h.version) {
        apiVersion.textContent = h.version;
        versionDone = true;
      }
    } catch {
      /* the console already says the phone is unreachable */
    }
  }

  function schedule() {
    clearInterval(state.timer);
    if (state.paused) return;
    state.timer = setInterval(() => {
      if (!document.hidden) poll();
    }, TELEMETRY_INTERVAL);
  }

  state.ticker = setInterval(() => {
    paintUptime();
    paintContact();
  }, 1000);

  // ---- controls ---------------------------------------------------------

  const nowBtn = $("#poll-now", root);
  const pauseBtn = $("#poll-pause", root);

  nowBtn.appendChild(icon(ICONS.refresh));
  nowBtn.appendChild(el("span", { text: "Check now" }));
  nowBtn.addEventListener("click", () => poll({ manual: true }));

  const pauseIcon = icon(ICONS.pause);
  const pauseText = el("span", { text: "Pause polling" });
  pauseBtn.append(pauseIcon, pauseText);
  pauseBtn.addEventListener("click", () => {
    state.paused = !state.paused;
    pauseBtn.setAttribute("aria-pressed", String(state.paused));
    pauseText.textContent = state.paused ? "Resume polling" : "Pause polling";
    if (state.paused) {
      clearInterval(state.timer);
      uptimeSub.textContent = "paused, to leave the phone alone";
      announce(live, "Polling paused. The phone is left alone until you resume.");
    } else {
      uptimeSub.textContent = "since the Flask process last started, not since the phone booted";
      schedule();
      poll({ manual: true });
      announce(live, "Polling resumed.");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !state.paused) poll();
  });

  poll();
  schedule();

  return { poll };
}
