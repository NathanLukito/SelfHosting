// Posting activity: posts per month over the last 12 months.
//
// Form: columns, because the job is "compare magnitude over an ordered time
// axis". One series, so there is no legend - the title names what is plotted -
// and one colour for every bar (a value-ramp on the bars would double-encode
// the height). Selecting a month switches the plot to the emphasis form: the
// chosen column keeps the accent, the rest drop to the de-emphasis hairline.
//
// Every value is also in the table view below the plot, so nothing is gated
// behind a hover.

import { el, render, clear } from "./dom.js";
import { parseDate, monthKey, monthLabel } from "./format.js";

const MONTHS = 12;

/** Last `n` month keys, oldest first, ending with the current month. */
export function monthWindow(n = MONTHS, now = new Date()) {
  const keys = [];
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    keys.push(monthKey(m));
  }
  return keys;
}

/** Bucket posts into that window. Posts outside it are ignored, not clamped. */
export function bucket(posts, keys) {
  const counts = new Map(keys.map((k) => [k, 0]));
  for (const p of posts) {
    const d = parseDate(p && p.published_at);
    if (!d) continue;
    const k = monthKey(d);
    if (counts.has(k)) counts.set(k, counts.get(k) + 1);
  }
  return keys.map((k) => ({ key: k, value: counts.get(k) }));
}

