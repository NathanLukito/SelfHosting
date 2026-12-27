// Block registry: what each block type is, how to make a new one, and the
// editing UI for it. The shapes here are exactly the Blocks table in docs/API.md
// — nothing extra is stored, because the server would not keep it.

import { el, icon, iconBtn, field, segmented, fmtBytes, uid, clear } from "./dom.js";
import { richText, htmlToText } from "./richtext.js";
import { uploadMedia, precheck, mediaUrl, mediaInfo, listMedia, ACCEPT_IMAGE, ACCEPT_FILE } from "./media.js";
import { parseVideoUrl, embedSrc, providerName } from "./video.js";
import { renderBlock } from "./preview.js";
import { designsFor, designOf } from "../../shared/designs.js";

/* ------------------------------------------------------------------ */
/* Catalogue                                                           */
/* ------------------------------------------------------------------ */

export const BLOCK_TYPES = [
  { type: "paragraph", label: "Paragraph", blurb: "Prose. Bold, italic, code and links.", group: "Writing" },
  { type: "heading", label: "Heading", blurb: "Break the post into sections.", group: "Writing" },
  { type: "quote", label: "Quote", blurb: "Someone else's words, credited.", group: "Writing" },
  { type: "callout", label: "Callout", blurb: "A note, a warning or good news.", group: "Writing" },
  { type: "code", label: "Code", blurb: "A snippet, kept as typed.", group: "Writing" },
  { type: "image", label: "Image", blurb: "One picture, with alt text.", group: "Media" },
  { type: "gallery", label: "Gallery", blurb: "Several pictures in a grid.", group: "Media" },
  { type: "video", label: "Video", blurb: "Embedded from YouTube or Vimeo.", group: "Media" },
  { type: "file", label: "File", blurb: "A PDF or document to download.", group: "Media" },
  { type: "card", label: "Card", blurb: "A titled panel that can link out.", group: "Widgets" },
  { type: "carousel", label: "Carousel", blurb: "Slides the reader swipes through.", group: "Widgets" },
  { type: "divider", label: "Divider", blurb: "A line between two parts.", group: "Writing" },
];

export const BLOCK_LABEL = Object.fromEntries(BLOCK_TYPES.map((b) => [b.type, b.label]));

export function createBlock(type) {
  switch (type) {
    case "paragraph":
      return { type, html: "" };
    case "heading":
      return { type, level: 2, text: "" };
    case "image":
      return { type, media_id: null, alt: "", caption: "", size: "wide" };
    case "gallery":
      return { type, items: [] };
    case "file":
      return { type, media_id: null, label: "" };
    case "video":
      return { type, provider: "youtube", url: "", embed_id: "", title: "" };
    case "quote":
      return { type, text: "", cite: "" };
    case "code":
      return { type, lang: "", code: "" };
    case "callout":
      return { type, tone: "note", text: "" };
    case "card":
      return { type, title: "", body: "", href: "", media_id: null, variant: "plain" };
    case "carousel":
      return { type, slides: [{ media_id: null, title: "", body: "", href: "" }] };
    case "divider":
      return { type };
    default:
      return { type: "paragraph", html: "" };
  }
}

/** One-line description of a block for the list and for move announcements. */
export function blockSummary(block) {
  switch (block.type) {
    case "paragraph":
      return htmlToText(block.html).slice(0, 60);
    case "heading":
      return block.text || "";
    case "quote":
      return block.text || "";
    case "callout":
      return block.text || "";
    case "code":
      return block.lang || "";
    case "image":
      return block.alt || block.caption || "";
    case "gallery":
      return (block.items || []).length + " picture" + ((block.items || []).length === 1 ? "" : "s");
    case "file":
      return block.label || "";
    case "video":
      return block.embed_id ? providerName(block.provider) : "";
    case "card":
      return block.title || "";
    case "carousel":
      return (block.slides || []).length + " slide" + ((block.slides || []).length === 1 ? "" : "s");
    default:
      return "";
  }
}

