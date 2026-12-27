// index.html - the magazine front page: a featured lead, then the feed.
// The server console lives on dashboard.html; nothing about the hosting
// shows up here.

import { api } from "../shared/api.js";
import { $, el, render, announce } from "./lib/dom.js";
import { longDate, relative } from "./lib/format.js";
import { errorState, emptyState, workingState } from "./lib/states.js";
import { applyStoredTheme, mountThemeToggle } from "./lib/theme.js";
import { mediaSrc } from "./lib/blocks.js";
import "./pwa.js";
import { mountSignup } from "./lib/signup.js";
import { revealOnScroll } from "./lib/motion.js";

const AUTHOR = "Ren Hong";

applyStoredTheme();
mountThemeToggle($("#theme-slot"));

const leadSlot = $("#lead");
const feedSlot = $("#feed");
const feedNote = $("#feed-note");
const filterSlot = $("#filters");
const live = $("#feed-live");

const state = { tag: null, q: "", tags: [], posts: [], loading: false };

const href = (slug) => `post.html?slug=${encodeURIComponent(slug)}`;

// ---- shared pieces -----------------------------------------------------

function byline(post, { withAuthor = true } = {}) {
  const bits = [];
  if (withAuthor) bits.push(el("span.byline__who", { text: AUTHOR }));
  if (post.published_at) {
    bits.push(
      el("time", {
        datetime: post.published_at,
        title: longDate(post.published_at) || "",
        text: longDate(post.published_at) || relative(post.published_at) || "",
      })
    );
  }
  if (Number.isFinite(post.reading_minutes)) {
    bits.push(el("span", { text: `${post.reading_minutes} min read` }));
  }
  return el("div.byline", {}, bits);
}

/** The cover, or nothing. An empty tile is worse than no tile: it reads as a
 *  broken image and it puts a grey box on a page built to avoid boxes. */
function cover(post, className) {
  const src = post.cover_url ? mediaSrc(post.cover_url) : null;
  if (!src) return null;
  return el(
    `div.${className}`,
    {},
    el("img", { src, alt: "", loading: "lazy", decoding: "async" })
  );
}

// ---- the lead ----------------------------------------------------------

function drawLead(post) {
  if (!post) {
    render(leadSlot, el("h1.vh", { text: "Featured" }));
    return;
  }
  render(leadSlot, [
    el("h1.vh", { text: "Featured" }),
    el(
      "div.lead",
      {},
      el(
        "div",
        {},
        el("p.lead__kicker", { text: "Latest" }),
        el(
          "h2.lead__title",
          {},
          el("a", { href: href(post.slug), text: post.title || "Untitled" })
        ),
        post.summary ? el("p.lead__excerpt", { text: post.summary }) : null,
        byline(post)
      ),
      cover(post, "lead__media")
    ),
  ]);
}

// ---- the feed ----------------------------------------------------------

function entry(post) {
  const media = cover(post, "entry__media");
  const a = el(
    media ? "a.entry" : "a.entry.entry--text",
    { href: href(post.slug) },
    el(
      "div",
      {},
      post.tags && post.tags.length
        ? el(
            "div.entry__tags",
            {},
            post.tags.slice(0, 3).map((t) => el("span.entry__tag", { text: t }))
          )
        : null,
      el("h3.entry__title", {}, el("span", { text: post.title || "Untitled" })),
      post.summary ? el("p.entry__excerpt", { text: post.summary }) : null,
      byline(post, { withAuthor: false })
    ),
    media
  );
  return el("li", {}, a);
}

function matches(post) {
  if (state.tag && !(post.tags || []).includes(state.tag)) return false;
  if (!state.q) return true;
  const hay = [post.title, post.summary, ...(post.tags || [])].join(" ").toLowerCase();
  return hay.includes(state.q);
}

function drawFilters() {
  const kids = [];
  const all = el("button.filter", {
    type: "button",
    text: "All",
    "aria-pressed": String(state.tag === null),
  });
  all.addEventListener("click", () => setTag(null));
  kids.push(all);
  for (const tag of state.tags) {
    const b = el("button.filter", {
      type: "button",
      text: tag,
      "aria-pressed": String(state.tag === tag),
    });
    b.addEventListener("click", () => setTag(state.tag === tag ? null : tag));
    kids.push(b);
  }
  render(filterSlot, kids);
}

function setTag(tag) {
  state.tag = tag;
  drawFilters();
  drawFeed();
  announce(live, tag ? `Showing posts tagged ${tag}.` : "Showing every post.");
}

function drawFeed() {
  const shown = state.posts.filter(matches);
  const lead = !state.tag && !state.q ? state.posts[0] : null;
  const rest = lead ? shown.slice(1) : shown;

  drawLead(lead);

  feedNote.textContent = rest.length
    ? `${rest.length} ${rest.length === 1 ? "post" : "posts"}`
    : "";

  const countEl = $("#search-count");
  if (countEl) {
    countEl.textContent = state.q
      ? `${shown.length} ${shown.length === 1 ? "match" : "matches"}`
      : "";
  }

  if (rest.length) {
    render(feedSlot, el("ul.feed", {}, rest.map(entry)));
    revealOnScroll(feedSlot.querySelectorAll(".feed > li"));
    return;
  }

  const filtered = state.tag || state.q;
  const clear = el("button.btn", { type: "button", text: "Clear filters" });
  clear.addEventListener("click", () => {
    state.q = "";
    const f = $("#search-field");
    if (f) f.value = "";
    setTag(null);
  });
  render(
    feedSlot,
    emptyState(
      filtered ? "Nothing matches" : "No posts yet",
      filtered
        ? "Try a broader search or a different tag."
        : "The first post appears here the moment it is published.",
      filtered ? clear : null
    )
  );
}

// ---- loading -----------------------------------------------------------

async function load() {
  if (state.loading) return;
  state.loading = true;
  if (!state.posts.length) render(feedSlot, workingState("Loading posts"));

  try {
    const res = await api("/api/posts?sort=new&limit=50");
    state.posts = (res && res.items) || [];
    const seen = new Set();
    for (const p of state.posts) for (const t of p.tags || []) seen.add(t);
    state.tags = Array.from(seen).sort().slice(0, 10);
    drawFilters();
    drawFeed();
  } catch (err) {
    drawLead(null);
    render(feedSlot, errorState(err, { what: "the posts", onRetry: load }));
  } finally {
    state.loading = false;
  }
}

// ---- search ------------------------------------------------------------

const searchBtn = $("#search-btn");
const searchBox = $("#search");
const searchField = $("#search-field");

searchBtn?.addEventListener("click", () => {
  const open = searchBox.classList.toggle("is-open");
  searchBtn.setAttribute("aria-expanded", String(open));
  if (open) searchField.focus();
  else {
    state.q = "";
    searchField.value = "";
    drawFeed();
  }
});

searchField?.addEventListener("input", () => {
  state.q = searchField.value.trim().toLowerCase();
  drawFeed();
});

searchField?.addEventListener("keydown", (e) => {
  if (e.key === "Escape") searchBtn.click();
});

// ---- the masthead rule, only once the page has moved -------------------

const masthead = $("#masthead");
const onScroll = () => masthead.classList.toggle("is-stuck", window.scrollY > 8);
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

// ---- newsletter --------------------------------------------------------

mountSignup($("#signup-form"));

const yearEl = $("#year");
if (yearEl) yearEl.textContent = String(new Date().getFullYear());

load();