export function createActivityChart(root, { onPick } = {}) {
  const plot = el("div.plot", { role: "group", "aria-label": "Posts per month, last 12 months" });
  const axis = el("div.axis", { "aria-hidden": "true" });
  const tip = el("div.tip", { hidden: true, role: "presentation" });
  const stateSlot = el("div.viz__state", { hidden: true });
  const body = el("div.viz__body", {}, plot, axis, tip, stateSlot);

  const tableWrap = el("div");
  const table = el(
    "details.table-view",
    {},
    el("summary", { text: "Table view" }),
    tableWrap
  );

  // Only meaningful where something downstream reacts to the selection.
  const hint = onPick ? el("p", { text: "Pick a month to filter the posts below" }) : null;

  render(
    root,
    el(
      "div.viz__head",
      {},
      el("div", {}, el("h3", { text: "Posting activity" }), el("p", { text: "Posts per month, last 12 months" })),
      hint
    ),
    body,
    table
  );

  let rows = [];
  let selected = null;
  let focusIndex = 0;

  function showTip(col, row) {
    clear(tip);
    tip.appendChild(el("b", { text: `${row.value} ${row.value === 1 ? "post" : "posts"}` }));
    tip.appendChild(el("span", { text: monthLabel(row.key) }));
    tip.hidden = false;
    const bar = col.querySelector(".col__bar");
    const barH = bar ? bar.getBoundingClientRect().height : 0;
    const left = col.offsetLeft + col.offsetWidth / 2;
    const half = tip.offsetWidth / 2;
    const max = body.clientWidth - half - 2;
    tip.style.left = `${Math.min(Math.max(left, half + 2), Math.max(half + 2, max))}px`;
    // The tip hangs above the data end, but never climbs out of the plot and
    // over the chart's own heading.
    const wanted = plot.offsetTop + plot.clientHeight - barH - 6;
    const floor = plot.offsetTop + tip.offsetHeight + 2;
    tip.style.top = `${Math.max(wanted, floor)}px`;
  }

  function hideTip() {
    tip.hidden = true;
  }

  function setFocusable(i) {
    focusIndex = i;
    plot.querySelectorAll(".col").forEach((c, idx) => {
      c.tabIndex = idx === i ? 0 : -1;
    });
  }

  function draw() {
    const max = Math.max(1, ...rows.map((r) => r.value));
    // Direct-label the peak - all of it, when months tie - but only while that
    // stays a handful. Past that the y-scale and the table carry the values.
    const peaks = rows.filter((r) => r.value === max && r.value > 0).length;
    const labelPeaks = peaks > 0 && peaks <= 3;

    clear(plot);
    clear(axis);

    // A two-tick y-scale: the baseline and the top of the scale. Everything
    // between is readable from the bar, the tooltip, and the table.
    plot.appendChild(el("span.plot__tick", { dataset: { at: "top" }, text: String(max), "aria-hidden": "true" }));
    plot.appendChild(el("span.plot__tick", { dataset: { at: "base" }, text: "0", "aria-hidden": "true" }));

    rows.forEach((row, i) => {
      const isSelected = selected === row.key;
      const pct = row.value === 0 ? 0 : (row.value / max) * 100;
      const bar = el("span.col__bar", {
        dataset: { zero: row.value === 0 ? "1" : "0" },
      });
      bar.style.height = row.value === 0 ? "2px" : `${Math.max(4, pct)}%`;

      const col = el("button.col", {
        type: "button",
        "aria-pressed": String(isSelected),
        "aria-label": `${monthLabel(row.key)}: ${row.value} ${row.value === 1 ? "post" : "posts"}`,
        tabindex: i === focusIndex ? 0 : -1,
      });
      col.appendChild(bar);

      // Selective direct label: the peak only. Everything else lives on the
      // y-scale, in the tooltip, and in the table.
      if (labelPeaks && row.value === max) {
        const label = el("span.col__peak", { text: String(row.value), "aria-hidden": "true" });
        label.style.bottom = `calc(${Math.max(4, pct)}% + 4px)`;
        col.appendChild(label);
      }

      col.addEventListener("pointerenter", () => showTip(col, row));
      col.addEventListener("focus", () => {
        setFocusable(i);
        showTip(col, row);
      });
      col.addEventListener("pointerleave", hideTip);
      col.addEventListener("blur", hideTip);
      col.addEventListener("click", () => {
        selected = selected === row.key ? null : row.key;
        draw();
        onPick?.(selected);
      });
      col.addEventListener("keydown", (e) => {
        const delta = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!delta) return;
        e.preventDefault();
        const next = Math.min(rows.length - 1, Math.max(0, i + delta));
        setFocusable(next);
        plot.querySelectorAll(".col")[next].focus();
      });

      plot.appendChild(col);
      axis.appendChild(el("span", { text: monthLabel(row.key, { short: true }).split(" ")[0] }));
    });

    plot.dataset.emph = selected ? "1" : "0";

    // table-view twin
    render(
      tableWrap,
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el("tr", {}, el("th", { scope: "col", text: "Month" }), el("th", { scope: "col", text: "Posts" }))
        ),
        el(
          "tbody",
          {},
          rows.map((r) =>
            el("tr", {}, el("th", { scope: "row", text: monthLabel(r.key) }), el("td", { text: String(r.value) }))
          )
        )
      )
    );
  }

  function fitAxis() {
    const w = body.clientWidth;
    axis.dataset.step = w < 430 ? "3" : w < 640 ? "2" : "1";
  }

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(fitAxis).observe(body);
  } else {
    window.addEventListener("resize", fitAxis);
  }

  const plotParts = [plot, axis, table, hint];

  function showPlot(on) {
    for (const node of plotParts) node.hidden = !on;
    if (!on) hideTip();
  }

  return {
    /** @param {Array} posts summary objects from GET /api/posts */
    update(posts) {
      stateSlot.hidden = true;
      showPlot(true);
      rows = bucket(posts || [], monthWindow());
      focusIndex = Math.min(focusIndex, Math.max(0, rows.length - 1));
      draw();
      fitAxis();
    },
    /** Nothing to plot: say so in words rather than drawing twelve zeroes. */
    showState(node) {
      selected = null;
      showPlot(false);
      stateSlot.hidden = false;
      render(stateSlot, node);
    },
    clearSelection() {
      if (selected === null) return;
      selected = null;
      draw();
    },
    selected: () => selected,
    setStale(stale) {
      root.dataset.stale = stale ? "1" : "0";
    },
    node: root,
  };
}