/** Problems worth stopping the blogger over before publishing. */
export function blockIssues(blocks) {
  const issues = [];
  (blocks || []).forEach((b, i) => {
    const where = BLOCK_LABEL[b.type] + " (block " + (i + 1) + ")";
    if (b.type === "image") {
      if (b.media_id == null) issues.push(where + " has no picture.");
      else if (!String(b.alt || "").trim()) issues.push(where + " has no alt text.");
    }
    if (b.type === "gallery") {
      const items = b.items || [];
      if (!items.length) issues.push(where + " is empty.");
      const missing = items.filter((it) => !String(it.alt || "").trim()).length;
      if (missing) issues.push(where + ": " + missing + " picture" + (missing === 1 ? "" : "s") + " without alt text.");
    }
    if (b.type === "video" && !b.embed_id) issues.push(where + " has no YouTube or Vimeo link.");
    if (b.type === "file" && b.media_id == null) issues.push(where + " has nothing attached.");
    if (b.type === "card" && !String(b.title || "").trim()) issues.push(where + " has no title.");
    if (b.type === "carousel") {
      const slides = b.slides || [];
      if (!slides.length) issues.push(where + " has no slides.");
      const blank = slides.filter((s) => s.media_id == null && !String(s.title || "").trim()).length;
      if (blank) issues.push(where + ": " + blank + " empty slide" + (blank === 1 ? "" : "s") + ".");
    }
  });
  return issues;
}

/* ------------------------------------------------------------------ */
/* Media library (GET /api/media)                                      */
/* ------------------------------------------------------------------ */

/** Pick something already uploaded, instead of sending it up the uplink twice. */
function openLibrary({ kind = "image", onPick }) {
  const dlg = el("dialog.sheet.sheet--picker");
  const body = el("div.library");
  const head = el("div.sheet__head", {}, [
    el("h2.sheet__h", { text: kind === "file" ? "Your uploads" : "Your pictures" }),
    el("button.icon-btn", { type: "button", "aria-label": "Close", html: icon("x"), onClick: () => dlg.close() }),
  ]);
  dlg.append(el("div.sheet__in", {}, [head, body]));
  dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close();
  });
  document.body.append(dlg);
  dlg.showModal();

  body.append(el("p.state.state--loading", { text: "Asking the phone what you have uploaded…" }));

  listMedia()
    .then((items) => {
      const usable = items.filter((m) => (kind === "file" ? true : String(m.mime || "").startsWith("image/")));
      clear(body);
      if (!usable.length) {
        body.append(
          el("div.empty", {}, [
            el("p.empty__h", { text: "Nothing uploaded yet." }),
            el("p.empty__p", { text: "Close this and drop a file into the block instead." }),
          ]),
        );
        return;
      }
      const grid = el("div.library__grid");
      usable.forEach((m) => {
        const isPic = String(m.mime || "").startsWith("image/");
        const tile = el("button.library__item", {
          type: "button",
          "aria-label": (m.name || "Media " + m.id) + ", uploaded",
          onClick: () => {
            onPick(m);
            dlg.close();
          },
        });
        const box = el("span.library__thumb");
        if (isPic) {
          const img = el("img", { src: mediaUrl(m.id, { thumb: true }), alt: "", loading: "lazy" });
          img.addEventListener("error", () => box.replaceChildren(el("span.thumb__fallback", { html: icon("image") })));
          box.append(img);
        } else {
          box.append(el("span.thumb__fallback", { html: icon("copy") }));
        }
        tile.append(box, el("span.library__name", { text: m.name || "Media " + m.id }));
        grid.append(tile);
      });
      body.append(grid);
      const first = grid.querySelector(".library__item");
      if (first) first.focus();
    })
    .catch((err) => {
      clear(body);
      body.append(
        el("div.state.state--offline", {}, [
          el("p.state__h", {
            text: err && err.offline ? "The phone is not answering." : err.message || "That list did not load.",
          }),
          el("p.state__p", { text: "You can still drop a new file into the block." }),
        ]),
      );
    });
}

/* ------------------------------------------------------------------ */
/* Reusable media field                                                */
/* ------------------------------------------------------------------ */

/**
 * Upload / drop / replace one media item.
 * opts: { mediaId, accept, kind: "image"|"file", onPick(media), onClear(),
 *         altMissing:boolean, onCover() }
 */
