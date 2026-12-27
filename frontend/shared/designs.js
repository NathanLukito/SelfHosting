// The design registry.
//
// Every block can carry a `design`: a named visual treatment, the way
// PowerPoint offers you layout ideas for a slide. The public renderer and the
// writing desk both import THIS file, so an idea previewed in the editor is
// the same markup that ships - there is no second implementation to drift.
//
// Adding a design is two steps: a row here, and a `[data-design="…"]` rule in
// styles/read.css. Nothing else needs to know - the server stores the slug
// without owning the list.
//
// The carousel block carries a list of {title, body, image} items, which is
// exactly what SmartArt turns into diagrams. So most of the structural
// layouts - process, timeline, comparison, pyramid - live there.

/**
 * `id` goes into the block and onto `data-design`.
 * `label` is what the writer reads. `hint` is the one-line why.
 */
export const DESIGNS = {
  paragraph: [
    { id: "plain", label: "Body", hint: "Normal running text" },
    { id: "lead", label: "Lead-in", hint: "Larger opening paragraph" },
    { id: "narrow", label: "Narrow", hint: "Tighter column, for asides" },
    { id: "columns", label: "Two columns", hint: "Splits into columns on wide screens" },
    { id: "boxed", label: "Boxed", hint: "Sits in a bordered panel" },
  ],
  heading: [
    { id: "plain", label: "Plain", hint: "Just the words" },
    { id: "rule", label: "Ruled", hint: "Hairline above the heading" },
    { id: "marker", label: "Marked", hint: "Highlighter behind the words" },
    { id: "numbered", label: "Numbered", hint: "Counts up through the post" },
    { id: "centered", label: "Centred", hint: "Middle of the column, with a mark" },
    { id: "display", label: "Display", hint: "Oversized section break" },
  ],
  image: [
    { id: "plain", label: "Plain", hint: "Image with a caption below" },
    { id: "framed", label: "Framed", hint: "Sits on a paper mat" },
    { id: "bleed", label: "Full bleed", hint: "Edge to edge, no border" },
    { id: "side", label: "Side caption", hint: "Caption beside it on wide screens" },
    { id: "polaroid", label: "Print", hint: "Thick lower margin, caption inside" },
  ],
  gallery: [
    { id: "grid", label: "Grid", hint: "Equal tiles" },
    { id: "mosaic", label: "Mosaic", hint: "First image leads, rest follow" },
    { id: "filmstrip", label: "Filmstrip", hint: "One row, scrolls sideways" },
    { id: "duo", label: "Pair", hint: "Two across, large" },
    { id: "contact", label: "Contact sheet", hint: "Dense small tiles" },
  ],
  quote: [
    { id: "plain", label: "Quote", hint: "Ruled on the left" },
    { id: "pull", label: "Pull quote", hint: "Large, centred, no rule" },
    { id: "panel", label: "Panel", hint: "On a tinted block" },
    { id: "mark", label: "Quote mark", hint: "Oversized opening mark" },
  ],
  code: [
    { id: "plain", label: "Plain", hint: "Light panel" },
    { id: "dark", label: "Dark", hint: "Reversed, for long listings" },
    { id: "terminal", label: "Terminal", hint: "Window chrome, for commands" },
  ],
  callout: [
    { id: "rule", label: "Ruled", hint: "Accent rule on the left" },
    { id: "panel", label: "Panel", hint: "Filled block" },
    { id: "badge", label: "Badge", hint: "Label sits in the border" },
    { id: "strip", label: "Strip", hint: "Full-width tinted band" },
  ],
  card: [
    { id: "plain", label: "Plain", hint: "Title and text in a bordered box" },
    { id: "feature", label: "Feature", hint: "Image above the text" },
    { id: "split", label: "Split", hint: "Image beside the text" },
    { id: "overlay", label: "Overlay", hint: "Text over the image" },
    { id: "banner", label: "Banner", hint: "Wide tinted band" },
    { id: "stat", label: "Statistic", hint: "Title as a big figure" },
  ],
  // The SmartArt set. Same slides, very different diagrams.
  carousel: [
    { id: "slides", label: "Carousel", hint: "One at a time, with arrows" },
    { id: "peek", label: "Peek", hint: "Next slide shows at the edge" },
    { id: "grid", label: "Grid", hint: "All of them at once" },
    { id: "steps", label: "Process", hint: "Numbered steps, chevrons between" },
    { id: "timeline", label: "Timeline", hint: "Down a rail, dated or ordered" },
    { id: "compare", label: "Comparison", hint: "Side by side, for two or four" },
    { id: "stats", label: "Figures", hint: "Title as a big number, body beneath" },
    { id: "pyramid", label: "Pyramid", hint: "Widest first, narrowing down" },
    { id: "checklist", label: "Checklist", hint: "Ticked list with headings" },
  ],
  video: [
    { id: "plain", label: "Plain", hint: "Standard player" },
    { id: "bleed", label: "Full bleed", hint: "Edge to edge" },
  ],
  file: [
    { id: "plain", label: "Plain", hint: "A download line" },
    { id: "panel", label: "Panel", hint: "Boxed, with the file size" },
  ],
};

/** The design a block should use: its own if valid, else the first listed. */
export function designOf(block) {
  const list = DESIGNS[block && block.type];
  if (!list || !list.length) return null;
  const wanted = block && typeof block.design === "string" ? block.design : null;
  return list.some((d) => d.id === wanted) ? wanted : list[0].id;
}

/** The options a writer can choose from for this block type. */
export function designsFor(type) {
  return DESIGNS[type] || [];
}

/**
 * Designs that lay slides out as a static diagram rather than a scroller.
 * The renderer uses this to drop the arrows and dots, which would otherwise
 * sit under a grid doing nothing.
 */
export const STATIC_CAROUSEL = new Set([
  "grid",
  "steps",
  "timeline",
  "compare",
  "stats",
  "pyramid",
  "checklist",
]);
