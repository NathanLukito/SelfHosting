// Formatting for values that come off the phone, and for dates.

/** 184021 -> "2d 03:07:01". Null-safe. */
export function uptime(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = String(Math.floor((s % 86400) / 3600)).padStart(2, "0");
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const sec = String(s % 60).padStart(2, "0");
  return d > 0 ? `${d}d ${h}:${m}:${sec}` : `${h}:${m}:${sec}`;
}

/** A plain-words version of the same duration, for screen readers. */
export function uptimeWords(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "unknown";
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const bits = [];
  if (d) bits.push(`${d} day${d === 1 ? "" : "s"}`);
  if (h) bits.push(`${h} hour${h === 1 ? "" : "s"}`);
  if (m || !bits.length) bits.push(`${m} minute${m === 1 ? "" : "s"}`);
  return bits.join(", ");
}

/** Decimal (SI) bytes, the way storage is sold. */
export function bytes(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  const units = ["B", "kB", "MB", "GB", "TB"];
  let i = 0;
  let v = Math.max(0, n);
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
  const digits = v >= 100 || i === 0 ? 0 : 1;
  return `${v.toFixed(digits)} ${units[i]}`;
}

export function count(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return n.toLocaleString("en-GB");
}

export function clockTime(date = new Date()) {
  return date.toLocaleTimeString("en-GB", { hour12: false });
}

/** "20 Dec 2026" */
export function longDate(iso) {
  const d = parseDate(iso);
  if (!d) return null;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** "4 days ago" / "in 2 months" */
export function relative(iso, now = Date.now()) {
  const d = parseDate(iso);
  if (!d) return null;
  const diff = (d.getTime() - now) / 1000;
  const abs = Math.abs(diff);
  const steps = [
    [60, "second", 1],
    [3600, "minute", 60],
    [86400, "hour", 3600],
    [604800, "day", 86400],
    [2629800, "week", 604800],
    [31557600, "month", 2629800],
    [Infinity, "year", 31557600],
  ];
  const rtf = new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" });
  for (const [limit, unit, div] of steps) {
    if (abs < limit) return rtf.format(Math.round(diff / div), unit);
  }
  return null;
}

export function parseDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "2026-03" -> "March 2026" */
export function monthLabel(key, { short = false } = {}) {
  const [y, m] = String(key).split("-").map(Number);
  if (!y || !m) return String(key);
  const d = new Date(Date.UTC(y, m - 1, 1));
  return d.toLocaleDateString("en-GB", {
    month: short ? "short" : "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function monthKey(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}