function mediaField(opts) {
  const root = el("div.mediafield");
  const accept = opts.accept || ACCEPT_IMAGE;
  const input = el("input.visually-hidden", {
    type: "file",
    accept,
    multiple: opts.multiple ? "" : null,
  });
  let busy = false;

  const render = () => {
    clear(root);
    root.append(input);
    if (busy) return; // progress UI is appended by startUpload
    if (opts.mediaId != null) {
      root.append(filled());
    } else {
      root.append(dropzone());
    }
  };

  const errorLine = (message) => {
    const n = el("p.mediafield__error", { role: "alert" }, [
      el("span", { html: icon("warn") }),
      el("span", { text: message }),
    ]);
    root.append(n);
  };

  const dropzone = () => {
    const zone = el("div.dropzone", { tabindex: "-1" });
    zone.append(
      el("div.dropzone__icon", { html: icon(opts.kind === "file" ? "copy" : "image") }),
      el("p.dropzone__text", {
        text: opts.kind === "file" ? "Drop a PDF or document here" : "Drop a photo here",
      }),
      el("div.dropzone__acts", {}, [
        el("button.btn.btn--primary", {
          type: "button",
          text: opts.kind === "file" ? "Choose a file" : "Choose a photo",
          onClick: () => input.click(),
        }),
        el("button.btn", {
          type: "button",
          text: "Pick an earlier one",
          onClick: () => openLibrary({ kind: opts.kind, onPick: (m) => opts.onPick(m) }),
        }),
      ]),
      el("p.dropzone__limit", {
        text:
          opts.kind === "file"
            ? "Up to 25 MB. Images, PDFs and documents — not video."
            : "Up to 25 MB, or 10 MB for an animated GIF.",
      }),
    );
    wireDnd(zone);
    return zone;
  };

  const filled = () => {
    const info = mediaInfo(opts.mediaId) || {};
    const isPic = !info.mime || info.mime.startsWith("image/");
    const thumb = el("div.thumb");
    if (isPic) {
      const img = el("img", { src: mediaUrl(opts.mediaId, { thumb: true }), alt: "" });
      img.addEventListener("error", () => {
        thumb.replaceChildren(el("span.thumb__fallback", { html: icon("image") }));
      });
      thumb.append(img);
    } else {
      thumb.append(el("span.thumb__fallback", { html: icon("copy") }));
    }
    const meta = el("div.thumb__meta", {}, [
      el("span.thumb__id", { text: "Media " + opts.mediaId }),
      info.bytes ? el("span.thumb__size", { text: fmtBytes(info.bytes) }) : null,
      info.width ? el("span.thumb__size", { text: info.width + " × " + info.height } ) : null,
    ]);
    const actions = el("div.thumb__actions", {}, [
      el("button.btn.btn--small", { type: "button", text: "Replace", onClick: () => input.click() }),
      el("button.btn.btn--small", {
        type: "button",
        text: "Library",
        onClick: () => openLibrary({ kind: opts.kind, onPick: (m) => opts.onPick(m) }),
      }),
      opts.onCover
        ? el("button.btn.btn--small", { type: "button", text: "Use as cover", onClick: () => opts.onCover() })
        : null,
      el("button.btn.btn--small.btn--danger", {
        type: "button",
        text: "Remove",
        onClick: () => {
          opts.onClear();
        },
      }),
    ]);
    const card = el("div.thumbcard", {}, [thumb, el("div.thumbcard__side", {}, [meta, actions])]);
    wireDnd(card);
    return card;
  };

  const startUpload = async (files) => {
    const list = Array.from(files || []);
    if (!list.length) return;
    const chosen = opts.multiple ? list : [list[0]];
    const problems = [];

    for (const file of chosen) {
      try {
        precheck(file);
      } catch (err) {
        problems.push(err.message);
        continue;
      }

      busy = true;
      clear(root);
      root.append(input);
      const bar = el("div.progress__bar");
      const pct = el("span.progress__pct", { text: "0%" });
      const prog = el("div.progress", {}, [
        el("div.progress__head", {}, [el("span.progress__name", { text: file.name }), pct]),
        el("div.progress__track", { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0" }, [bar]),
      ]);
      root.append(prog);

      try {
        const media = await uploadMedia(file, {
          onProgress: (p) => {
            if (p === null) {
              bar.style.width = "100%";
              bar.classList.add("progress__bar--indeterminate");
              pct.textContent = "Sending…";
              return;
            }
            const n = Math.round(p * 100);
            bar.style.width = n + "%";
            pct.textContent = n + "%";
            prog.querySelector(".progress__track").setAttribute("aria-valuenow", String(n));
          },
        });
        busy = false;
        opts.onPick(media);
        if (!opts.multiple) return;
      } catch (err) {
        busy = false;
        problems.push(
          err && err.offline
            ? "The phone did not answer, so “" + file.name + "” was not uploaded. Nothing in the post was lost — try again when it is awake."
            : (err && err.message) || "The upload failed.",
        );
      }
    }

    render();
    problems.forEach(errorLine);
  };

  function wireDnd(zone) {
    zone.addEventListener("dragover", (e) => {
      e.preventDefault();
      zone.classList.add("is-drop");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("is-drop"));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("is-drop");
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) startUpload(files);
    });
  }

  input.addEventListener("change", () => {
    startUpload(input.files);
    input.value = "";
  });

  render();
  root.refresh = render;
  root.openPicker = () => input.click();
  return root;
}

