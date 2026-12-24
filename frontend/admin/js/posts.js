// Post list and comment moderation.

import { api, ApiError } from "../../shared/api.js";
import { el, clear, toast, confirmDialog, fmtDate, fmtDateTime } from "./dom.js";

let cache = [];
let filter = "all";

export function cachedPosts() {
  return cache;
}

export function findCached(id) {
  return cache.find((p) => String(p.id) === String(id)) || null;
}

export function upsertCached(post) {
  const i = cache.findIndex((p) => String(p.id) === String(post.id));
  const summaryShape = {
    id: post.id,
    slug: post.slug,
    title: post.title,
    summary: post.summary,
    tags: post.tags,
    published_at: post.published_at ?? null,
    heart_count: post.heart_count ?? 0,
    comment_count: post.comment_count ?? 0,
    view_count: post.view_count ?? 0,
  };
  if (i === -1) cache.unshift(summaryShape);
  else cache[i] = { ...cache[i], ...summaryShape };
}

/* ------------------------------------------------------------------ */
/* Shared state blocks                                                  */
/* ------------------------------------------------------------------ */

function loading(text) {
  return el("p.state.state--loading", { text });
}

function offlineState(onRetry, what) {
  return el("div.state.state--offline", {}, [
    el("p.state__h", { text: "The phone is not answering." }),
    el("p.state__p", {
      text: "It may be asleep, off the network, or the tunnel may be down. " + what + " will load as soon as it is back.",
    }),
    el("button.btn", { type: "button", text: "Try again", onClick: onRetry }),
  ]);
}

function errorState(message, onRetry) {
  return el("div.state.state--error", {}, [
    el("p.state__h", { text: message }),
    el("button.btn", { type: "button", text: "Try again", onClick: onRetry }),
  ]);
}

function statLine(post) {
  const stat = (n, one, many) =>
    el("span.stat", {}, [
      el("span.stat__n", { text: String(n ?? 0) }),
      el("span.stat__w", { text: (n === 1 ? one : many) }),
    ]);
  return el("div.stats", {}, [
    stat(post.heart_count, "heart", "hearts"),
    stat(post.comment_count, "comment", "comments"),
    stat(post.view_count, "view", "views"),
  ]);
}

/* ------------------------------------------------------------------ */
/* Post list                                                            */
/* ------------------------------------------------------------------ */

export function mountPostList({ host, countNode, onEdit, onNew, filterButtons }) {
  const setFilter = (f) => {
    filter = f;
    filterButtons.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.filter === f)));
    paint();
  };
  filterButtons.forEach((b) => {
    b.addEventListener("click", () => setFilter(b.dataset.filter));
    b.setAttribute("aria-selected", String(b.dataset.filter === filter));
  });

  async function load() {
    clear(host);
    host.append(loading("Asking the phone for your posts…"));
    try {
      const res = await api("/api/posts?status=all&limit=50", { auth: true });
      cache = (res && res.items) || [];
      paint();
    } catch (err) {
      clear(host);
      if (err instanceof ApiError && err.offline) host.append(offlineState(load, "Your posts"));
      else host.append(errorState(err.message || "The post list did not load.", load));
      if (countNode) countNode.textContent = "";
    }
  }

  function paint() {
    clear(host);
    const drafts = cache.filter((p) => !p.published_at);
    const live = cache.filter((p) => p.published_at);
    if (countNode) {
      countNode.textContent =
        cache.length === 0
          ? "Nothing written yet."
          : live.length + (live.length === 1 ? " published post" : " published posts") +
            ", " + drafts.length + (drafts.length === 1 ? " draft" : " drafts");
    }

    const rows = filter === "draft" ? drafts : filter === "published" ? live : cache;

    if (!rows.length) {
      host.append(
        el("div.empty", {}, [
          el("p.empty__h", {
            text:
              filter === "draft"
                ? "No drafts."
                : filter === "published"
                  ? "Nothing published yet."
                  : "No posts yet.",
          }),
          el("p.empty__p", { text: "A post starts as a draft and stays private until you publish it." }),
          el("button.btn.btn--primary", { type: "button", text: "Write a new post", onClick: onNew }),
        ]),
      );
      return;
    }

    const list = el("ul.postlist");
    rows.forEach((post) => list.append(postRow(post)));
    host.append(list);
  }

  function postRow(post) {
    const published = !!post.published_at;
    const titleBtn = el("button.postrow__title", {
      type: "button",
      text: post.title || "Untitled post",
      onClick: () => onEdit(post),
    });

    const actions = el("div.postrow__acts", {}, [
      el("button.btn.btn--small", { type: "button", text: "Edit", onClick: () => onEdit(post) }),
      el("button.btn.btn--small", {
        type: "button",
        text: published ? "Unpublish" : "Publish",
        onClick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            if (published) {
              await api(`/api/posts/${post.id}/unpublish`, { method: "POST", auth: true });
              post.published_at = null;
              toast("Unpublished. It is a draft again.", { tone: "ok" });
            } else {
              const res = await api(`/api/posts/${post.id}/publish`, { method: "POST", auth: true });
              post.published_at = (res && res.published_at) || new Date().toISOString();
              toast("Published.", { tone: "ok" });
            }
            paint();
          } catch (err) {
            btn.disabled = false;
            // 422 names the missing field; publishing is finished in the editor.
            const extra = err.status === 422 ? " Open the post and fill it in." : "";
            toast(
              (err.offline ? "The phone did not answer, so nothing changed." : err.message || "That did not work.") +
                extra,
              { tone: "error", timeout: 8000 },
            );
          }
        },
      }),
      el("button.btn.btn--small.btn--danger", {
        type: "button",
        text: "Delete",
        onClick: async () => {
          const ok = await confirmDialog({
            title: "Delete “" + (post.title || "Untitled post") + "”?",
            body: "It disappears from the blog and its comments are hidden. This is not easy to undo.",
            confirmLabel: "Delete the post",
            cancelLabel: "Keep it",
          });
          if (!ok) return;
          try {
            await api(`/api/posts/${post.id}`, { method: "DELETE", auth: true });
            cache = cache.filter((p) => p.id !== post.id);
            paint();
            toast("Deleted.", { tone: "ok" });
          } catch (err) {
            toast(err.message || "The post could not be deleted.", { tone: "error", timeout: 8000 });
          }
        },
      }),
    ]);

    return el("li.postrow", {}, [
      el("div.postrow__main", {}, [
        el("div.postrow__top", {}, [
          el("span.badge.badge--" + (published ? "live" : "draft"), { text: published ? "Published" : "Draft" }),
          published ? el("span.postrow__date", { text: fmtDate(post.published_at) }) : null,
        ]),
        titleBtn,
        post.summary
          ? el("p.postrow__summary", { text: post.summary })
          : el("p.postrow__summary.postrow__summary--missing", { text: "No summary yet — readers see nothing under the title." }),
        statLine(post),
      ]),
      actions,
    ]);
  }

  return { load, paint, setFilter };
}

