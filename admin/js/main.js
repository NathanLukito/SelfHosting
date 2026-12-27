// Admin shell: sign-in, routing, theme, and wiring the three views together.

import { api, ApiError, setToken, getToken } from "../../shared/api.js";
import { el, clear, icon, toast, confirmDialog, qs } from "./dom.js";
import { mountPostList, mountComments, findCached, upsertCached } from "./posts.js";
import { createEditor } from "./editor.js";
import { healthIndicator } from "./health.js";
import "../../js/pwa.js";

const views = {
  boot: qs("#view-boot"),
  login: qs("#view-login"),
  posts: qs("#view-posts"),
  comments: qs("#view-comments"),
  editor: qs("#view-editor"),
};

let editor = null;
let list = null;
let comments = null;
let signedIn = false;

/* ------------------------------------------------------------------ */
/* Build stamp                                                          */
/* ------------------------------------------------------------------ */

/**
 * Shows which build the browser is actually running, in the top bar.
 *
 * "Is the new version live?" is otherwise unanswerable from the device that
 * matters - the one with the stale cache. This reads build.json past both
 * the service worker and the HTTP cache, so it reports what was deployed,
 * and compares it with the build this page was loaded from.
 */
async function showBuild() {
  const slot = qs("#build-stamp");
  if (!slot) return;
  try {
    const res = await fetch("../build.json", { cache: "reload" });
    if (!res.ok) return;
    const b = await res.json();
    slot.textContent = "build " + (b.commit || "?");
    slot.title = "Deployed " + (b.built || "unknown") + " · commit " + (b.commit || "?");
  } catch {
    /* offline: the stamp simply stays blank */
  }
}

/* ------------------------------------------------------------------ */
/* Theme                                                                */
/* ------------------------------------------------------------------ */

const THEME_KEY = "sh_theme";
const THEME_ORDER = ["system", "light", "dark"];

function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", mode);
  const btn = qs("#theme-btn");
  const glyph = qs("#theme-glyph");
  if (glyph) glyph.innerHTML = icon(mode === "light" ? "sun" : mode === "dark" ? "moon" : "auto");
  if (btn) {
    const label = { system: "Theme: following the device", light: "Theme: light", dark: "Theme: dark" }[mode];
    btn.setAttribute("aria-label", label);
    btn.title = label;
  }
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    /* fine */
  }
}

function initTheme() {
  let mode = "system";
  try {
    mode = localStorage.getItem(THEME_KEY) || "system";
  } catch {
    /* fine */
  }
  if (!THEME_ORDER.includes(mode)) mode = "system";
  applyTheme(mode);
  const btn = qs("#theme-btn");
  if (btn) {
    btn.addEventListener("click", () => {
      let current = "system";
      try {
        current = localStorage.getItem(THEME_KEY) || "system";
      } catch {
        /* fine */
      }
      const next = THEME_ORDER[(THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length];
      applyTheme(next);
    });
  }
}

/* ------------------------------------------------------------------ */
/* View switching                                                       */
/* ------------------------------------------------------------------ */

function show(name) {
  for (const [k, node] of Object.entries(views)) {
    if (node) node.hidden = k !== name;
  }
  const topbar = qs("#topbar");
  if (topbar) topbar.hidden = !signedIn || name === "login" || name === "boot";
  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.setAttribute("aria-current", a.dataset.nav === name ? "page" : "false");
  });
  syncStickyOffsets();
}

/**
 * The top bar is one row on a laptop and two on a phone, and the editor's own
 * bar has to stick underneath it rather than behind it. Measure both and let
 * the CSS position itself off the result.
 */
export function syncStickyOffsets() {
  requestAnimationFrame(() => {
    const topbar = qs("#topbar");
    const bar = document.querySelector(".editor__bar");
    const root = document.documentElement;
    root.style.setProperty("--topbar-h", (topbar && !topbar.hidden ? topbar.offsetHeight : 0) + "px");
    root.style.setProperty("--editorbar-h", (bar ? bar.offsetHeight : 0) + "px");
  });
}

/* ------------------------------------------------------------------ */
/* Routing                                                              */
/* ------------------------------------------------------------------ */

