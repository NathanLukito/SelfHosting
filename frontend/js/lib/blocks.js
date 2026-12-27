// Block renderers for the reading view.
//
// One function per `type` in docs/API.md. An unknown type returns null, so a
// post written against a newer editor still reads cleanly instead of erroring.
// Nothing here trusts a string: text goes in with textContent, and the one
// field that is allowed to be HTML (paragraph.html) is re-filtered against the
// allowlist in docs/API.md before it touches the page.

import { MEDIA_BASE } from "../../shared/config.js";
import { el, append, icon, ICONS, reducedMotion } from "./dom.js";
import { designOf, STATIC_CAROUSEL } from "../../shared/designs.js";

/**
 * Every media path the API returns is relative (`/media/31/cover.webp`), and a
 * relative path would resolve against the GitHub Pages origin, not the phone.
 * Anything that came off the API goes through here first.
 */
export function mediaSrc(url) {
  if (!url) return null;
  const s = String(url);
  if (/^(https?:|data:|blob:)/i.test(s)) return s;
  return `${MEDIA_BASE}${s.startsWith("/") ? "" : "/"}${s}`;
}

/**
 * Blocks carry a bare `media_id` and never the stored filename, so they use
 * the id-only route the backend serves for exactly this case. The named
 * /media/:id/:filename form stays the canonical URL for covers and direct
 * links; both serve the same bytes with the same caching.
 */
export function mediaUrl(mediaId) {
  if (mediaId === null || mediaId === undefined) return null;
  return mediaSrc(`/media/${encodeURIComponent(mediaId)}`);
}

/** Thumbnail for a block's media. Falls back to the full file server-side. */
export function mediaThumbUrl(mediaId) {
  if (mediaId === null || mediaId === undefined) return null;
  return mediaSrc(`/media/${encodeURIComponent(mediaId)}/thumb`);
}

// ---- the paragraph allowlist -------------------------------------------

const ALLOWED = new Set(["B", "I", "EM", "STRONG", "A", "CODE", "BR"]);

/** Parse `html`, keep only the allowed subset, drop everything else. */
export function safeInline(html) {
  const frag = document.createDocumentFragment();
  const doc = new DOMParser().parseFromString(`<body>${html ?? ""}</body>`, "text/html");

  const walk = (src, dest) => {
    for (const node of Array.from(src.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        dest.appendChild(document.createTextNode(node.nodeValue));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;

      if (!ALLOWED.has(node.tagName)) {
        // Unknown tag: keep the words, lose the tag.
        walk(node, dest);
        continue;
      }

      const copy = document.createElement(node.tagName.toLowerCase());
      if (node.tagName === "A") {
        const raw = node.getAttribute("href") || "";
        if (/^(https?:|mailto:|#|\/)/i.test(raw.trim())) copy.setAttribute("href", raw.trim());
        if (/^https?:/i.test(raw.trim())) {
          copy.setAttribute("rel", "noopener nofollow ugc");
        }
      }
      walk(node, copy);
      dest.appendChild(copy);
    }
  };

  walk(doc.body, frag);
  return frag;
}

// ---- individual blocks --------------------------------------------------

function paragraph(b) {
  const p = el("p");
  p.appendChild(safeInline(b.html));
  return p.textContent.trim() || p.querySelector("br") ? p : null;
}

export function slugifyHeading(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function heading(b) {
  const level = b.level === 3 ? 3 : 2;
  const id = slugifyHeading(b.text);
  return el(`h${level}`, { text: b.text || "", id: id || null });
}

function figureImage({ media_id, alt, caption }, extraClass = null) {
  const src = mediaUrl(media_id);
  const fig = el("figure", extraClass ? { class: extraClass } : {});
  if (src) {
    const img = el("img", {
      src,
      alt: alt || "",
      loading: "lazy",
      decoding: "async",
    });
    img.addEventListener("error", () => {
      img.replaceWith(
        el("p.imgfail", { text: alt ? `Image did not load: ${alt}` : "This image did not load." })
      );
    });
    fig.appendChild(img);
  } else {
    fig.appendChild(el("p.imgfail", { text: "This image is missing." }));
  }
  if (caption) fig.appendChild(el("figcaption", { text: caption }));
  return fig;
}

function image(b) {
  const size = b.size === "wide" || b.size === "full" ? b.size : "inline";
  const fig = figureImage(b);
  if (size === "wide") fig.classList.add("is-wide");
  if (size === "full") fig.classList.add("is-full");
  return fig;
}

function gallery(b) {
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) return null;
  const grid = el("div.gal.is-wide", {
    role: "group",
    "aria-label": `Gallery, ${items.length} images`,
  });
  for (const item of items) {
    const fig = figureImage(item);
    const src = mediaUrl(item.media_id);
    if (src) {
      const link = el("a", {
        href: src,
        target: "_blank",
        rel: "noopener",
        "aria-label": item.alt ? `Open full size: ${item.alt}` : "Open this image full size",
      });
      const img = fig.querySelector("img");
      if (img) {
        img.replaceWith(link);
        link.appendChild(img);
      }
    }
    grid.appendChild(fig);
  }
  return grid;
}

function file(b) {
  const src = mediaUrl(b.media_id);
  if (!src) return null;
  return el(
    "a.card",
    { href: src, download: "", rel: "noopener" },
    el("div.card__in", {}, el("h4", {}, icon(ICONS.file), " ", b.label || "Download this file"))
  );
}

function quote(b) {
  if (!b.text) return null;
  const q = el("blockquote", {}, el("p", { text: b.text }));
  if (b.cite) q.appendChild(el("cite", { text: b.cite }));
  return q;
}

function code(b) {
  if (!b.code) return null;
  const lang = b.lang ? String(b.lang) : "";
  const pre = el(
    "pre",
    { tabindex: "0", role: "region", "aria-label": lang ? `${lang} code sample` : "Code sample" },
    el("code", { text: b.code })
  );

  const copy = el("button.btn-quiet", { type: "button", text: "Copy" });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(b.code);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Press Ctrl+C";
    }
    setTimeout(() => {
      copy.textContent = "Copy";
    }, 1800);
  });

  return el(
    "div.codeblock.is-wide",
    {},
    el("div.codeblock__top", {}, el("span", { text: lang || "code" }), copy),
    pre
  );
}

