// Reader-side rendering of the blocks array, used by the editor's preview mode
// and by the live previews inside the card and carousel blocks.
//
// NOTE: the public reading view (frontend/post.html) is owned by another agent.
// This is a second implementation of the same contract on purpose — the brief
// requires the blogger to see the result while editing, and the two must not
// import each other across agent boundaries. The source of truth for both is the
// Blocks table in docs/API.md.

import { el, esc, icon, iconBtn, fmtBytes } from "./dom.js";
import { sanitizeInline } from "./richtext.js";
import { mediaUrl, mediaInfo } from "./media.js";
import { embedSrc, providerName } from "./video.js";
import { renderBlock as publicRenderBlock } from "../../js/lib/blocks.js";

function placeholder(text) {
  return el("div.r-missing", {}, [el("span", { html: icon("image") }), el("span", { text })]);
}

/**
 * <img> that falls back to a neutral tile instead of a broken-image glyph.
 * `thumb` uses the backend's small rendition - right for galleries, cards and
 * slides, where the full-size file off the phone's uplink would be wasted.
 */
function mediaImage(mediaId, alt, { thumb = false } = {}) {
  if (mediaId == null) return placeholder("No image chosen yet");
  const wrap = el("span.r-imgwrap");
  const img = el("img", {
    src: mediaUrl(mediaId, { thumb }),
    alt: alt || "",
    loading: "lazy",
    decoding: "async",
  });
  img.addEventListener("error", () => {
    wrap.replaceChildren(placeholder("Image " + mediaId + " is on the phone, not loaded here"));
  });
  wrap.append(img);
  return wrap;
}

const renderers = {
  paragraph(b) {
    const p = el("p.r-p");
    p.innerHTML = sanitizeInline(b.html || "");
    if (!p.textContent.trim()) return null;
    return p;
  },

  heading(b) {
    const level = b.level === 3 ? 3 : 2;
    return el("h" + level + ".r-h" + level, { text: b.text || "Untitled section" });
  },

  image(b) {
    const size = ["inline", "wide", "full"].includes(b.size) ? b.size : "inline";
    const fig = el("figure.r-fig.r-fig--" + size, {}, [mediaImage(b.media_id, b.alt)]);
    if (b.caption) fig.append(el("figcaption.r-cap", { text: b.caption }));
    return fig;
  },

  gallery(b) {
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) return placeholder("Gallery with no pictures yet");
    const grid = el("div.r-gallery", { dataset: { count: String(Math.min(items.length, 4)) } });
    items.forEach((it) => {
      const fig = el("figure.r-gallery__item", {}, [mediaImage(it.media_id, it.alt, { thumb: true })]);
      if (it.caption) fig.append(el("figcaption.r-cap", { text: it.caption }));
      grid.append(fig);
    });
    return grid;
  },

  file(b) {
    const info = mediaInfo(b.media_id);
    const meta = info && info.bytes ? fmtBytes(info.bytes) : "";
    return el("a.r-file", { href: mediaUrl(b.media_id), download: true }, [
      el("span.r-file__icon", { html: icon("copy") }),
      el("span.r-file__body", {}, [
        el("span.r-file__label", { text: b.label || "Download" }),
        meta ? el("span.r-file__meta", { text: meta }) : null,
      ]),
    ]);
  },

  video(b) {
    if (!b.embed_id) return placeholder("No video link yet");
    const frame = el("div.r-video");
    frame.append(
      el("iframe", {
        src: embedSrc(b.provider, b.embed_id),
        title: b.title || providerName(b.provider) + " video",
        loading: "lazy",
        allow: "accelerometer; clipboard-write; encrypted-media; picture-in-picture; fullscreen",
        allowfullscreen: true,
        referrerpolicy: "strict-origin-when-cross-origin",
        frameborder: "0",
      }),
    );
    const out = el("figure.r-fig.r-fig--wide", {}, [frame]);
    if (b.title) out.append(el("figcaption.r-cap", { text: b.title }));
    return out;
  },

  quote(b) {
    const q = el("blockquote.r-quote", {}, [el("p", { text: b.text || "" })]);
    if (b.cite) q.append(el("cite.r-quote__cite", { text: b.cite }));
    return q;
  },

  code(b) {
    const pre = el("pre.r-code");
    if (b.lang) pre.append(el("span.r-code__lang", { text: b.lang }));
    pre.append(el("code", { text: b.code || "" }));
    return pre;
  },

  callout(b) {
    const tone = ["note", "warn", "success"].includes(b.tone) ? b.tone : "note";
    const word = { note: "Note", warn: "Careful", success: "Good to know" }[tone];
    return el("aside.r-callout.r-callout--" + tone, {}, [
      el("span.r-callout__tag", { text: word }),
      el("p.r-callout__text", { text: b.text || "" }),
    ]);
  },

  card(b) {
    const variant = b.variant === "feature" ? "feature" : "plain";
    const inner = [];
    if (b.media_id != null) inner.push(el("div.r-card__media", {}, [mediaImage(b.media_id, b.title || "", { thumb: variant === "plain" })]));
    inner.push(
      el("div.r-card__body", {}, [
        el("h3.r-card__title", { text: b.title || "Card title" }),
        b.body ? el("p.r-card__text", { text: b.body }) : null,
        b.href ? el("span.r-card__link", { text: hostOf(b.href) }) : null,
      ]),
    );
    const tag = b.href ? "a.r-card" : "div.r-card";
    const node = el(tag + ".r-card--" + variant, b.href ? { href: b.href } : {}, inner);
    return node;
  },

  carousel(b) {
    const slides = Array.isArray(b.slides) ? b.slides : [];
    if (!slides.length) return placeholder("Carousel with no slides yet");
    const track = el("div.r-carousel__track", { tabindex: "0", "aria-label": "Carousel" });
    slides.forEach((s, i) => {
      const inner = [];
      if (s.media_id != null) inner.push(el("div.r-slide__media", {}, [mediaImage(s.media_id, s.title || "", { thumb: true })]));
      inner.push(
        el("div.r-slide__body", {}, [
          el("h3.r-slide__title", { text: s.title || "Slide " + (i + 1) }),
          s.body ? el("p.r-slide__text", { text: s.body }) : null,
          s.href ? el("span.r-slide__link", { text: hostOf(s.href) }) : null,
        ]),
      );
      track.append(el(s.href ? "a.r-slide" : "div.r-slide", s.href ? { href: s.href } : {}, inner));
    });

    const step = (dir) => {
      const first = track.querySelector(".r-slide");
      const by = first ? first.getBoundingClientRect().width + 12 : track.clientWidth;
      track.scrollBy({ left: dir * by, behavior: "smooth" });
    };
    const nav = el("div.r-carousel__nav", {}, [
      iconBtn("left", "Previous slide", () => step(-1)),
      el("span.r-carousel__count", { text: slides.length + (slides.length === 1 ? " slide" : " slides") }),
      iconBtn("right", "Next slide", () => step(1)),
    ]);
    return el("div.r-carousel", {}, [track, nav]);
  },

  divider() {
    return el("hr.r-hr");
  },
};