/* ------------------------------------------------------------------ */
/* Comment moderation                                                   */
/* ------------------------------------------------------------------ */
//
// DEVIATION, noted for the supervisor: docs/API.md has no "all comments"
// endpoint, only GET /api/posts/:id/comments. This walks the most recent posts
// and merges their comments. For a blog of this size that is a handful of cheap
// requests, but a GET /api/comments?limit= would replace it with one.

const POSTS_TO_SCAN = 20;

export function mountComments({ host, refreshButton }) {
  async function load() {
    clear(host);
    host.append(loading("Collecting recent comments…"));
    try {
      let posts = cache;
      if (!posts.length) {
        const res = await api("/api/posts?status=all&limit=50", { auth: true });
        posts = cache = (res && res.items) || [];
      }
      const published = posts.filter((p) => p.published_at).slice(0, POSTS_TO_SCAN);
      const scan = published.length ? published : posts.slice(0, POSTS_TO_SCAN);

      const results = await Promise.all(
        scan.map(async (p) => {
          try {
            const res = await api(`/api/posts/${p.id}/comments?limit=20`, { auth: true });
            return ((res && res.items) || []).map((c) => ({ ...c, post: p }));
          } catch (err) {
            if (err instanceof ApiError && err.offline) throw err;
            return [];
          }
        }),
      );

      const all = results
        .flat()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 60);
      paint(all);
    } catch (err) {
      clear(host);
      if (err instanceof ApiError && err.offline) host.append(offlineState(load, "Comments"));
      else host.append(errorState(err.message || "Comments did not load.", load));
    }
  }

  function paint(items) {
    clear(host);
    if (!items.length) {
      host.append(
        el("div.empty", {}, [
          el("p.empty__h", { text: "No comments yet." }),
          el("p.empty__p", { text: "When someone writes one it shows up here straight away, and you can take it down from here." }),
        ]),
      );
      return;
    }
    const list = el("ul.commentlist");
    items.forEach((c) => {
      const row = el("li.commentrow", {}, [
        el("div.commentrow__head", {}, [
          el("span.commentrow__name", { text: c.name || "Anonymous" }),
          el("span.commentrow__when", { text: fmtDateTime(c.created_at) }),
        ]),
        el("p.commentrow__body", { text: c.body || "" }),
        el("p.commentrow__on", {}, [
          el("span.commentrow__onlabel", { text: "on" }),
          el("span.commentrow__posttitle", { text: c.post ? c.post.title || "Untitled post" : "a post" }),
        ]),
      ]);
      row.append(
        el("div.commentrow__acts", {}, [
          el("button.btn.btn--small.btn--danger", {
            type: "button",
            text: "Delete",
            onClick: async () => {
              const ok = await confirmDialog({
                title: "Delete this comment?",
                body: "“" + String(c.body || "").slice(0, 120) + "” — it disappears from the post immediately.",
                confirmLabel: "Delete it",
                cancelLabel: "Leave it",
              });
              if (!ok) return;
              try {
                await api(`/api/comments/${c.id}`, { method: "DELETE", auth: true });
                row.remove();
                if (!list.children.length) paint([]);
                toast("Comment deleted.", { tone: "ok" });
              } catch (err) {
                toast(err.message || "The comment could not be deleted.", { tone: "error", timeout: 8000 });
              }
            },
          }),
        ]),
      );
      list.append(row);
    });
    host.append(list);
  }

  if (refreshButton) refreshButton.addEventListener("click", load);
  return { load };
}