/* ------------------------------------------------------------------ */
/* Per-type editors                                                    */
/* ------------------------------------------------------------------ */

const SIZES = [
  { value: "inline", label: "Inline" },
  { value: "wide", label: "Wide" },
  { value: "full", label: "Full bleed" },
];

function livePreview(block, title = "What the reader sees") {
  const host = el("div.livepreview", {}, [el("p.livepreview__label", { text: title })]);
  const stage = el("div.livepreview__stage.reader");
  host.append(stage);
  const paint = () => {
    clear(stage);
    const node = renderBlock(block);
    if (node) stage.append(node);
    else stage.append(el("p.livepreview__empty", { text: "Nothing to show yet." }));
  };
  paint();
  host.paint = paint;
  return host;
}

function textInput(value, onInput, props = {}) {
  const input = el("input.input", { type: "text", value: value || "", ...props });
  input.addEventListener("input", () => onInput(input.value));
  return input;
}

function textArea(value, onInput, props = {}) {
  const ta = el("textarea.input.input--area", { rows: props.rows || 3, ...props });
  ta.value = value || "";
  ta.addEventListener("input", () => onInput(ta.value));
  return ta;
}

const editors = {
  paragraph(block, ctx) {
    return [
      richText({
        value: block.html,
        label: "Paragraph text",
        placeholder: "Write the paragraph. Bold, italic, inline code and links are kept; everything else is stripped by the server.",
        onChange: (html) => {
          block.html = html;
          ctx.changed();
        },
      }),
      el("p.field__hint", { text: "Enter makes a line break. The server keeps bold, italic, code, links and breaks — nothing else." }),
    ];
  },

  heading(block, ctx) {
    const input = textInput(block.text, (v) => {
      block.text = v;
      ctx.changed();
    }, { placeholder: "Section title" });
    return [
      field("Level", segmented("Heading level", [
        { value: 2, label: "Section (H2)" },
        { value: 3, label: "Sub-section (H3)" },
      ], block.level === 3 ? 3 : 2, (v) => {
        block.level = v;
        ctx.changed();
      }), { hint: "H2 for the main sections, H3 for parts inside one." }),
      field("Heading text", input),
    ];
  },

  image(block, ctx) {
    const altInput = textInput(block.alt, (v) => {
      block.alt = v;
      ctx.changed();
      altWarn.hidden = !!v.trim();
    }, { placeholder: "What is in the picture?" });

    const altWarn = el("p.inline-warn", { role: "status" }, [
      el("span", { html: icon("warn") }),
      el("span", { text: "No alt text yet. Screen readers and slow connections show this instead of the photo." }),
    ]);
    altWarn.hidden = !!String(block.alt || "").trim();

    const picker = mediaField({
      mediaId: block.media_id,
      accept: ACCEPT_IMAGE,
      kind: "image",
      onPick: (m) => {
        block.media_id = m.id;
        ctx.changed();
        ctx.rerender();
      },
      onClear: () => {
        block.media_id = null;
        ctx.changed();
        ctx.rerender();
      },
      onCover: () => ctx.setCover(block.media_id),
    });

    return [
      picker,
      field("Alt text", altInput, { hint: "Required. Describe the picture for someone who cannot see it." }),
      altWarn,
      field("Caption", textInput(block.caption, (v) => {
        block.caption = v;
        ctx.changed();
      }, { placeholder: "Optional line under the picture" })),
      field("Size", segmented("Image size", SIZES, block.size || "wide", (v) => {
        block.size = v;
        ctx.changed();
        ctx.rerender();
      })),
    ];
  },

  gallery(block, ctx) {
    block.items = Array.isArray(block.items) ? block.items : [];
    const list = el("div.sublist");

    const paint = () => {
      clear(list);
      if (!block.items.length) {
        list.append(el("p.sublist__empty", { text: "No pictures yet. Drop several at once below." }));
      }
      block.items.forEach((item, i) => {
        const altInput = textInput(item.alt, (v) => {
          item.alt = v;
          ctx.changed();
        }, { placeholder: "What is in this picture?" });
        const row = el("div.subitem", {}, [
          el("div.subitem__head", {}, [
            el("span.subitem__label", { text: "Picture " + (i + 1) }),
            el("div.subitem__tools", {}, [
              iconBtn("up", "Move picture " + (i + 1) + " earlier", () => {
                if (i === 0) return;
                const [m] = block.items.splice(i, 1);
                block.items.splice(i - 1, 0, m);
                ctx.changed();
                paint();
              }, { disabled: i === 0 }),
              iconBtn("down", "Move picture " + (i + 1) + " later", () => {
                if (i === block.items.length - 1) return;
                const [m] = block.items.splice(i, 1);
                block.items.splice(i + 1, 0, m);
                ctx.changed();
                paint();
              }, { disabled: i === block.items.length - 1 }),
              iconBtn("trash", "Remove picture " + (i + 1), () => {
                block.items.splice(i, 1);
                ctx.changed();
                paint();
              }),
            ]),
          ]),
          el("div.subitem__body", {}, [
            el("div.gallery-thumb", {}, [galleryThumb(item)]),
            el("div.gallery-fields", {}, [
              field("Alt text", altInput),
              field("Caption", textInput(item.caption, (v) => {
                item.caption = v;
                ctx.changed();
              }, { placeholder: "Optional" })),
              !String(item.alt || "").trim()
                ? el("p.inline-warn", {}, [el("span", { html: icon("warn") }), el("span", { text: "Alt text missing." })])
                : null,
            ]),
          ]),
        ]);
        list.append(row);
      });
    };

    const adder = mediaField({
      mediaId: null,
      accept: ACCEPT_IMAGE,
      kind: "image",
      multiple: true,
      onPick: (m) => {
        block.items.push({ media_id: m.id, alt: "", caption: "" });
        ctx.changed();
        paint();
      },
      onClear: () => {},
    });

    paint();
    return [list, el("p.field__label", { text: "Add pictures" }), adder];
  },

  file(block, ctx) {
    const info = mediaInfo(block.media_id) || {};
    const picker = mediaField({
      mediaId: block.media_id,
      accept: ACCEPT_FILE,
      kind: "file",
      onPick: (m) => {
        block.media_id = m.id;
        if (!block.label) block.label = m.name || "Download";
        ctx.changed();
        ctx.rerender();
      },
      onClear: () => {
        block.media_id = null;
        ctx.changed();
        ctx.rerender();
      },
    });
    return [
      picker,
      field("Download label", textInput(block.label, (v) => {
        block.label = v;
        ctx.changed();
      }, { placeholder: info.name || "What the link says, e.g. Build notes (PDF)" }), {
        hint: "Readers see this as the link text.",
      }),
    ];
  },

  video(block, ctx) {
    const status = el("p.video__status", { role: "status" });
    const preview = el("div.video__preview");
    const titleInput = textInput(block.title, (v) => {
      block.title = v;
      ctx.changed();
    }, { placeholder: "Shown under the video" });

    const urlInput = textInput(block.url, (v) => {
      block.url = v;
      apply(v);
      ctx.changed();
    }, {
      placeholder: "https://www.youtube.com/watch?v=… or https://vimeo.com/…",
      inputmode: "url",
      spellcheck: "false",
      autocapitalize: "none",
    });

    function apply(v) {
      const parsed = parseVideoUrl(v);
      clear(preview);
      if (!String(v || "").trim()) {
        block.embed_id = "";
        status.className = "video__status";
        status.textContent = "Paste a YouTube or Vimeo link.";
        return;
      }
      if (!parsed) {
        block.embed_id = "";
        status.className = "video__status video__status--bad";
        status.textContent = "That is not a YouTube or Vimeo link. Copy the address from the browser bar on the video's page.";
        return;
      }
      block.provider = parsed.provider;
      block.embed_id = parsed.embed_id;
      status.className = "video__status video__status--ok";
      status.textContent = providerName(parsed.provider) + " video " + parsed.embed_id + " found.";
      preview.append(facade(parsed));
    }

    function facade(parsed) {
      const box = el("div.video__facade");
      const play = el("button.video__play", {
        type: "button",
        "aria-label": "Load the " + providerName(parsed.provider) + " preview",
        html: icon("play"),
        onClick: () => {
          clear(box);
          box.append(
            el("iframe", {
              src: embedSrc(parsed.provider, parsed.embed_id),
              title: block.title || providerName(parsed.provider) + " video",
              loading: "lazy",
              allow: "encrypted-media; picture-in-picture; fullscreen",
              allowfullscreen: true,
              referrerpolicy: "strict-origin-when-cross-origin",
              frameborder: "0",
            }),
          );
        },
      });
      box.append(play, el("span.video__facade-note", { text: providerName(parsed.provider) + " preview" }));
      return box;
    }

    // Catch a dropped video file anywhere on this block and explain, rather
    // than letting it start an upload the server would refuse with 415.
    const drop = el("div.video__drop", {}, [
      el("p.video__droptext", {
        text: "Video files are not uploaded to the phone. Drop one here and it explains why.",
      }),
    ]);
    const onDrop = (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      e.preventDefault();
      drop.classList.remove("is-drop");
      const vid = Array.from(files).find((f) => f.type.startsWith("video/") || /\.(mp4|mov|mkv|avi|webm|m4v)$/i.test(f.name));
      status.className = "video__status video__status--bad";
      status.textContent = vid
        ? "“" + vid.name + "” stays on your device. The phone's uplink cannot serve video, so put it on YouTube or Vimeo and paste the link in the field above."
        : "Only a YouTube or Vimeo link belongs here.";
      urlInput.focus();
    };
    drop.addEventListener("dragover", (e) => {
      e.preventDefault();
      drop.classList.add("is-drop");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("is-drop"));
    drop.addEventListener("drop", onDrop);

    apply(block.url);

    return [
      field("YouTube or Vimeo link", urlInput, { hint: "The id is pulled out of the link automatically." }),
      status,
      preview,
      field("Title", titleInput),
      drop,
    ];
  },

  quote(block, ctx) {
    return [
      field("Quote", textArea(block.text, (v) => {
        block.text = v;
        ctx.changed();
      }, { rows: 3, placeholder: "The words being quoted" })),
      field("Who said it", textInput(block.cite, (v) => {
        block.cite = v;
        ctx.changed();
      }, { placeholder: "Name, book, or a link's text" })),
    ];
  },

  code(block, ctx) {
    const ta = textArea(block.code, (v) => {
      block.code = v;
      ctx.changed();
    }, { rows: 8, spellcheck: "false", autocapitalize: "none", autocorrect: "off", placeholder: "Paste the snippet" });
    ta.classList.add("input--code");
    ta.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      e.preventDefault();
      const s = ta.selectionStart;
      const en = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + "  " + ta.value.slice(en);
      ta.selectionStart = ta.selectionEnd = s + 2;
      block.code = ta.value;
      ctx.changed();
    });

    const langs = ["bash", "python", "javascript", "json", "html", "css", "sql", "yaml", "ini", "diff"];
    const dl = el("datalist", { id: uid("langs") }, langs.map((l) => el("option", { value: l })));
    const langInput = textInput(block.lang, (v) => {
      block.lang = v;
      ctx.changed();
    }, { placeholder: "bash", list: dl.id, spellcheck: "false", autocapitalize: "none" });

    return [field("Language", langInput, { hint: "Shown as a label. Optional." }), dl, field("Code", ta)];
  },

  callout(block, ctx) {
    return [
      field("Tone", segmented("Callout tone", [
        { value: "note", label: "Note" },
        { value: "warn", label: "Careful" },
        { value: "success", label: "Good news" },
      ], block.tone || "note", (v) => {
        block.tone = v;
        ctx.changed();
        ctx.rerender();
      })),
      field("Text", textArea(block.text, (v) => {
        block.text = v;
        ctx.changed();
      }, { rows: 3, placeholder: "The thing worth pulling out of the prose" })),
    ];
  },

  card(block, ctx) {
    const pv = livePreview(block);
    const bump = () => {
      ctx.changed();
      pv.paint();
    };
    const picker = mediaField({
      mediaId: block.media_id,
      accept: ACCEPT_IMAGE,
      kind: "image",
      onPick: (m) => {
        block.media_id = m.id;
        ctx.changed();
        ctx.rerender();
      },
      onClear: () => {
        block.media_id = null;
        ctx.changed();
        ctx.rerender();
      },
    });

    return [
      el("div.widget-grid", {}, [
        el("div.widget-grid__fields", {}, [
          field("Title", textInput(block.title, (v) => {
            block.title = v;
            bump();
          }, { placeholder: "What the card is about" })),
          field("Body", textArea(block.body, (v) => {
            block.body = v;
            bump();
          }, { rows: 3, placeholder: "A sentence or two" })),
          field("Link", textInput(block.href, (v) => {
            block.href = v;
            bump();
          }, { placeholder: "https://… (optional)", inputmode: "url", spellcheck: "false", autocapitalize: "none" }), {
            hint: "With a link the whole card becomes clickable.",
          }),
          field("Style", segmented("Card style", [
            { value: "plain", label: "Plain" },
            { value: "feature", label: "Feature" },
          ], block.variant || "plain", (v) => {
            block.variant = v;
            bump();
          }), { hint: "Feature is larger, with the picture on top." }),
          el("p.field__label", { text: "Picture" }),
          picker,
        ]),
        pv,
      ]),
    ];
  },

  carousel(block, ctx) {
    block.slides = Array.isArray(block.slides) && block.slides.length ? block.slides : [];
    const pv = livePreview(block, "What the reader swipes through");
    const list = el("div.sublist");

    const bump = () => {
      ctx.changed();
      pv.paint();
    };

    const move = (from, to) => {
      if (to < 0 || to >= block.slides.length) return;
      const [s] = block.slides.splice(from, 1);
      block.slides.splice(to, 0, s);
      bump();
      paint();
      const btns = list.querySelectorAll(".subitem");
      const target = btns[to];
      if (target) target.querySelector(".icon-btn").focus();
    };

    const paint = () => {
      clear(list);
      if (!block.slides.length) {
        list.append(el("p.sublist__empty", { text: "No slides yet." }));
      }
      block.slides.forEach((slide, i) => {
        const picker = mediaField({
          mediaId: slide.media_id,
          accept: ACCEPT_IMAGE,
          kind: "image",
          onPick: (m) => {
            slide.media_id = m.id;
            bump();
            paint();
          },
          onClear: () => {
            slide.media_id = null;
            bump();
            paint();
          },
        });

        list.append(
          el("div.subitem", {}, [
            el("div.subitem__head", {}, [
              el("span.subitem__label", { text: "Slide " + (i + 1) + " of " + block.slides.length }),
              el("div.subitem__tools", {}, [
                iconBtn("up", "Move slide " + (i + 1) + " earlier", () => move(i, i - 1), { disabled: i === 0 }),
                iconBtn("down", "Move slide " + (i + 1) + " later", () => move(i, i + 1), {
                  disabled: i === block.slides.length - 1,
                }),
                iconBtn("copy", "Duplicate slide " + (i + 1), () => {
                  block.slides.splice(i + 1, 0, { ...slide });
                  bump();
                  paint();
                }),
                iconBtn("trash", "Delete slide " + (i + 1), () => {
                  block.slides.splice(i, 1);
                  bump();
                  paint();
                }),
              ]),
            ]),
            el("div.subitem__body", {}, [
              field("Title", textInput(slide.title, (v) => {
                slide.title = v;
                bump();
              }, { placeholder: "Slide title" })),
              field("Body", textArea(slide.body, (v) => {
                slide.body = v;
                bump();
              }, { rows: 2, placeholder: "Optional" })),
              field("Link", textInput(slide.href, (v) => {
                slide.href = v;
                bump();
              }, { placeholder: "https://… (optional)", inputmode: "url", spellcheck: "false" })),
              el("p.field__label", { text: "Picture" }),
              picker,
            ]),
          ]),
        );
      });
    };

    paint();

    return [
      list,
      el("button.btn.btn--block", {
        type: "button",
        html: icon("plus") + "<span>Add a slide</span>",
        onClick: () => {
          block.slides.push({ media_id: null, title: "", body: "", href: "" });
          bump();
          paint();
          const items = list.querySelectorAll(".subitem");
          const last = items[items.length - 1];
          if (last) last.querySelector("input").focus();
        },
      }),
      pv,
    ];
  },

  divider() {
    return [
      el("div.divider-demo", {}, [el("hr.r-hr")]),
      el("p.field__hint", { text: "A horizontal line. Nothing to configure." }),
    ];
  },
};

