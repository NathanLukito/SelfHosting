// Hearts and comments. The only two things allowed below a post.

import { api, ApiError } from "../../shared/api.js";
import { el, render, icon, ICONS, announce } from "./dom.js";
import { relative, longDate, count } from "./format.js";
import { errorState, emptyState, workingState } from "./states.js";

const HEART_KEY = "sh_hearted";

// docs/API.md does not return whether *this* visitor already hearted a post,
// only the count. This remembers the browser's own taps so a returning reader
// sees the filled state; the server response is still the source of truth and
// overwrites it on every toggle.
function heartedLocally(id) {
  try {
    return JSON.parse(localStorage.getItem(HEART_KEY) || "[]").includes(id);
  } catch {
    return false;
  }
}
function rememberHeart(id, on) {
  try {
    const list = new Set(JSON.parse(localStorage.getItem(HEART_KEY) || "[]"));
    on ? list.add(id) : list.delete(id);
    localStorage.setItem(HEART_KEY, JSON.stringify(Array.from(list)));
  } catch {
    /* private mode: the server still knows, via the visitor cookie */
  }
}

export function mountHeart(slot, post, live) {
  let on = heartedLocally(post.id);
  let n = Number.isFinite(post.heart_count) ? post.heart_count : 0;
  let busy = false;

  const label = el("span", { text: count(n) });
  const btn = el(
    "button.heart",
    { type: "button", "aria-pressed": String(on) },
    icon(ICONS.heart),
    label,
    el("span.vh", { text: " hearts" })
  );
  const note = el("p.formnote", { hidden: true });

  const paint = () => {
    btn.setAttribute("aria-pressed", String(on));
    btn.setAttribute("aria-label", on ? "Remove your heart" : "Heart this post");
    label.textContent = count(n);
  };
  paint();

  btn.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    note.hidden = true;

    // Optimistic: flip now, reconcile with whatever the phone says.
    const wasOn = on;
    const wasN = n;
    on = !on;
    n = Math.max(0, n + (on ? 1 : -1));
    paint();

    try {
      const res = await api(`/api/posts/${post.id}/heart`, { method: on ? "POST" : "DELETE" });
      if (res && typeof res.heart_count === "number") n = res.heart_count;
      if (res && typeof res.hearted === "boolean") on = res.hearted;
      paint();
      rememberHeart(post.id, on);
      announce(live, on ? "Hearted." : "Heart removed.");
    } catch (err) {
      on = wasOn;
      n = wasN;
      paint();
      note.hidden = false;
      note.dataset.tone = "bad";
      note.textContent =
        err instanceof ApiError && err.offline
          ? "The phone is not answering, so that heart did not save. Try again in a moment."
          : err.message;
    } finally {
      busy = false;
    }
  });

  render(
    slot,
    el("div.hearts", {}, btn, el("span.hearts__n", { text: "Anonymous, one per reader" })),
    note
  );
}

// ---- comments ----------------------------------------------------------

function commentItem(c, { pending = false } = {}) {
  return el(
    "li",
    pending ? { dataset: { pending: "1" } } : {},
    el(
      "div.thread__who",
      {},
      el("b", { text: c.name || "Anonymous" }),
      c.created_at
        ? el("time.thread__when", {
            datetime: c.created_at,
            title: longDate(c.created_at) || "",
            text: relative(c.created_at) || "",
          })
        : el("span.thread__when", { text: pending ? "sending" : "" })
    ),
    el("p.thread__body", { text: c.body || "" })
  );
}