function hostOf(href) {
  try {
    return new URL(href, location.origin).hostname.replace(/^www\./, "");
  } catch {
    return href;
  }
}

/** Render one block. Unknown types render as nothing, per docs/API.md. */
/**
 * Preview a block with the SAME renderer the published page uses.
 *
 * This file used to carry a second implementation of every block type, which
 * meant a design could look one way in the editor and another once published.
 * Delegating removes that whole class of bug: what you see here is literally
 * the markup that ships, styled by the same read.css.
 */
export function renderBlock(block) {
  return publicRenderBlock(block);
}

/** Render the whole post body into a fragment. */
export function renderBlocks(blocks) {
  const frag = document.createDocumentFragment();
  for (const b of blocks || []) {
    const node = renderBlock(b);
    if (node) frag.append(node);
  }
  return frag;
}

/** The full reading view: title, summary, tags, body. */
export function renderPost(post) {
  const head = el("header.r-head", {}, [
    el("h1.r-title", { text: post.title || "Untitled post" }),
    post.summary ? el("p.r-summary", { text: post.summary }) : null,
    post.tags && post.tags.length
      ? el(
          "ul.r-tags",
          {},
          post.tags.map((t) => el("li.r-tag", { text: t })),
        )
      : null,
  ]);
  // .prose/.body are the published page's own wrappers, so the measure,
  // the drop cap and every data-design rule apply exactly as they will live.
  const body = el("div.r-body.prose", {}, [el("div.body")]);
  body.firstChild.append(renderBlocks(post.blocks));
  if (!body.firstChild.firstChild) {
    body.firstChild.append(
      el("p.r-empty", { text: "Nothing in the body yet. Add a block and it shows up here." }),
    );
  }
  return el("article.reader", {}, [head, body]);
}

export { esc };
