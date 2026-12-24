// Video is embed-only (docs/API.md). The editor extracts the id client-side so
// the stored block already carries provider + embed_id and the reader never has
// to parse a URL.

const YT = [
  /(?:youtube\.com|youtube-nocookie\.com)\/(?:watch\?(?:.*&)?v=|embed\/|v\/|shorts\/|live\/)([\w-]{6,20})/i,
  /youtu\.be\/([\w-]{6,20})/i,
];

const VIMEO = [
  /vimeo\.com\/(?:video\/)?(\d{6,12})/i,
  /player\.vimeo\.com\/video\/(\d{6,12})/i,
  /vimeo\.com\/channels\/[\w-]+\/(\d{6,12})/i,
  /vimeo\.com\/groups\/[\w-]+\/videos\/(\d{6,12})/i,
];

/** Returns {provider, embed_id} or null. */
export function parseVideoUrl(raw) {
  const url = String(raw || "").trim();
  if (!url) return null;
  for (const re of YT) {
    const m = re.exec(url);
    if (m) return { provider: "youtube", embed_id: m[1] };
  }
  for (const re of VIMEO) {
    const m = re.exec(url);
    if (m) return { provider: "vimeo", embed_id: m[1] };
  }
  // A bare id pasted on its own.
  if (/^[\w-]{11}$/.test(url)) return { provider: "youtube", embed_id: url };
  if (/^\d{6,12}$/.test(url)) return { provider: "vimeo", embed_id: url };
  return null;
}

export function embedSrc(provider, embedId) {
  if (!embedId) return "";
  if (provider === "vimeo") return `https://player.vimeo.com/video/${encodeURIComponent(embedId)}`;
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(embedId)}`;
}

export function providerName(provider) {
  return provider === "vimeo" ? "Vimeo" : "YouTube";
}
