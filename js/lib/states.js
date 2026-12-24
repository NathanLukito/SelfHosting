// Written states. The phone is a phone: it sleeps, it charges, it loses the
// tunnel. Every view says so in words and offers the next action.
// Copy follows the voice section of docs/DESIGN.md.

import { el } from "./dom.js";

/**
 * A real offline/error block.
 * @param {Error} err      ApiError from shared/api.js
 * @param {object} opts    { what, onRetry, retryLabel }
 */
export function errorState(
  err,
  {
    what = "this",
    onRetry = null,
    retryLabel = "Try again",
    rest = "The rest of this page still works.",
  } = {}
) {
  const offline = Boolean(err && err.offline);
  const node = el("div.state.state--offline", { role: "status" });

  if (offline) {
    node.appendChild(el("h3", { text: "The phone is not answering" }));
    node.appendChild(
      el("p", {
        text: `It may be asleep, charging, or off the network, so ${what} cannot load right now.${
          rest ? ` ${rest}` : ""
        }`,
      })
    );
  } else {
    node.appendChild(el("h3", { text: `Could not load ${what}` }));
    node.appendChild(el("p", { text: (err && err.message) || "The server answered with an error." }));
  }

  if (onRetry) {
    const btn = el("button.btn", { type: "button", text: retryLabel });
    btn.addEventListener("click", () => onRetry(btn));
    node.appendChild(btn);
  }
  return node;
}

/** An empty state that invites an action rather than apologising. */
export function emptyState(title, body, action = null) {
  const node = el("div.state.state--empty", { role: "status" }, el("h3", { text: title }));
  if (body) node.appendChild(el("p", { text: body }));
  if (action) node.appendChild(action);
  return node;
}

/** One line of honest "working" copy. Always replaced, never left spinning. */
export function workingState(text = "Asking the phone") {
  return el("p.working", { text, role: "status" });
}
