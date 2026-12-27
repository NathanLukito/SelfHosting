// Motion that earns its place.
//
// Two effects only: entries arrive as you reach them, and an article shows how
// far through it you are. Both are tied to something the reader is doing, and
// both switch themselves off under prefers-reduced-motion.

const still = () =>
  window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Reveal elements as they come into view, once each.
 * If IntersectionObserver is missing or motion is reduced, everything is
 * simply shown - the content is never gated behind an animation.
 */
export function revealOnScroll(nodes, { stagger = 60 } = {}) {
  const list = Array.from(nodes || []);
  if (!list.length) return;

  if (still() || typeof IntersectionObserver === "undefined") {
    list.forEach((n) => n.classList.add("is-in"));
    return;
  }

  list.forEach((n) => n.classList.add("will-reveal"));

  const io = new IntersectionObserver(
    (entries, obs) => {
      entries.forEach((entry, i) => {
        if (!entry.isIntersecting) return;
        // Stagger only within a batch, and cap it so a long list never ends up
        // waiting seconds for the last item.
        const delay = Math.min(i * stagger, 240);
        setTimeout(() => entry.target.classList.add("is-in"), delay);
        obs.unobserve(entry.target);
      });
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 }
  );

  list.forEach((n) => io.observe(n));
}

/**
 * A hairline across the top of an article showing reading position.
 * Returns a cleanup function.
 */
export function readingProgress(target) {
  if (!target) return () => {};
  const bar = document.createElement("div");
  bar.className = "progress";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Reading progress");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  const fill = document.createElement("div");
  fill.className = "progress__fill";
  bar.appendChild(fill);
  document.body.appendChild(bar);

  let frame = 0;
  const update = () => {
    frame = 0;
    const box = target.getBoundingClientRect();
    const total = box.height - window.innerHeight;
    // A post shorter than the window has no meaningful progress to show.
    if (total <= 40) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const done = Math.min(1, Math.max(0, -box.top / total));
    fill.style.transform = `scaleX(${done})`;
    bar.setAttribute("aria-valuenow", String(Math.round(done * 100)));
  };
  const onScroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(update);
  };

  update();
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll, { passive: true });
  return () => {
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onScroll);
    bar.remove();
  };
}
