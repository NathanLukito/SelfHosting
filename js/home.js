// index.html - the blog index. Posts, nothing else.
// The server console and the posting chart live on dashboard.html.

import { api } from "../shared/api.js";
import { $, el, render, icon, ICONS, announce } from "./lib/dom.js";
import { longDate, relative, count } from "./lib/format.js";
import { errorState, emptyState, workingState } from "./lib/states.js";
import { applyStoredTheme, mountThemeToggle } from "./lib/theme.js";
import "./pwa.js";

applyStoredTheme();
mountThemeToggle($("#theme-slot"));

const live = $("#feed-live");
const rig = $("#rig");
const trendSlot = $("#feed-trending");
const recentSlot = $("#feed-recent");
const recentNote = $("#recent-note");
const trendNote = $("#trend-note");

const state = { tag: null, tags: [], recent: [], trending: [], loading: false };

const href = (slug) => `post.html?slug=${encodeURIComponent(slug)}`;

function metaRow(post) {
  const bits = [];
  if (Number.isFinite(post.reading_minutes)) {
    bits.push(el("span", {}, icon(ICONS.clock), `${post.reading_minutes} min read`));
  }
  if (Number.isFinite(post.heart_count)) {
    bits.push(
      el(
        "span",
        {},
        icon(ICONS.heart),
        `${count(post.heart_count)}`,
        el("span.vh", { text: post.heart_count === 1 ? " heart" : " hearts" })
      )
    );
  }
  if (Number.isFinite(post.comment_count)) {
    bits.push(
      el(
        "span",
        {},
        icon(ICONS.speech),
        `${count(post.comment_count)}`,
        el("span.vh", { text: post.comment_count === 1 ? " comment" : " comments" })
      )
    );
  }
  return bits.length ? el("div.meta", {}, bits) : null;
}

function trendingItem(post) {
  return el(
    "li",
    {},
    el(
      "a.rank__a",
      { href: href(post.slug) },
      el(
        "div",
        {},
        el("h3", { text: post.title || "Untitled" }),
        post.summary ? el("p.sum", { text: post.summary }) : null,
        metaRow(post)
      )
    )
  );
}

function recentItem(post) {
  const when = post.published_at;
  return el(
    "li",
    {},
    when
      ? el("time.rail__date", {
          datetime: when,
          title: longDate(when) || "",
          text: relative(when) || longDate(when) || "",
        })
      : null,
    el("h3", {}, el("a", { href: href(post.slug), text: post.title || "Untitled" })),
    post.summary ? el("p.sum", { text: post.summary }) : null,
    metaRow(post),
    post.tags && post.tags.length
      ? el("div.tagline", {}, post.tags.slice(0, 4).map((t) => el("span", { text: t })))
      : null
  );
}

// ---- the filter row ----------------------------------------------------

function drawRig() {
  const kids = [el("span.rig__k", { text: "Filter" })];

  const allChip = el("button.chip", {
    type: "button",
    text: "Everything",
    "aria-pressed": String(state.tag === null),
  });
  allChip.addEventListener("click", () => setTag(null));
  kids.push(allChip);

  for (const tag of state.tags) {
    const chip = el("button.chip", {
      type: "button",
      text: tag,
      "aria-pressed": String(state.tag === tag),
    });
    chip.addEventListener("click", () => setTag(state.tag === tag ? null : tag));
    kids.push(chip);
  }

  render(rig, kids);
}

function setTag(tag) {
  if (state.tag === tag) return;
  state.tag = tag;
  drawRig();
  load();
  announce(live, tag ? `Filtered to posts tagged ${tag}.` : "Showing every post.");
}

// ---- feeds -------------------------------------------------------------

function clearFiltersButton() {
  const btn = el("button.btn", { type: "button", text: "Clear filters" });
  btn.addEventListener("click", () => setTag(null));
  return btn;
}

function drawFeeds() {
  const { recent, trending } = state;

  recentNote.textContent = recent.length ? `${recent.length} shown` : "";
  trendNote.textContent = trending.length ? "Most hearted and read" : "";

  if (recent.length) {
    render(recentSlot, el("ul.rail", {}, recent.map(recentItem)));
  } else {
    render(
      recentSlot,
      emptyState(
        state.tag ? "Nothing matches that filter" : "No posts yet",
        state.tag
          ? "Widen the filter and the posts come back."
          : "The first post will show up here the moment it is published.",
        state.tag ? clearFiltersButton() : null
      )
    );
  }

  if (trending.length) {
    render(trendSlot, el("ol.rank", {}, trending.slice(0, 5).map(trendingItem)));
  } else {
    render(
      trendSlot,
      emptyState("Nothing trending", "Trending needs a few reads and hearts first.", null)
    );
  }
}

// ---- loading -----------------------------------------------------------

function query(sort, limit) {
  const p = new URLSearchParams({ sort, limit: String(limit) });
  if (state.tag) p.set("tag", state.tag);
  return `/api/posts?${p.toString()}`;
}

async function load() {
  if (state.loading) return;
  state.loading = true;

  if (state.recent.length === 0) {
    render(recentSlot, workingState("Loading posts"));
    render(trendSlot, workingState("Working out what is trending"));
  }

  try {
    const [recent, trending] = await Promise.all([
      api(query("new", 50)),
      api(query("trending", 10)),
    ]);
    state.recent = (recent && recent.items) || [];
    state.trending = (trending && trending.items) || [];

    // The tag list is derived once, from the unfiltered load, so filtering
    // never shrinks the set of tags you can switch to.
    if (!state.tag && !state.tags.length) {
      const seen = new Set();
      for (const p of state.recent) for (const t of p.tags || []) seen.add(t);
      state.tags = Array.from(seen).sort().slice(0, 12);
      drawRig();
    }

    drawFeeds();
  } catch (err) {
    const retry = () => load();
    render(recentSlot, errorState(err, { what: "the posts", onRetry: retry }));
    render(trendSlot, errorState(err, { what: "the trending list", onRetry: retry }));
  } finally {
    state.loading = false;
  }
}

drawRig();
load();
