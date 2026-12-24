// The block editor. Owns one post: its title, summary, tags, cover and blocks.
// Autosaves through PUT /api/posts/:id and never claims a save that failed.

import { api, ApiError } from "../../shared/api.js";
import {
  el,
  clear,
  icon,
  iconBtn,
  field,
  toast,
  confirmDialog,
  debounce,
  uid,
  fmtDateTime,
} from "./dom.js";
import { BLOCK_TYPES, BLOCK_LABEL, createBlock, blockFields, blockIssues, blockSummary } from "./blocks.js";
import { renderPost } from "./preview.js";

const SUMMARY_TARGET = 200;
const AUTOSAVE_MS = 2000;

/* Only these fields exist per block type in docs/API.md. Anything the editor
   keeps for itself is dropped here, so the server only ever sees the contract. */
const BLOCK_FIELDS = {
  paragraph: ["html"],
  heading: ["level", "text"],
  image: ["media_id", "alt", "caption", "size"],
  gallery: ["items"],
  file: ["media_id", "label"],
  video: ["provider", "url", "embed_id", "title"],
  quote: ["text", "cite"],
  code: ["lang", "code"],
  callout: ["tone", "text"],
  card: ["title", "body", "href", "media_id", "variant"],
  carousel: ["slides"],
  divider: [],
};

function cleanBlocks(blocks) {
  return (blocks || []).map((b) => {
    const allowed = BLOCK_FIELDS[b.type];
    if (!allowed) return { type: b.type };
    const out = { type: b.type };
    for (const key of allowed) {
      let v = b[key];
      if (key === "items") v = (v || []).map((i) => ({ media_id: i.media_id ?? null, alt: i.alt || "", caption: i.caption || "" }));
      if (key === "slides")
        v = (v || []).map((s) => ({
          media_id: s.media_id ?? null,
          title: s.title || "",
          body: s.body || "",
          href: s.href || "",
        }));
      out[key] = v === undefined ? null : v;
    }
    return out;
  });
}

function key(block) {
  if (!block._key) Object.defineProperty(block, "_key", { value: uid("b"), enumerable: false, configurable: true });
  return block._key;
}

/* ------------------------------------------------------------------ */
/* Local safety copy                                                    */
/* ------------------------------------------------------------------ */

function localKey(id) {
  return "sh_admin_draft_" + id;
}

function saveLocal(id, data) {
  try {
    localStorage.setItem(localKey(id), JSON.stringify({ at: new Date().toISOString(), data }));
  } catch {
    /* quota or private mode: the editor still holds the content in memory */
  }
}

