// Small DOM helpers for the admin panel. No framework, no build step.
// Everything that renders untrusted text goes through `esc` or textContent.

const ENT = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escape a value for interpolation into trusted markup. */
export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ENT[c]);
}

/**
 * el("button.btn", { type: "button", onClick }, ["Label"])
 * Tag may carry .class and #id shorthands. Children may be nodes or strings
 * (strings always become text nodes, never markup).
 */
export function el(spec, props = null, children = null) {
  const match = /^([a-zA-Z0-9-]*)(.*)$/.exec(spec) || [];
  const tag = match[1] || "div";
  const rest = match[2] || "";
  const node = document.createElement(tag);
  for (const token of rest.match(/[.#][^.#]+/g) || []) {
    if (token[0] === ".") node.classList.add(token.slice(1));
    else node.id = token.slice(1);
  }
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") node.className += (node.className ? " " : "") + v;
      else if (k === "text") node.textContent = v;
      else if (k === "html") node.innerHTML = v; // trusted markup only (icons)
      else if (k === "dataset") Object.assign(node.dataset, v);
      else if (k === "style") Object.assign(node.style, v);
      else if (k.startsWith("on") && typeof v === "function")
        node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "html" + "For") node.htmlFor = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
  }
  append(node, children);
  return node;
}

