// Theme switch. The tokens already ship both modes; this only records a
// deliberate override on <html data-theme>, so the OS setting stays the default.

import { el, icon, ICONS } from "./dom.js";

const KEY = "sh_theme";

function stored() {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

function systemIsDark() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyStoredTheme() {
  const v = stored();
  if (v) document.documentElement.setAttribute("data-theme", v);
}

function current() {
  return document.documentElement.getAttribute("data-theme") || (systemIsDark() ? "dark" : "light");
}

/** Mounts the switch into `slot`. */
export function mountThemeToggle(slot) {
  if (!slot) return;

  const btn = el(
    "button.theme",
    { type: "button", "aria-live": "off" },
    icon(ICONS.sun, {}),
    icon(ICONS.moon, {}),
    el("span.vh", { text: "Theme" })
  );
  btn.querySelectorAll(".icon")[0].classList.add("icon-light");
  btn.querySelectorAll(".icon")[1].classList.add("icon-dark");

  const sync = () => {
    const next = current() === "dark" ? "light" : "dark";
    btn.setAttribute("title", `Switch to ${next} mode`);
    btn.setAttribute("aria-label", `Switch to ${next} mode`);
  };

  btn.addEventListener("click", () => {
    const next = current() === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* private mode: the choice lasts for this page only */
    }
    sync();
  });

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", sync);
  sync();
  slot.appendChild(btn);
  return btn;
}