let currentHash = location.hash || "#/posts";

function parseRoute() {
  const raw = (location.hash || "#/posts").replace(/^#\/?/, "");
  const parts = raw.split("/").filter(Boolean);
  if (!parts.length) return { name: "posts" };
  if (parts[0] === "comments") return { name: "comments" };
  if (parts[0] === "post" && parts[1]) return { name: "editor", id: parts[1] };
  return { name: "posts" };
}

async function route() {
  if (!signedIn) {
    show("login");
    return;
  }
  const r = parseRoute();

  // Leaving the editor with work that never reached the phone.
  if (editor && r.name !== "editor" && editor.dirty) {
    const ok = await confirmDialog({
      title: "Leave with unsaved changes?",
      body: "The last change has not reached the phone. It stays on this device, but it is safer to wait for “Saved”.",
      confirmLabel: "Leave anyway",
      cancelLabel: "Stay here",
      tone: "primary",
    });
    if (!ok) {
      location.hash = currentHash;
      return;
    }
  }

  if (editor && r.name !== "editor") {
    editor.destroy();
    editor = null;
  }

  currentHash = location.hash || "#/posts";

  if (r.name === "comments") {
    show("comments");
    comments.load();
    return;
  }
  if (r.name === "editor") {
    show("editor");
    await openEditor(r.id);
    return;
  }
  show("posts");
  list.load();
}

/* ------------------------------------------------------------------ */
/* Editor plumbing                                                      */
/* ------------------------------------------------------------------ */

const editorRoot = qs("#editor-root");

function editorMessage(nodes) {
  clear(editorRoot);
  editorRoot.append(el("div.wrap", {}, [el("div.state", {}, nodes)]));
}

/** docs/API.md fetches a post by slug, so an id needs a lookup first. */
async function fetchPostById(id) {
  let summary = findCached(id);
  if (!summary) {
    const res = await api("/api/posts?status=all&limit=50", { auth: true });
    (res && res.items ? res.items : []).forEach(upsertCached);
    summary = findCached(id);
  }
  if (!summary || !summary.slug) {
    const e = new ApiError("That post is not in your list any more.", { status: 404, code: "not_found" });
    throw e;
  }
  return api(`/api/posts/${encodeURIComponent(summary.slug)}`, { auth: true });
}

async function openEditor(id) {
  clear(editorRoot);
  editorRoot.append(el("div.wrap", {}, [el("p.state.state--loading", { text: "Opening the post…" })]));
  try {
    const post = await fetchPostById(id);
    editor = createEditor({
      root: editorRoot,
      onExit: () => {
        location.hash = "#/posts";
      },
      onPostChanged: (p) => upsertCached(p),
    });
    editor.mount(post);
    syncStickyOffsets();
  } catch (err) {
    const offline = err instanceof ApiError && err.offline;
    editorMessage([
      el("p.state__h", { text: offline ? "The phone is not answering." : err.message || "The post did not open." }),
      el("p.state__p", {
        text: offline
          ? "Nothing is lost. Open the post again when the phone is back and any changes kept on this device are offered back to you."
          : "",
      }),
      el("button.btn", {
        type: "button",
        text: "Back to the post list",
        onClick: () => {
          location.hash = "#/posts";
        },
      }),
    ]);
  }
}

async function createPost() {
  const btn = qs("#new-post-btn");
  if (btn) btn.disabled = true;
  try {
    const post = await api("/api/posts", { method: "POST", body: { title: "Untitled post" }, auth: true });
    upsertCached(post);
    location.hash = "#/post/" + post.id;
  } catch (err) {
    const offline = err instanceof ApiError && err.offline;
    toast(
      offline
        ? "A new post needs the phone awake — it is where drafts live. Try again when it answers."
        : err.message || "The draft could not be created.",
      { tone: "error", timeout: 8000 },
    );
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Sign in                                                              */
/* ------------------------------------------------------------------ */

function wireLogin() {
  const form = qs("#login-form");
  const errorNode = qs("#login-error");
  const submit = qs("#login-submit");

  const fail = (message) => {
    errorNode.textContent = message;
    errorNode.hidden = false;
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errorNode.hidden = true;
    const username = qs("#login-user").value.trim();
    const password = qs("#login-pass").value;
    if (!username || !password) {
      fail("Fill in both the username and the password.");
      return;
    }
    submit.disabled = true;
    submit.textContent = "Signing in…";
    try {
      const res = await api("/api/auth/login", { method: "POST", body: { username, password } });
      setToken(res && res.token);
      qs("#login-pass").value = "";
      signedIn = true;
      await startApp();
    } catch (err) {
      // Never say whether the username exists — same sentence either way.
      if (err instanceof ApiError && err.offline) {
        fail("The phone is not answering, so the sign-in could not be checked. Check that it is awake and on the network, then try again.");
      } else if (err.status === 401 || err.status === 403 || err.status === 422) {
        fail("That username and password do not match. Try again.");
      } else if (err.status === 429) {
        // api.js now surfaces Retry-After, so quote the real wait. The
        // server's own sentence is the fallback when the header is absent.
        const mins = err.retryAfter ? Math.ceil(err.retryAfter / 60) : null;
        fail(
          mins
            ? `Too many sign-in attempts. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`
            : err.message || "Too many sign-in attempts. Wait fifteen minutes and try once more.",
        );
      } else if (err.status === 503) {
        fail(
          err.message ||
            "The phone is running but its configuration is incomplete, so it cannot check a sign-in yet.",
        );
      } else {
        fail(err.message || "The sign-in failed.");
      }
    } finally {
      submit.disabled = false;
      submit.textContent = "Sign in";
    }
  });
}

function wireSignOut() {
  const btn = qs("#signout-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (editor && editor.dirty) {
      const ok = await confirmDialog({
        title: "Sign out with unsaved changes?",
        body: "The last change has not reached the phone.",
        confirmLabel: "Sign out",
        cancelLabel: "Stay signed in",
        tone: "primary",
      });
      if (!ok) return;
    }
    setToken(null);
    signedIn = false;
    if (editor) {
      editor.destroy();
      editor = null;
    }
    show("login");
    qs("#login-user").focus();
  });
}