const CALLOUT_WORDS = { note: "Note", warn: "Careful", success: "It worked" };

function callout(b) {
  if (!b.text) return null;
  const tone = CALLOUT_WORDS[b.tone] ? b.tone : "note";
  return el(
    "aside.callout",
    { dataset: { tone } },
    el("strong.callout__k", { text: CALLOUT_WORDS[tone] }),
    el("p", { text: b.text })
  );
}

/** A card image that fails just leaves - a broken-image glyph is not content. */
function cardImage(src) {
  if (!src) return null;
  const img = el("img.card__img", { src, alt: "", loading: "lazy", decoding: "async" });
  img.addEventListener("error", () => img.remove());
  return img;
}

function card(b) {
  const variant = b.variant === "feature" ? "feature" : "plain";
  // The image is included whenever one is attached and CSS decides whether to
  // show it, because `split` and `overlay` need it too. Withholding it here
  // would make those designs silently fall back to a plain box.
  const src = mediaUrl(b.media_id);
  const inner = el(
    "div.card__in",
    {},
    b.title ? el("h4", { text: b.title }) : null,
    b.body ? el("p", { text: b.body }) : null
  );
  const kids = [cardImage(src), inner];
  return b.href
    ? el("a.card", { href: b.href, dataset: { variant }, rel: "noopener" }, kids)
    : el("div.card", { dataset: { variant } }, kids);
}

