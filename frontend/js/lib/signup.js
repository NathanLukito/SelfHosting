// The newsletter form, shared by the front page and the end of every article.
// One implementation so both places behave and read identically.

import { api } from "../../shared/api.js";

/**
 * Wires a sign-up form. The markup must contain an `email` input, a hidden
 * `website` honeypot, a submit button and a message element.
 */
export function mountSignup(form) {
  if (!form) return;
  const msg = form.parentElement.querySelector("[data-signup-msg]");
  const btn = form.querySelector("button[type=submit]");
  const email = form.querySelector("input[name=email]");

  const say = (text, tone = "") => {
    if (!msg) return;
    msg.dataset.tone = tone;
    msg.textContent = text;
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const value = (email.value || "").trim();
    if (!value || !value.includes("@") || /\s/.test(value)) {
      say("That does not look like an email address.", "bad");
      email.focus();
      return;
    }
    btn.disabled = true;
    say("Subscribing…");
    try {
      await api("/api/subscribe", {
        method: "POST",
        body: { email: value, website: form.elements.website ? form.elements.website.value : "" },
      });
      say("Subscribed. You will get an email when something new goes up.", "good");
      form.reset();
    } catch (err) {
      say(
        err.offline
          ? "The server is not answering, so that did not save. Try again in a bit."
          : err.message || "That did not save.",
        "bad"
      );
    } finally {
      btn.disabled = false;
    }
  });
}

/** Markup for the boxed version that sits at the end of an article. */
export function signupBox(el) {
  const form = el(
    "form.signup__row",
    { id: "post-signup", novalidate: true },
    el("label.vh", { for: "post-signup-email", text: "Email address" }),
    el("input.signup__input", {
      id: "post-signup-email",
      name: "email",
      type: "email",
      inputmode: "email",
      autocomplete: "email",
      placeholder: "you@example.com",
      required: true,
    }),
    el("input.hp", { type: "text", name: "website", tabindex: "-1", autocomplete: "off", "aria-hidden": "true" }),
    el("button.signup__btn", { type: "submit", text: "Subscribe" })
  );
  const box = el(
    "section.signup.signup--boxed",
    { "aria-labelledby": "post-signup-h" },
    el("h2.signup__h", { id: "post-signup-h", text: "Enjoyed this?" }),
    el("p.signup__p", {
      text: "Get new posts by email. Occasional, no tracking, unsubscribe whenever.",
    }),
    form,
    el("p.signup__msg", { "data-signup-msg": "", role: "status", "aria-live": "polite" })
  );
  return { box, form };
}