/* ------------------------------------------------------------------ */
/* Boot                                                                 */
/* ------------------------------------------------------------------ */

async function startApp() {
  if (!list) {
    list = mountPostList({
      host: qs("#posts-body"),
      countNode: qs("#posts-count"),
      filterButtons: Array.from(document.querySelectorAll(".filter")),
      onEdit: (post) => {
        upsertCached(post);
        location.hash = "#/post/" + post.id;
      },
      onNew: createPost,
    });
    comments = mountComments({ host: qs("#comments-body"), refreshButton: qs("#comments-refresh") });
    const newBtn = qs("#new-post-btn");
    if (newBtn) newBtn.addEventListener("click", createPost);
  }
  if (!location.hash || location.hash === "#" || location.hash === "#/") location.hash = "#/posts";
  await route();
}

async function boot() {
  initTheme();
  showBuild();
  wireLogin();
  wireSignOut();

  const loginHealth = qs("#login-health");
  if (loginHealth) loginHealth.append(healthIndicator());
  const topHealth = qs("#topbar-health");
  if (topHealth) topHealth.append(healthIndicator());

  window.addEventListener("hashchange", route);
  window.addEventListener("resize", syncStickyOffsets);

  window.addEventListener("beforeunload", (e) => {
    if (editor && editor.dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  if (!getToken()) {
    show("login");
    return;
  }

  show("boot");
  try {
    await api("/api/auth/me", { auth: true });
    signedIn = true;
    await startApp();
  } catch (err) {
    if (err instanceof ApiError && err.offline) {
      // A valid token plus an unreachable phone is not a sign-in problem.
      signedIn = true;
      await startApp();
      toast("The phone is not answering yet. You are signed in; lists will fill once it is back.", {
        tone: "error",
        timeout: 7000,
      });
      return;
    }
    setToken(null);
    show("login");
    const errorNode = qs("#login-error");
    errorNode.textContent = "Your sign-in expired. Sign in again.";
    errorNode.hidden = false;
  }
}

boot();
