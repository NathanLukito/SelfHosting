// post.html - the reading view. ?slug=...
// The post is the hero. This file fetches it, renders the block array, and
// mounts the only two things allowed underneath: hearts and comments.

import { api, ApiError } from "../shared/api.js";
import { $, el, render } from "./lib/dom.js";
import { longDate, relative } from "./lib/format.js";
import { errorState, emptyState, workingState } from "./lib/states.js";
import { applyStoredTheme, mountThemeToggle } from "./lib/theme.js";
import { renderBlocks } from "./lib/blocks.js";
import { mountHeart, mountComments } from "./lib/engagement.js";
import "./pwa.js";
import { mountSignup, signupBox } from "./lib/signup.js";
import { readingProgress } from "./lib/motion.js";

applyStoredTheme();
mountThemeToggle($("#theme-slot"));

const head = $("#post-head");
const bodyEl = $("#post-body");
const after = $("#post-after");
const live = $("#post-live");

const slug = new URLSearchParams(location.search).get("slug");

function stateOnly(node) {
  render(head);
  render(after);
  render(bodyEl, node);
}

function missingSlug() {
  const back = el("a.btn", { href: "index.html", text: "Browse the posts" });
  stateOnly(emptyState("No post chosen", "This page needs a post to show. Pick one from the list.", back));
  document.title = "Post not found — Portmanteaus & Ponderings";
}

async function fireView(id) {
  try {
    await api(`/api/posts/${id}/view`, { method: "POST" });
  } catch {
    // A view counter is never worth a visible error.
  }
}

function renderPost(post) {
  document.title = `${post.title || "Untitled"} — Portmanteaus & Ponderings`;
  const desc = document.querySelector('meta[name="description"]');
  if (desc && post.summary) desc.setAttribute("content", post.summary);

  render(
    head,
    el("h1", { text: post.title || "Untitled" }),
    post.summary ? el("p.lede", { text: post.summary }) : null,
    el(
      "div.byline",
      {},
      post.published_at
        ? el("time", {
            datetime: post.published_at,
            text: longDate(post.published_at) || "",
            title: relative(post.published_at) || "",
          })
        : el("span", { text: "Not published yet" }),
      Number.isFinite(post.reading_minutes)
        ? el("span", { text: `${post.reading_minutes} min read` })
        : null
    )
  );

  render(bodyEl);
  const drawn = renderBlocks(bodyEl, post.blocks);
  if (!drawn) {
    render(
      bodyEl,
      emptyState("This post has no body yet", "The title is written. The rest is still being typed.")
    );
  }

  render(after);
  const heartSlot = el("div");
  const talk = el("section.talk");
  // The sign-up sits between the piece and the conversation: readers who
  // finished the article meet it before the comments.
  const { box, form } = signupBox(el);
  render(after, heartSlot, box, talk);
  mountHeart(heartSlot, post, live);
  mountSignup(form);
  mountComments(talk, post, live);

  readingProgress(document.getElementById("main"));

  if (post.id !== undefined && post.id !== null) fireView(post.id);
}

async function load() {
  if (!slug) {
    missingSlug();
    return;
  }

  render(bodyEl, workingState("Fetching the post from the phone"));

  try {
    const post = await api(`/api/posts/${encodeURIComponent(slug)}`);
    if (!post) throw new ApiError("That post came back empty.", { status: 500 });
    renderPost(post);
  } catch (err) {
    const browse = el("a.btn", { href: "index.html", text: "Browse the posts" });
    if (err instanceof ApiError && err.status === 404) {
      stateOnly(
        emptyState(
          "That post is not here",
          "It may have been renamed, or it may still be a draft. The list has everything that is published.",
          browse
        )
      );
      document.title = "Post not found — Portmanteaus & Ponderings";
      return;
    }
    stateOnly(
      errorState(err, {
        what: "this post",
        onRetry: load,
        rest: "Nothing on this page comes from anywhere else, so there is not much to look at until it wakes up.",
      })
    );
    const slot = bodyEl.querySelector(".state");
    if (slot) slot.appendChild(browse);
  }
}

load();