export function append(parent, children) {
  if (children === null || children === undefined || children === false) return parent;
  if (Array.isArray(children)) {
    for (const c of children) append(parent, c);
    return parent;
  }
  parent.append(children instanceof Node ? children : document.createTextNode(String(children)));
  return parent;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function qs(sel, root = document) {
  return root.querySelector(sel);
}

/* ---------------------------------------------------------------- icons */
/* 20px line icons, authored here, so innerHTML is safe for these strings. */
const PATHS = {
  up: '<path d="M10 16V5M5 10l5-5 5 5"/>',
  down: '<path d="M10 4v11M15 10l-5 5-5-5"/>',
  copy: '<rect x="7" y="7" width="9" height="9" rx="1.5"/><path d="M13 4.5H5.5A1.5 1.5 0 0 0 4 6v7.5"/>',
  trash: '<path d="M4 6h12M8 6V4.5h4V6M6.5 6l.7 9.2A1 1 0 0 0 8.2 16h3.6a1 1 0 0 0 1-.8L13.5 6"/>',
  plus: '<path d="M10 4.5v11M4.5 10h11"/>',
  grip: '<circle cx="7.5" cy="5" r="1.1"/><circle cx="12.5" cy="5" r="1.1"/><circle cx="7.5" cy="10" r="1.1"/><circle cx="12.5" cy="10" r="1.1"/><circle cx="7.5" cy="15" r="1.1"/><circle cx="12.5" cy="15" r="1.1"/>',
  eye: '<path d="M1.8 10S4.8 4.8 10 4.8 18.2 10 18.2 10 15.2 15.2 10 15.2 1.8 10 1.8 10Z"/><circle cx="10" cy="10" r="2.3"/>',
  pencil: '<path d="M13.2 3.9l2.9 2.9M4 16h3l9-9-3-3-9 9v3Z"/>',
  back: '<path d="M16 10H4M9 5l-5 5 5 5"/>',
  x: '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>',
  check: '<path d="M4.5 10.5l3.5 3.5 7.5-8"/>',
  sun: '<circle cx="10" cy="10" r="3.4"/><path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.5 4.5l1.4 1.4M14.1 14.1l1.4 1.4M15.5 4.5l-1.4 1.4M5.9 14.1l-1.4 1.4"/>',
  moon: '<path d="M15.5 12.3A6.2 6.2 0 0 1 7.7 4.5a6.3 6.3 0 1 0 7.8 7.8Z"/>',
  auto: '<circle cx="10" cy="10" r="6.5"/><path d="M10 3.5a6.5 6.5 0 0 1 0 13Z" fill="currentColor" stroke="none"/>',
  image: '<rect x="3" y="4.5" width="14" height="11" rx="1.5"/><circle cx="7.3" cy="8.3" r="1.2"/><path d="M3.6 13.4 7.5 10l3 2.6L13 10.3l3.4 3.1"/>',
  warn: '<path d="M10 3.6 2.8 16h14.4L10 3.6Z"/><path d="M10 8.2v3.4M10 13.8v.1"/>',
  link: '<path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.1-2.1a3 3 0 0 0-4.2-4.2l-.9.9"/><path d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.1 2.1a3 3 0 1 0 4.2 4.2l.9-.9"/>',
  play: '<path d="M7.5 5.5v9l7-4.5-7-4.5Z"/>',
  left: '<path d="M12 5l-5 5 5 5"/>',
  right: '<path d="M8 5l5 5-5 5"/>',
};

export function icon(name) {
  const d = PATHS[name] || "";
  return (
    '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
    'focusable="false">' +
    d +
    "</svg>"
  );
}

/** A 44px square icon button with an accessible name. */
export function iconBtn(name, label, onClick, extra = {}) {
  return el("button.icon-btn", {
    type: "button",
    "aria-label": label,
    title: label,
    html: icon(name),
    onClick,
    ...extra,
  });
}

/* ---------------------------------------------------------------- toasts */
export function toast(message, { tone = "info", timeout = 4600 } = {}) {
  const host = document.getElementById("toasts");
  if (!host) return null;
  const node = el("div.toast.toast--" + tone, {}, [el("span", { text: message })]);
  node.append(
    el("button.toast__x", {
      type: "button",
      "aria-label": "Dismiss",
      html: icon("x"),
      onClick: () => node.remove(),
    }),
  );
  host.append(node);
  if (timeout) setTimeout(() => node.remove(), timeout);
  return node;
}

/* ------------------------------------------------------------- confirm */
/** Promise-based confirm built on <dialog>, so focus is trapped natively. */
export function confirmDialog({
  title,
  body = null,
  confirmLabel = "Confirm",
  cancelLabel = "Keep it",
  tone = "danger",
  list = null,
}) {
  return new Promise((resolve) => {
    const dlg = el("dialog.sheet.sheet--confirm");
    const inner = [el("h2.sheet__h", { text: title })];
    if (body) inner.push(el("p.sheet__body", { text: body }));
    if (list && list.length) {
      inner.push(el("ul.sheet__list", {}, list.map((t) => el("li", { text: t }))));
    }
    inner.push(
      el("div.sheet__actions", {}, [
        el("button.btn", { type: "submit", value: "cancel", text: cancelLabel }),
        el("button.btn.btn--" + (tone === "danger" ? "danger" : "primary"), {
          type: "submit",
          value: "ok",
          text: confirmLabel,
        }),
      ]),
    );
    dlg.append(el("form", { method: "dialog" }, inner));
    document.body.append(dlg);
    dlg.addEventListener("close", () => {
      const ok = dlg.returnValue === "ok";
      dlg.remove();
      resolve(ok);
    });
    dlg.showModal();
  });
}

/* ------------------------------------------------------------- formatting */
export function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function fmtDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

/** Stable key for client-side block identity. Never sent to the server. */
let seq = 0;
export function uid(prefix = "k") {
  seq += 1;
  return prefix + Date.now().toString(36) + seq.toString(36);
}

export function debounce(fn, ms) {
  let t = 0;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  wrapped.flush = (...args) => {
    clearTimeout(t);
    fn(...args);
  };
  return wrapped;
}

/** Field with a label, optional hint and a consistent id. */
export function field(labelText, control, { hint = null } = {}) {
  if (!control.id) control.id = uid("f");
  const nodes = [el("label.field__label", { for: control.id, text: labelText }), control];
  if (hint) nodes.push(el("p.field__hint", { text: hint }));
  return el("div.field", {}, nodes);
}

/** Segmented radio control. options: [{value, label}] */
export function segmented(name, options, value, onPick) {
  const group = el("div.seg", { role: "radiogroup", "aria-label": name });
  options.forEach((opt) => {
    const b = el("button.seg__btn", {
      type: "button",
      role: "radio",
      text: opt.label,
      "aria-checked": String(opt.value === value),
      onClick: () => {
        group.querySelectorAll(".seg__btn").forEach((n) => n.setAttribute("aria-checked", "false"));
        b.setAttribute("aria-checked", "true");
        onPick(opt.value);
      },
    });
    group.append(b);
  });
  return group;
}