function carousel(b) {
  const slides = Array.isArray(b.slides) ? b.slides : [];
  if (!slides.length) return null;

  // Most designs lay the slides out as a static diagram - a process, a
  // timeline, a comparison. Arrows and dots under a grid would be controls
  // that do nothing, so they are not built at all.
  const isStatic = STATIC_CAROUSEL.has(designOf(b));

  const track = el("div.carousel__track", {
    tabindex: isStatic ? null : "0",
    role: isStatic ? "list" : "group",
    "aria-label": isStatic ? `${slides.length} items` : `Carousel, ${slides.length} slides`,
  });

  slides.forEach((s, i) => {
    const src = mediaUrl(s.media_id);
    const inner = el(
      "div.card__in",
      {},
      s.title ? el("h4", { text: s.title }) : null,
      s.body ? el("p", { text: s.body }) : null
    );
    const kids = [cardImage(src), inner];
    const slide = s.href
      ? el("a.card", { href: s.href, rel: "noopener", "aria-label": s.title || `Slide ${i + 1}` }, kids)
      : el("div.card", {}, kids);
    slide.dataset.slide = String(i);
    if (isStatic) slide.setAttribute("role", "listitem");
    track.appendChild(slide);
  });

  if (isStatic) {
    return el("div.carousel.is-wide", {}, track);
  }

  const dots = el("div.carousel__dots", { role: "tablist", "aria-label": "Slides" });
  const prev = el("button.cbtn", { type: "button", "aria-label": "Previous slide" }, icon(ICONS.left));
  const next = el("button.cbtn", { type: "button", "aria-label": "Next slide" }, icon(ICONS.right));

  const go = (i) => {
    const target = track.children[Math.max(0, Math.min(slides.length - 1, i))];
    if (!target) return;
    track.scrollTo({ left: target.offsetLeft - track.offsetLeft, behavior: reducedMotion() ? "auto" : "smooth" });
  };

  slides.forEach((s, i) => {
    const dot = el("button.dot", {
      type: "button",
      role: "tab",
      "aria-current": String(i === 0),
      "aria-label": `Slide ${i + 1}${s.title ? `: ${s.title}` : ""}`,
    });
    dot.addEventListener("click", () => go(i));
    dots.appendChild(dot);
  });

  const nearest = () => {
    let best = 0;
    let bestD = Infinity;
    Array.from(track.children).forEach((c, i) => {
      const d = Math.abs(c.offsetLeft - track.offsetLeft - track.scrollLeft);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };

  track.addEventListener("scroll", () => {
    const at = nearest();
    Array.from(dots.children).forEach((d, i) => d.setAttribute("aria-current", String(i === at)));
    prev.disabled = at === 0;
    next.disabled = at === slides.length - 1;
  });

  prev.addEventListener("click", () => go(nearest() - 1));
  next.addEventListener("click", () => go(nearest() + 1));
  prev.disabled = true;
  if (slides.length < 2) next.disabled = true;

  return el(
    "div.carousel.is-wide",
    {},
    track,
    el("div.carousel__nav", {}, prev, next, dots)
  );
}

// ---- video: poster first, player only on request ------------------------

function embedSrc(provider, id) {
  if (provider === "youtube") {
    return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0`;
  }
  if (provider === "vimeo") {
    return `https://player.vimeo.com/video/${encodeURIComponent(id)}?autoplay=1`;
  }
  return null;
}

function video(b) {
  const provider = b.provider === "vimeo" ? "vimeo" : b.provider === "youtube" ? "youtube" : null;
  const id = b.embed_id ? String(b.embed_id) : null;
  if (!provider || !id) {
    // No embed id: a plain link is better than a broken player.
    return b.url
      ? el(
          "p.embed__note",
          {},
          el("a", { href: b.url, rel: "noopener", target: "_blank", text: b.title || "Watch this video" })
        )
      : null;
  }

  const title = b.title || (provider === "youtube" ? "YouTube video" : "Vimeo video");
  const frame = el("div.embed__frame");
  const play = el("button.embed__play", {
    type: "button",
    "aria-label": `Play: ${title}`,
  });

  if (provider === "youtube") {
    play.appendChild(
      el("img", {
        src: `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`,
        alt: "",
        loading: "lazy",
      })
    );
  }
  play.appendChild(el("span.embed__cue", {}, icon(ICONS.play)));
  play.appendChild(el("span.embed__label", { text: title }));

  play.addEventListener("click", () => {
    const iframe = el("iframe", {
      src: embedSrc(provider, id),
      title,
      allow: "accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture; fullscreen",
      allowfullscreen: true,
      loading: "lazy",
      referrerpolicy: "strict-origin-when-cross-origin",
    });
    play.replaceWith(iframe);
    iframe.focus?.();
  });

  frame.appendChild(play);

  return el(
    "div.embed.is-wide",
    {},
    frame,
    el("p.embed__note", {
      text: provider === "youtube" ? "Loads from YouTube when you press play" : "Loads from Vimeo when you press play",
    })
  );
}

function divider() {
  return el("hr.divider");
}

const RENDERERS = {
  paragraph,
  heading,
  image,
  gallery,
  file,
  video,
  quote,
  code,
  callout,
  card,
  carousel,
  divider,
};

/** Render one block, or null for an unknown or unusable type. */
export function renderBlock(block) {
  if (!block || typeof block !== "object") return null;
  const fn = RENDERERS[block.type];
  if (!fn) return null;
  try {
    const node = fn(block);
    if (!node) return null;
    // The chosen design is an attribute, never different markup: that is what
    // keeps the editor's preview and the published post identical.
    const design = designOf(block);
    if (design) {
      node.dataset.design = design;
      node.dataset.block = block.type;
    }
    return node;
  } catch {
    // A single malformed block must not take the whole post down.
    return null;
  }
}

/** Render a block array into `target`. Returns how many blocks rendered. */
export function renderBlocks(target, blocks) {
  const list = Array.isArray(blocks) ? blocks : [];
  const nodes = list.map(renderBlock).filter(Boolean);
  append(target, nodes);
  return nodes.length;
}
