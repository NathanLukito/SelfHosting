// dashboard.html - the server console and the posting chart.
// Numbers only. The reading experience lives on index.html and post.html.

import { api } from "../shared/api.js";
import { $ } from "./lib/dom.js";
import { errorState, emptyState } from "./lib/states.js";
import { applyStoredTheme, mountThemeToggle } from "./lib/theme.js";
import { mountConsole } from "./lib/telemetry.js";
import { createActivityChart } from "./lib/activity-chart.js";
import "./pwa.js";

applyStoredTheme();
mountThemeToggle($("#theme-slot"));
mountConsole($("#console"));

const chart = createActivityChart($("#activity"));

async function loadChart() {
  chart.setStale(true);
  try {
    const posts = await api("/api/posts?sort=new&limit=50");
    const items = (posts && posts.items) || [];
    if (items.length) chart.update(items);
    else
      chart.showState(
        emptyState("Nothing to plot yet", "The chart fills in as posts are published.")
      );
  } catch (err) {
    chart.showState(errorState(err, { what: "the posting history", onRetry: loadChart }));
  } finally {
    chart.setStale(false);
  }
}

loadChart();