function galleryThumb(item) {
  const box = el("div.thumb.thumb--sm");
  if (item.media_id == null) {
    box.append(el("span.thumb__fallback", { html: icon("image") }));
    return box;
  }
  const img = el("img", { src: mediaUrl(item.media_id, { thumb: true }), alt: "" });
  img.addEventListener("error", () => box.replaceChildren(el("span.thumb__fallback", { html: icon("image") })));
  box.append(img);
  return box;
}

/**
 * Build the body of a block's editing panel.
 * ctx: { changed(), rerender(), setCover(mediaId) }
 */
/* ------------------------------------------------------------------ */
/* Design ideas                                                        */
/* ------------------------------------------------------------------ */

/**
 * The design picker: one tile per treatment, each a real miniature of THIS
 * block rendered with that design. Not an icon and not a mock-up - the same
 * renderer and the same stylesheet the published page uses, shrunk. So what
 * the tile shows is what gets published.
 */
function designPicker(block, ctx) {
  const options = designsFor(block.type);
  if (options.length < 2) return null;

  const row = el("div.designs__row", { role: "group", "aria-label": "Design ideas" });
  const host = el("div.designs", {}, [
    el("div.designs__head", {}, [
      el("span.designs__label", { text: "Design ideas" }),
      el("span.designs__hint", { text: "Pick how this block looks" }),
    ]),
    row,
  ]);

  const paint = () => {
    clear(row);
    const now = designOf(block);
    for (const opt of options) {
      const stage = el("div.designs__stage", {}, [el("div.prose", {}, [el("div.body")])]);
      let node = null;
      try {
        node = renderBlock({ ...block, design: opt.id });
      } catch {
        node = null;
      }
      const slot = stage.firstChild.firstChild;
      slot.append(node || el("p.designs__blank", { text: opt.label }));

      const btn = el(
        "button.designs__opt",
        {
          type: "button",
          "aria-pressed": String(now === opt.id),
          title: opt.hint,
        },
        [stage, el("span.designs__name", { text: opt.label })],
      );
      btn.addEventListener("click", () => {
        if (designOf(block) === opt.id) return;
        block.design = opt.id;
        ctx.changed();
        paint();
      });
      row.append(btn);
    }
  };

  paint();
  host.paint = paint;
  return host;
}

export function blockFields(block, ctx) {
  const fn = editors[block.type] || editors.paragraph;
  return el("div.block__fields", {}, [fn(block, ctx), designPicker(block, ctx)]);
}