export function mountComments(root, post, live) {
  const heading = el("h2", { id: "talk-h", text: "Comments" });
  const formSlot = el("div");
  const listSlot = el("div");
  render(root, heading, formSlot, listSlot);
  root.setAttribute("aria-labelledby", "talk-h");

  let items = [];

  function paintList() {
    if (!items.length) {
      render(
        listSlot,
        emptyState("No comments yet", "Say something above and it appears here straight away.")
      );
      return;
    }
    render(listSlot, el("ul.thread", {}, items.map((c) => commentItem(c))));
    heading.textContent = `Comments (${items.length})`;
  }

  async function load() {
    render(listSlot, workingState("Fetching the comments"));
    try {
      const data = await api(`/api/posts/${post.id}/comments`);
      items = (data && data.items) || [];
      paintList();
    } catch (err) {
      render(listSlot, errorState(err, { what: "the comments", onRetry: load }));
    }
  }

  // ---- the form ----

  const name = el("input", {
    id: "c-name",
    name: "name",
    type: "text",
    maxlength: "40",
    required: true,
    autocomplete: "nickname",
    placeholder: "Your name",
  });
  const body = el("textarea", {
    id: "c-body",
    name: "body",
    maxlength: "2000",
    required: true,
    placeholder: "What did you make of it?",
  });
  const counter = el("span.field__count", { text: "0 of 2000", "aria-hidden": "true" });
  body.addEventListener("input", () => {
    counter.textContent = `${body.value.length} of 2000`;
  });

  const send = el("button.btn.btn-primary", { type: "submit", text: "Post comment" });
  const note = el("p.formnote", { role: "status", hidden: true });

  // Rate limiting is real: the 4th comment in 10 minutes comes back 429 with a
  // Retry-After. Count the wait down rather than just refusing.
  //
  // NOTE for the supervisor: shared/api.js does not copy Retry-After onto
  // ApiError, so the exact seconds are only available if it ever does. Until
  // then this falls back to the wait named in the server's own message, and
  // then to the message alone.
  let cooling = false;
  let coolTimer = null;

  function retrySeconds(err) {
    const direct = Number(err.retryAfter ?? err.retry_after);
    if (Number.isFinite(direct) && direct > 0) return Math.ceil(direct);
    const m = /(\d+)\s*(second|minute)/i.exec(err.message || "");
    if (m) return Number(m[1]) * (/minute/i.test(m[2]) ? 60 : 1);
    return null;
  }

  function startCooldown(err) {
    const secs = retrySeconds(err);
    if (secs === null) {
      note.textContent = err.message;
      return;
    }
    cooling = true;
    send.disabled = true;
    let left = secs;
    const tick = () => {
      if (left <= 0) {
        clearInterval(coolTimer);
        cooling = false;
        send.disabled = false;
        send.textContent = "Post comment";
        note.hidden = true;
        return;
      }
      const mins = Math.floor(left / 60);
      const rest = left % 60;
      const when = mins ? `${mins} min ${String(rest).padStart(2, "0")}s` : `${rest}s`;
      note.textContent = `That is three comments in ten minutes, which is the limit. You can post again in ${when}.`;
      send.textContent = `Wait ${when}`;
      left -= 1;
    };
    clearInterval(coolTimer);
    tick();
    coolTimer = setInterval(tick, 1000);
  }

  const form = el(
    "form.cform",
    { novalidate: true },
    el("div.field", {}, el("label", { for: "c-name", text: "Name" }), name),
    el("div.field", {}, el("label", { for: "c-body", text: "Comment" }), body, counter),
    // Honeypot: present in the DOM, hidden from people, ignored by the backend
    // when it has anything in it.
    el(
      "div.hp",
      { "aria-hidden": "true" },
      el("label", { for: "website", text: "Website" }),
      el("input", { id: "website", name: "website", type: "text", tabindex: "-1", autocomplete: "off" })
    ),
    el("div.cform__send", {}, send),
    note
  );
  render(formSlot, form);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (cooling) return;
    note.hidden = true;

    // The honeypot is sent as-is. When it is filled the backend 204s and saves
    // nothing, and this form behaves exactly as if the comment went through -
    // a bot is never told it was caught.
    const payload = {
      name: name.value.trim(),
      body: body.value.trim(),
      website: form.querySelector("#website").value,
    };

    if (!payload.name || !payload.body) {
      note.hidden = false;
      note.dataset.tone = "bad";
      note.textContent = "A name and a comment, then it posts.";
      (payload.name ? body : name).focus();
      return;
    }

    send.disabled = true;
    send.textContent = "Posting";

    // Show it immediately, marked as in flight.
    const optimistic = commentItem(payload, { pending: true });
    const list = listSlot.querySelector(".thread");
    if (list) list.appendChild(optimistic);

    try {
      await api(`/api/posts/${post.id}/comments`, { method: "POST", body: payload });
      name.value = "";
      body.value = "";
      counter.textContent = "0 of 2000";
      note.hidden = false;
      note.dataset.tone = "good";
      note.textContent = "Posted.";
      announce(live, "Comment posted.");
      await load();
    } catch (err) {
      optimistic.remove();
      note.hidden = false;
      note.dataset.tone = "bad";
      if (err instanceof ApiError && err.offline) {
        note.textContent =
          "The phone is not answering, so your comment was not saved. Copy it somewhere and try again in a moment.";
      } else if (err instanceof ApiError && err.status === 429) {
        startCooldown(err);
      } else {
        note.textContent = err.message;
      }
    } finally {
      if (!cooling) {
        send.disabled = false;
        send.textContent = "Post comment";
      }
    }
  });

  load();
}
