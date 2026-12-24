// Rich text limited to exactly what the backend keeps: b i em strong a code br.
// Anything the blogger pastes or the browser invents is reduced to that subset
// before it ever reaches the `blocks` JSON, so what is typed is what is stored.

import { el, icon, toast, uid } from "./dom.js";

export const ALLOWED_TAGS = ["B", "I", "EM", "STRONG", "A", "CODE", "BR"];

/** Block-level tags that become a line break when flattened. */
const BLOCKISH = new Set([
  "P",
  "DIV",
  "LI",
  "BR",
  "TR",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "SECTION",
  "ARTICLE",
]);

const DROP_ENTIRELY = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "IFRAME", "OBJECT", "TEMPLATE"]);

/** Map the tags browsers emit to the ones the server keeps. */
const REMAP = { STRIKE: null, S: null, U: null, FONT: null, SPAN: null, MARK: null, KBD: "CODE", SAMP: "CODE", TT: "CODE", VAR: "I" };

function safeHref(raw) {
  const href = String(raw || "").trim();
  if (!href) return null;
  if (/^(https?:|mailto:)/i.test(href)) return href;
  if (/^(\/|#)/.test(href)) return href;
  if (/^[\w.-]+\.[a-z]{2,}(\/|$|\?)/i.test(href)) return "https://" + href;
  return null; // javascript:, data:, anything else
}

/**
 * Sanitize an HTML fragment down to the allowed inline subset.
 * Returns a string safe to store in a paragraph block's `html`.
 */
export function sanitizeInline(html) {
  const host = document.createElement("div");
  host.innerHTML = String(html ?? "");
  const out = [];
  walk(host, out, { inCode: false, inLink: false });
  return normalise(out.join(""));
}

function escapeText(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function walk(node, out, ctx) {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      out.push(escapeText(child.nodeValue.replace(/ /g, " ")));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    let tag = child.tagName.toUpperCase();
    if (DROP_ENTIRELY.has(tag)) continue;
    if (tag in REMAP) tag = REMAP[tag];

    if (tag === "BR") {
      out.push("<br>");
      continue;
    }

    if (tag && ALLOWED_TAGS.includes(tag)) {
      if (tag === "A") {
        const href = safeHref(child.getAttribute("href"));
        if (!href) {
          walk(child, out, ctx);
          continue;
        }
        // The backend's sanitizer adds rel="noopener noreferrer"; emitting the
        // same thing here keeps the stored html and the editor's html identical,
        // so autosave never ships a pointless diff.
        out.push(
          '<a href="' + escapeText(href).replace(/"/g, "&quot;") + '" rel="noopener noreferrer">',
        );
        walk(child, out, { ...ctx, inLink: true });
        out.push("</a>");
        continue;
      }
      // Never nest identical emphasis, and never nest anything inside code.
      if (ctx.inCode && tag === "CODE") {
        walk(child, out, ctx);
        continue;
      }
      const lower = tag.toLowerCase();
      out.push("<" + lower + ">");
      walk(child, out, { ...ctx, inCode: ctx.inCode || tag === "CODE" });
      out.push("</" + lower + ">");
      continue;
    }

    // Unknown or disallowed wrapper: keep the words, keep the line structure.
    const isBlock = BLOCKISH.has(child.tagName.toUpperCase());
    if (isBlock && out.length && !/<br>$/.test(out[out.length - 1])) out.push("<br>");
    walk(child, out, ctx);
    if (isBlock) out.push("<br>");
  }
}

function normalise(html) {
  return html
    .replace(/(<br>\s*){3,}/g, "<br><br>")
    .replace(/^(\s*<br>)+/, "")
    .replace(/(<br>\s*)+$/, "")
    .replace(/<(b|i|em|strong|code)><\/\1>/g, "")
    .trim();
}

/** Plain text from a paragraph's html, for counts and previews. */
export function htmlToText(html) {
  const host = document.createElement("div");
  host.innerHTML = String(html ?? "").replace(/<br\s*\/?>/gi, "\n");
  return host.textContent || "";
}

/* ------------------------------------------------------------------ */
/* The editable surface                                                */
/* ------------------------------------------------------------------ */

/**
 * Rich text editor for a paragraph block.
 * onChange receives sanitized html. The DOM is re-sanitized on blur so the
 * visible content and the stored content can never drift apart.
 */
export function richText({ value = "", onChange, placeholder = "Write…", label = "Paragraph" }) {
  const id = uid("rt");
  const surface = el("div.rt__surface", {
    contenteditable: "true",
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": label,
    "data-placeholder": placeholder,
    id,
  });
  surface.innerHTML = sanitizeInline(value);

  const emit = () => onChange(sanitizeInline(surface.innerHTML));

  const cmd = (name) => {
    surface.focus();
    try {
      document.execCommand(name, false, null);
    } catch {
      /* execCommand is deprecated but still the only no-library option */
    }
    emit();
  };

  const wrapSelection = (tagName) => {
    surface.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!surface.contains(range.commonAncestorContainer)) return;
    const wrapper = document.createElement(tagName);
    try {
      wrapper.appendChild(range.extractContents());
      if (!wrapper.textContent) wrapper.textContent = " ";
      range.insertNode(wrapper);
      sel.removeAllRanges();
      const after = document.createRange();
      after.selectNodeContents(wrapper);
      sel.addRange(after);
    } catch {
      return;
    }
    emit();
  };

  // Link editing is an inline row rather than a window.prompt: the prompt
  // steals focus, cannot be styled, and on a phone it is a modal interruption
  // in the middle of a sentence.
  let savedRange = null;

  const linkInput = el("input.input.rt__linkinput", {
    type: "url",
    placeholder: "https://…",
    inputmode: "url",
    spellcheck: "false",
    autocapitalize: "none",
    "aria-label": "Link address",
  });

  const closeLinkRow = (refocus = true) => {
    linkRow.hidden = true;
    linkInput.value = "";
    if (refocus) restoreSelection();
  };

  const applyLink = () => {
    const href = safeHref(linkInput.value);
    if (!href) {
      toast("That address will not open in a browser. Use https://, mailto: or a path like /about.", {
        tone: "error",
      });
      linkInput.focus();
      return;
    }
    restoreSelection();
    const sel = window.getSelection();
    const a = document.createElement("a");
    a.setAttribute("href", href);
    if (savedRange && String(savedRange).length) {
      try {
        a.appendChild(savedRange.extractContents());
        savedRange.insertNode(a);
      } catch {
        closeLinkRow();
        return;
      }
    } else {
      a.textContent = href.replace(/^https?:\/\//, "").replace(/^mailto:/, "");
      if (savedRange) savedRange.insertNode(a);
      else surface.append(a);
    }
    if (sel) {
      sel.removeAllRanges();
      const after = document.createRange();
      after.setStartAfter(a);
      after.collapse(true);
      sel.addRange(after);
    }
    linkRow.hidden = true;
    linkInput.value = "";
    emit();
  };

  const linkRow = el("div.rt__linkrow", { hidden: true }, [
    linkInput,
    el("button.btn.btn--small.btn--primary", { type: "button", text: "Link it", onClick: applyLink }),
    el("button.btn.btn--small", { type: "button", text: "Cancel", onClick: () => closeLinkRow() }),
  ]);

  linkInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      applyLink();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeLinkRow();
    }
  });

  function restoreSelection() {
    surface.focus();
    if (!savedRange) return;
    const sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    sel.addRange(savedRange);
  }

  const addLink = () => {
    const sel = window.getSelection();
    savedRange =
      sel && sel.rangeCount && surface.contains(sel.getRangeAt(0).commonAncestorContainer)
        ? sel.getRangeAt(0).cloneRange()
        : null;
    linkRow.hidden = false;
    linkInput.focus();
  };

  const clearFormatting = () => {
    const text = htmlToText(surface.innerHTML);
    surface.textContent = text;
    emit();
  };

  const tool = (glyph, title, action, iconName) => {
    const btn = el("button.rt__btn", {
      type: "button",
      title,
      "aria-label": title,
      onClick: action,
      ...(iconName ? { html: icon(iconName) } : { html: glyph }),
    });
    // Keep the caret where it is: pressing a format button must not blur the
    // editable surface, or the selection is lost and text lands in the wrong
    // place.
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    return btn;
  };

  const bar = el("div.rt__bar", { role: "toolbar", "aria-label": "Text formatting" }, [
    tool("<b>B</b>", "Bold", () => cmd("bold")),
    tool("<i>I</i>", "Italic", () => cmd("italic")),
    tool("<code>&lt;&gt;</code>", "Inline code", () => wrapSelection("code")),
    tool(null, "Add a link", addLink, "link"),
    tool("<span>Plain</span>", "Remove formatting", clearFormatting),
  ]);

  // Paste: strip everything the server would strip, before it lands.
  surface.addEventListener("paste", (e) => {
    e.preventDefault();
    const dt = e.clipboardData;
    if (!dt) return;
    const html = dt.getData("text/html");
    const text = dt.getData("text/plain");
    const clean = html ? sanitizeInline(html) : escapeText(text || "").replace(/\r?\n/g, "<br>");
    insertHtmlAtCaret(clean, surface);
    emit();
  });

  surface.addEventListener("drop", (e) => {
    // Files belong in an image/file/gallery block, not in prose.
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) e.preventDefault();
  });

  surface.addEventListener("input", emit);
  surface.addEventListener("blur", () => {
    // Re-sanitize on blur so what is shown and what is stored cannot drift,
    // but only touch the DOM when it actually changes - rewriting innerHTML
    // moves the caret.
    const clean = sanitizeInline(surface.innerHTML);
    if (clean !== surface.innerHTML && document.activeElement !== surface) {
      surface.innerHTML = clean;
    }
    onChange(clean);
  });

  surface.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "b") {
      e.preventDefault();
      cmd("bold");
    } else if (mod && e.key.toLowerCase() === "i") {
      e.preventDefault();
      cmd("italic");
    } else if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      addLink();
    } else if (e.key === "Enter" && !e.shiftKey) {
      // A paragraph block is one paragraph. Enter is a line break inside it.
      e.preventDefault();
      insertHtmlAtCaret("<br>", surface);
      emit();
    }
  });

  return el("div.rt", {}, [bar, linkRow, surface]);
}

function insertHtmlAtCaret(html, surface = null) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  let range = sel.getRangeAt(0);
  // If the caret is not actually inside this editor, put the text at the end
  // rather than wherever the browser last left it.
  if (surface && !surface.contains(range.commonAncestorContainer)) {
    range = document.createRange();
    range.selectNodeContents(surface);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  range.deleteContents();
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const frag = tpl.content;
  const last = frag.lastChild;
  range.insertNode(frag);
  if (last) {
    const after = document.createRange();
    after.setStartAfter(last);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  }
}