function readLocal(id) {
  try {
    const raw = localStorage.getItem(localKey(id));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function dropLocal(id) {
  try {
    localStorage.removeItem(localKey(id));
  } catch {
    /* nothing to do */
  }
}

/* ------------------------------------------------------------------ */
/* Editor                                                               */
/* ------------------------------------------------------------------ */

export function createEditor({ root, onExit, onPostChanged }) {
  let post = null;
  let dirty = false;
  let saveState = "idle"; // idle | saving | saved | error
  let saveMessage = "";
  let inFlight = null;
  let queued = false;
  let previewOpen = false;
  let dragKey = null;

  const nodes = {};

  /* ------------------------------ saving ------------------------------ */

  const payload = () => ({
    title: post.title ?? "",
    summary: post.summary ?? "",
    slug: post.slug ?? "",
    tags: post.tags ?? [],
    cover_media_id: post.cover_media_id ?? null,
    blocks: cleanBlocks(post.blocks),
  });

  function setSave(state, message = "") {
    saveState = state;
    saveMessage = message;
    paintSaveState();
  }

  function paintSaveState() {
    const n = nodes.save;
    if (!n) return;
    clear(n);
    n.className = "savestate savestate--" + saveState;
    const labels = {
      idle: dirty ? "Unsaved" : "Saved",
      saving: "Saving…",
      saved: "Saved",
      error: saveMessage || "Not saved",
    };
    if (saveState === "error") n.append(el("span.savestate__icon", { html: icon("warn") }));
    n.append(el("span.savestate__text", { text: labels[saveState] }));
    n.setAttribute("role", saveState === "error" ? "alert" : "status");
  }

  async function save({ silent = true } = {}) {
    if (!post || post.id == null) return false;
    if (inFlight) {
      queued = true;
      return false;
    }
    const body = payload();
    setSave("saving");
    inFlight = api(`/api/posts/${post.id}`, { method: "PUT", body, auth: true });
    try {
      const updated = await inFlight;
      inFlight = null;
      if (updated && typeof updated === "object") {
        // Keep server-side truths (slug, counts) without clobbering the buffer.
        if (updated.slug) post.slug = updated.slug;
        if (updated.published_at !== undefined) post.published_at = updated.published_at;
      }
      dirty = false;
      dropLocal(post.id);
      setSave("saved");
      onPostChanged && onPostChanged(post);
      if (queued) {
        queued = false;
        scheduleSave();
      }
      return true;
    } catch (err) {
      inFlight = null;
      queued = false;
      dirty = true;
      saveLocal(post.id, payload());
      const offline = err instanceof ApiError && err.offline;
      const slugClash = err && (err.status === 409 || err.code === "slug_taken");

      if (slugClash) {
        setSave("error", "Address already used");
        showSlugError(
          err.message || "Another post already uses that address. Change it and the save goes through.",
        );
        return false;
      }

      setSave("error", offline ? "Not saved — offline" : "Not saved");
      if (!silent || offline || err.status === 503) {
        toast(
          offline
            ? "The phone did not answer, so this is not saved. Your writing is still here and kept on this device — try again when it is awake."
            : err.status === 503
              ? err.message || "The phone is running but not fully configured, so it cannot save yet."
              : (err && err.message) || "The save failed.",
          { tone: "error", timeout: 8000 },
        );
      }
      return false;
    }
  }

  /** A slug clash is the one save failure the blogger can fix, so it is shown
   *  against the address field rather than as a passing toast. */
  function showSlugError(message) {
    const fold = root.querySelector(".foldout");
    if (fold) fold.open = true;
    if (nodes.slugError) {
      nodes.slugError.textContent = message;
      nodes.slugError.hidden = false;
    }
    if (nodes.slug) {
      nodes.slug.setAttribute("aria-invalid", "true");
      nodes.slug.focus();
      nodes.slug.select();
    }
    toast(message, { tone: "error", timeout: 8000 });
  }

  const scheduleSave = debounce(() => save({ silent: true }), AUTOSAVE_MS);
  const scheduleLocal = debounce(() => post && saveLocal(post.id, payload()), 700);
  const schedulePreview = debounce(() => paintPreview(), 250);

  function changed() {
    dirty = true;
    if (saveState !== "error") setSave("idle");
    else paintSaveState();
    scheduleLocal();
    scheduleSave();
    if (previewOpen) schedulePreview();
  }

  /* ------------------------------ blocks ------------------------------ */

  function moveBlock(from, to, announce = true) {
    if (to < 0 || to >= post.blocks.length) return;
    const [b] = post.blocks.splice(from, 1);
    post.blocks.splice(to, 0, b);
    changed();
    paintBlocks();
    const panel = nodes.blocks.querySelector('[data-key="' + key(b) + '"]');
    if (panel) {
      const grip = panel.querySelector(".block__grip");
      if (grip) grip.focus();
      panel.scrollIntoView({ block: "nearest" });
    }
    if (announce) {
      announceLive(BLOCK_LABEL[b.type] + " moved to position " + (to + 1) + " of " + post.blocks.length + ".");
    }
  }

  function announceLive(text) {
    const n = nodes.live;
    if (n) n.textContent = text;
  }

  function blockPanel(block, index) {
    const panel = el("article.block", {
      dataset: { key: key(block), index: String(index) },
      "aria-label": BLOCK_LABEL[block.type] + " block, position " + (index + 1),
    });

    const grip = el("button.block__grip", {
      type: "button",
      "aria-label": "Reorder " + BLOCK_LABEL[block.type] + ". Use the move buttons, or drag.",
      title: "Drag to reorder",
      html: icon("grip"),
    });
    // Drag only starts from the grip, so text selection inside fields still works.
    const arm = () => {
      panel.setAttribute("draggable", "true");
    };
    const disarm = () => panel.removeAttribute("draggable");
    grip.addEventListener("mousedown", arm);
    grip.addEventListener("touchstart", arm, { passive: true });
    grip.addEventListener("blur", disarm);
    panel.addEventListener("dragend", () => {
      disarm();
      panel.classList.remove("is-dragging");
      commitDomOrder();
    });
    panel.addEventListener("dragstart", (e) => {
      dragKey = key(block);
      panel.classList.add("is-dragging");
      try {
        e.dataTransfer.setData("text/plain", dragKey);
        e.dataTransfer.effectAllowed = "move";
      } catch {
        /* older browsers */
      }
    });

    const summary = blockSummary(block);
    const bar = el("div.block__bar", {}, [
      grip,
      el("span.block__type", { text: BLOCK_LABEL[block.type] }),
      summary ? el("span.block__hint", { text: summary }) : null,
      el("div.block__tools", {}, [
        iconBtn("up", "Move " + BLOCK_LABEL[block.type] + " up", () => moveBlock(index, index - 1), {
          disabled: index === 0,
        }),
        iconBtn("down", "Move " + BLOCK_LABEL[block.type] + " down", () => moveBlock(index, index + 1), {
          disabled: index === post.blocks.length - 1,
        }),
        iconBtn("copy", "Duplicate " + BLOCK_LABEL[block.type], () => {
          const copy = JSON.parse(JSON.stringify(cleanBlocks([block])[0]));
          post.blocks.splice(index + 1, 0, copy);
          changed();
          paintBlocks();
          announceLive(BLOCK_LABEL[block.type] + " duplicated at position " + (index + 2) + ".");
        }),
        iconBtn("trash", "Delete " + BLOCK_LABEL[block.type], async () => {
          const ok = await confirmDialog({
            title: "Delete this " + BLOCK_LABEL[block.type].toLowerCase() + "?",
            body: summary ? "It starts “" + summary + "”." : "It is empty.",
            confirmLabel: "Delete it",
            cancelLabel: "Keep it",
          });
          if (!ok) return;
          post.blocks.splice(index, 1);
          changed();
          paintBlocks();
          announceLive(BLOCK_LABEL[block.type] + " deleted.");
        }),
      ]),
    ]);

    const ctx = {
      changed,
      rerender: () => paintBlocks(),
      setCover: (mediaId) => {
        post.cover_media_id = mediaId;
        changed();
        toast("This picture is now the post's cover.", { tone: "ok" });
      },
    };

    panel.append(bar, blockFields(block, ctx));
    return panel;
  }

  function commitDomOrder() {
    const order = Array.from(nodes.blocks.querySelectorAll(".block")).map((n) => n.dataset.key);
    if (!order.length) return;
    const byKey = new Map(post.blocks.map((b) => [key(b), b]));
    const next = order.map((k) => byKey.get(k)).filter(Boolean);
    if (next.length !== post.blocks.length) return;
    const same = next.every((b, i) => b === post.blocks[i]);
    if (same) return;
    post.blocks = next;
    changed();
    paintBlocks();
  }

  function paintBlocks() {
    const host = nodes.blocks;
    clear(host);
    if (!post.blocks.length) {
      host.append(
        el("div.empty", {}, [
          el("p.empty__h", { text: "The post has no blocks yet." }),
          el("p.empty__p", { text: "Start with a paragraph, then add pictures, cards or a carousel." }),
          el("button.btn.btn--primary", {
            type: "button",
            text: "Add the first block",
            onClick: () => openPicker(0),
          }),
        ]),
      );
      return;
    }
    post.blocks.forEach((b, i) => {
      host.append(insertRow(i));
      host.append(blockPanel(b, i));
    });
    host.append(insertRow(post.blocks.length, true));
  }

  function insertRow(index, last = false) {
    return el("div.insert" + (last ? ".insert--last" : ""), {}, [
      el("button.insert__btn", {
        type: "button",
        html: icon("plus") + "<span>" + (last ? "Add a block" : "Insert here") + "</span>",
        "aria-label": last ? "Add a block at the end" : "Insert a block at position " + (index + 1),
        onClick: () => openPicker(index),
      }),
    ]);
  }

  /* --------------------------- block picker --------------------------- */

  function openPicker(index) {
    const dlg = el("dialog.sheet.sheet--picker");
    const groups = [...new Set(BLOCK_TYPES.map((b) => b.group))];
    const body = [
      el("div.sheet__head", {}, [
        el("h2.sheet__h", { text: "Add a block" }),
        el("button.icon-btn", {
          type: "button",
          "aria-label": "Close",
          html: icon("x"),
          onClick: () => dlg.close(),
        }),
      ]),
    ];
    groups.forEach((g) => {
      body.push(el("h3.sheet__group", { text: g }));
      const grid = el("div.picker");
      BLOCK_TYPES.filter((b) => b.group === g).forEach((t) => {
        grid.append(
          el("button.picker__item", {
            type: "button",
            onClick: () => {
              const block = createBlock(t.type);
              key(block);
              post.blocks.splice(index, 0, block);
              changed();
              dlg.close();
              paintBlocks();
              const panel = nodes.blocks.querySelector('[data-key="' + key(block) + '"]');
              if (panel) {
                panel.scrollIntoView({ block: "center", behavior: "smooth" });
                const first = panel.querySelector("input, textarea, [contenteditable], button.btn");
                if (first) first.focus();
              }
              announceLive(t.label + " added at position " + (index + 1) + ".");
            },
          }, [
            el("span.picker__name", { text: t.label }),
            el("span.picker__blurb", { text: t.blurb }),
          ]),
        );
      });
      body.push(grid);
    });
    dlg.append(el("div.sheet__in", {}, body));
    dlg.addEventListener("close", () => dlg.remove());
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.close();
    });
    document.body.append(dlg);
    dlg.showModal();
    const firstItem = dlg.querySelector(".picker__item");
    if (firstItem) firstItem.focus();
  }

  /* ------------------------------ preview ----------------------------- */

  function paintPreview() {
    const host = nodes.preview;
    if (!host) return;
    clear(host);
    host.append(
      el("div.preview__head", {}, [
        el("span.preview__label", { text: "Reader's view" }),
        iconBtn("x", "Close the preview", () => togglePreview(false)),
      ]),
    );
    const stage = el("div.preview__stage");
    stage.append(renderPost({ ...post, blocks: cleanBlocks(post.blocks) }));
    host.append(stage);
  }

  function togglePreview(next = !previewOpen) {
    previewOpen = next;
    root.firstChild.classList.toggle("is-preview", previewOpen);
    nodes.previewBtn.setAttribute("aria-pressed", String(previewOpen));
    nodes.preview.hidden = !previewOpen;
    if (previewOpen) paintPreview();
  }

  /* ------------------------------ publish ----------------------------- */

  async function doPublish() {
    const blocking = [];
    if (!String(post.title || "").trim()) blocking.push("The post has no title.");
    if (!String(post.summary || "").trim()) blocking.push("The summary is empty — it is what readers see in the list.");

    if (blocking.length) {
      await confirmDialog({
        title: "Not ready to publish",
        list: blocking,
        confirmLabel: "Fix it",
        cancelLabel: "Close",
        tone: "primary",
      });
      const target = !String(post.title || "").trim() ? nodes.title : nodes.summary;
      target.focus();
      return;
    }

    const warnings = blockIssues(post.blocks);
    if (warnings.length) {
      const ok = await confirmDialog({
        title: "Publish with " + warnings.length + " thing" + (warnings.length === 1 ? "" : "s") + " unfinished?",
        body: "Readers will still see the post. Alt text matters most — it is what people using a screen reader get.",
        list: warnings,
        confirmLabel: "Publish anyway",
        cancelLabel: "Go back and fix",
        tone: "primary",
      });
      if (!ok) return;
    }

    const saved = await save({ silent: false });
    if (!saved && dirty) {
      toast("Publishing stopped: the last change could not be saved.", { tone: "error" });
      return;
    }
    try {
      const res = await api(`/api/posts/${post.id}/publish`, { method: "POST", auth: true });
      post.published_at = (res && res.published_at) || new Date().toISOString();
      paintHeader();
      onPostChanged && onPostChanged(post);
      toast("Published.", { tone: "ok" });
    } catch (err) {
      // The backend answers 422 naming whichever of title/summary is missing.
      // Put that where the blogger can act on it.
      if (err.status === 422) {
        const says = String(err.message || "").toLowerCase();
        const wantsSummary = says.includes("summary");
        const wantsTitle = says.includes("title");
        await confirmDialog({
          title: "Not ready to publish",
          body: err.message,
          confirmLabel: "Fix it",
          cancelLabel: "Close",
          tone: "primary",
        });
        const target = wantsTitle && !wantsSummary ? nodes.title : wantsSummary ? nodes.summary : nodes.title;
        if (target) {
          target.scrollIntoView({ block: "center" });
          target.focus();
        }
        return;
      }
      if (err.status === 409 || err.code === "slug_taken") {
        showSlugError(err.message || "Another post already uses that address.");
        return;
      }
      toast(
        err.offline
          ? "The phone did not answer, so the post is not published. Nothing was lost."
          : err.message || "Publishing failed.",
        { tone: "error", timeout: 8000 },
      );
    }
  }

  async function doUnpublish() {
    const ok = await confirmDialog({
      title: "Take this post down?",
      body: "It goes back to being a draft. Comments and hearts are kept.",
      confirmLabel: "Unpublish",
      cancelLabel: "Leave it up",
      tone: "primary",
    });
    if (!ok) return;
    try {
      await api(`/api/posts/${post.id}/unpublish`, { method: "POST", auth: true });
      post.published_at = null;
      paintHeader();
      onPostChanged && onPostChanged(post);
      toast("Unpublished. It is a draft again.", { tone: "ok" });
    } catch (err) {
      toast(err.message || "Could not unpublish.", { tone: "error", timeout: 8000 });
    }
  }

  /* ------------------------------ header ------------------------------ */

  function paintHeader() {
    const bar = nodes.bar;
    clear(bar);
    const published = !!post.published_at;
    nodes.save = el("span.savestate");
    nodes.previewBtn = el("button.icon-btn.icon-btn--toggle", {
      type: "button",
      "aria-label": "Preview as a reader",
      "aria-pressed": String(previewOpen),
      title: "Preview",
      html: icon("eye"),
      onClick: () => togglePreview(),
    });

    bar.append(
      iconBtn("back", "Back to the post list", () => onExit()),
      el("div.editor__state", {}, [
        el("span.badge.badge--" + (published ? "live" : "draft"), { text: published ? "Published" : "Draft" }),
        nodes.save,
      ]),
      el("div.editor__acts", {}, [
        nodes.previewBtn,
        published
          ? el("button.btn", { type: "button", text: "Unpublish", onClick: doUnpublish })
          : el("button.btn.btn--primary", { type: "button", text: "Publish", onClick: doPublish }),
      ]),
    );
    paintSaveState();
  }

  /* ------------------------------- meta ------------------------------- */

  function paintMeta() {
    const host = nodes.meta;
    clear(host);

    const title = el("textarea.titlefield", {
      rows: 1,
      placeholder: "Post title",
      "aria-label": "Post title",
      spellcheck: "true",
    });
    title.value = post.title || "";
    const autoGrow = () => {
      title.style.height = "auto";
      title.style.height = title.scrollHeight + "px";
    };
    title.addEventListener("input", () => {
      post.title = title.value.replace(/\n/g, " ");
      autoGrow();
      changed();
    });
    title.addEventListener("keydown", (e) => {
      if (e.key === "Enter") e.preventDefault();
    });
    requestAnimationFrame(autoGrow);
    nodes.title = title;

    const count = el("span.counter");
    const summary = el("textarea.input.input--area.summaryfield", {
      rows: 3,
      placeholder: "Two sentences. This is the whole pitch in the post list — write it like it is the only thing people read, because often it is.",
      "aria-describedby": "summary-count",
    });
    summary.id = "post-summary";
    summary.value = post.summary || "";
    const paintCount = () => {
      const n = summary.value.length;
      count.textContent = n + " / " + SUMMARY_TARGET;
      count.className = "counter" + (n > SUMMARY_TARGET ? " counter--over" : n > SUMMARY_TARGET * 0.85 ? " counter--near" : "");
    };
    summary.addEventListener("input", () => {
      post.summary = summary.value;
      paintCount();
      changed();
    });
    paintCount();
    nodes.summary = summary;

    const summaryBlock = el("div.field.field--summary", {}, [
      el("div.field__row", {}, [
        el("label.field__label.field__label--strong", { for: "post-summary", text: "Summary" }),
        el("span.counter-wrap", { id: "summary-count" }, [count]),
      ]),
      summary,
      el("p.field__hint", { text: "Readers decide from this line whether to open the post." }),
    ]);

    host.append(el("div.metapanel", {}, [title, summaryBlock, tagEditor(), detailsPanel()]));
  }

  function tagEditor() {
    post.tags = Array.isArray(post.tags) ? post.tags : [];
    const chips = el("div.chips");
    const input = el("input.input.input--chip", {
      type: "text",
      placeholder: "Add a tag and press Enter",
      "aria-label": "Add a tag",
      autocapitalize: "none",
      spellcheck: "false",
    });

    const paint = () => {
      clear(chips);
      post.tags.forEach((t, i) => {
        chips.append(
          el("span.chip", {}, [
            el("span.chip__text", { text: t }),
            el("button.chip__x", {
              type: "button",
              "aria-label": "Remove tag " + t,
              html: icon("x"),
              onClick: () => {
                post.tags.splice(i, 1);
                changed();
                paint();
              },
            }),
          ]),
        );
      });
      if (!post.tags.length) chips.append(el("span.chips__empty", { text: "No tags yet." }));
    };

    const add = () => {
      const raw = input.value.trim().replace(/^#/, "");
      if (!raw) return;
      raw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
        .forEach((t) => {
          if (!post.tags.includes(t) && post.tags.length < 8) post.tags.push(t);
        });
      input.value = "";
      changed();
      paint();
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === ",") {
        e.preventDefault();
        add();
      } else if (e.key === "Backspace" && !input.value && post.tags.length) {
        post.tags.pop();
        changed();
        paint();
      }
    });
    input.addEventListener("blur", add);

    paint();
    return el("div.field", {}, [
      el("label.field__label", { for: input.id || (input.id = "post-tags"), text: "Tags" }),
      chips,
      input,
      el("p.field__hint", { text: "Up to eight. Lower case, no hash." }),
    ]);
  }

  function detailsPanel() {
    const slug = el("input.input", {
      type: "text",
      value: post.slug || "",
      spellcheck: "false",
      autocapitalize: "none",
      "aria-label": "Address",
    });
    nodes.slug = slug;
    nodes.slugError = el("p.field-error", { role: "alert", hidden: true });
    slug.addEventListener("input", () => {
      post.slug = slug.value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      nodes.slugError.hidden = true;
      slug.removeAttribute("aria-invalid");
      changed();
    });
    slug.addEventListener("blur", () => {
      slug.value = post.slug || "";
    });

    const coverLine = el("p.field__hint", {
      text: post.cover_media_id != null ? "Cover: media " + post.cover_media_id : "No cover picture. Pick one from any image block.",
    });

    const clearCover = el("button.btn.btn--small", {
      type: "button",
      text: "Clear cover",
      onClick: () => {
        post.cover_media_id = null;
        coverLine.textContent = "No cover picture. Pick one from any image block.";
        changed();
      },
    });

    return el("details.foldout", {}, [
      el("summary.foldout__summary", { text: "Address and cover" }),
      el("div.foldout__body", {}, [
        field("Address", slug, { hint: "The last part of the post's web address." }),
        nodes.slugError,
        el("div.field", {}, [el("span.field__label", { text: "Cover picture" }), coverLine, clearCover]),
      ]),
    ]);
  }

  /* ------------------------------- mount ------------------------------ */

  function mount(loaded) {
    post = loaded;
    post.blocks = Array.isArray(post.blocks) ? post.blocks : [];
    post.blocks.forEach(key);
    dirty = false;
    previewOpen = false;

    clear(root);
    const shell = el("div.editor");
    nodes.bar = el("div.editor__bar");
    nodes.meta = el("div.editor__meta");
    nodes.blocks = el("div.editor__blocks");
    nodes.preview = el("aside.preview", { hidden: true, "aria-label": "Reader's view" });
    nodes.live = el("p.visually-hidden", { role: "status", "aria-live": "polite" });
    nodes.restore = el("div.restore-slot");

    const main = el("div.editor__main", {}, [nodes.restore, nodes.meta, nodes.blocks]);
    shell.append(nodes.bar, el("div.editor__cols", {}, [main, nodes.preview]), nodes.live);
    root.append(shell);

    paintHeader();
    paintMeta();
    paintBlocks();
    wireDropTargets();
    offerRestore();
  }

  function wireDropTargets() {
    nodes.blocks.addEventListener("dragover", (e) => {
      if (!dragKey) return;
      e.preventDefault();
      const dragged = nodes.blocks.querySelector('[data-key="' + dragKey + '"]');
      if (!dragged) return;
      const over = e.target.closest ? e.target.closest(".block") : null;
      if (!over || over === dragged) return;
      const rect = over.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      over.parentNode.insertBefore(dragged, after ? over.nextSibling : over);
    });
    nodes.blocks.addEventListener("drop", (e) => {
      if (!dragKey) return;
      e.preventDefault();
      dragKey = null;
      commitDomOrder();
    });
  }

  function offerRestore() {
    const local = readLocal(post.id);
    if (!local || !local.data) return;
    const sameTitle = (local.data.title || "") === (post.title || "");
    const sameBlocks = JSON.stringify(local.data.blocks || []) === JSON.stringify(cleanBlocks(post.blocks));
    if (sameTitle && sameBlocks) {
      dropLocal(post.id);
      return;
    }
    const banner = el("div.restore", { role: "alert" }, [
      el("div.restore__body", {}, [
        el("p.restore__h", { text: "There are changes on this device that never reached the phone." }),
        el("p.restore__p", { text: "Last kept " + fmtDateTime(local.at) + ". Restoring replaces what is in the editor now." }),
      ]),
      el("div.restore__acts", {}, [
        el("button.btn.btn--primary", {
          type: "button",
          text: "Restore them",
          onClick: () => {
            Object.assign(post, local.data);
            post.blocks = (local.data.blocks || []).map((b) => {
              key(b);
              return b;
            });
            clear(nodes.restore);
            paintMeta();
            paintBlocks();
            dirty = true;
            setSave("idle");
            toast("Restored. Saving to the phone now.", { tone: "ok" });
            scheduleSave();
          },
        }),
        el("button.btn", {
          type: "button",
          text: "Discard them",
          onClick: () => {
            dropLocal(post.id);
            clear(nodes.restore);
          },
        }),
      ]),
    ]);
    clear(nodes.restore);
    nodes.restore.append(banner);
  }

  /* ------------------------------ public ------------------------------ */

  return {
    mount,
    get dirty() {
      return dirty;
    },
    get post() {
      return post;
    },
    flush: () => {
      scheduleSave.cancel();
      return save({ silent: false });
    },
    destroy: () => {
      scheduleSave.cancel();
      scheduleLocal.cancel();
      schedulePreview.cancel();
      if (post && dirty) saveLocal(post.id, payload());
    },
  };
}

export { cleanBlocks };
