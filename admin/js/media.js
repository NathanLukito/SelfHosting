// Media uploads and media URL resolution.
//
// DEVIATION, deliberate: this is the one place that does not call `api()` from
// shared/api.js. `fetch` has no upload progress events, and the brief requires a
// real progress bar for people uploading photos over a phone's uplink. We use
// XMLHttpRequest here but keep the same contract: the same Bearer token from
// getToken(), the same API_BASE, and failures thrown as ApiError so every caller
// handles offline and server errors identically.

import { API_BASE, MEDIA_BASE } from "../../shared/config.js";
import { api, ApiError, getToken } from "../../shared/api.js";

/** Server limit from docs/API.md. Checked here too so a 25MB photo on a phone
 *  does not get pushed up the uplink only to be refused. */
export const MAX_BYTES = 25 * 1024 * 1024;
/** Animated GIFs are capped separately by the backend. */
export const MAX_GIF_BYTES = 10 * 1024 * 1024;

export const ACCEPT_IMAGE = "image/*";
export const ACCEPT_FILE =
  "image/*,application/pdf,text/plain,text/markdown,text/csv," +
  "application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document," +
  "application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet," +
  "application/vnd.ms-powerpoint," +
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export class VideoFileError extends Error {
  constructor() {
    super(
      "Video is not uploaded to the phone — the uplink cannot carry it. " +
        "Put the video on YouTube or Vimeo and paste the link instead.",
    );
    this.code = "video_upload";
  }
}

/** Pre-flight a file before spending bandwidth on it. Throws on refusal. */
export function precheck(file) {
  if (file.type.startsWith("video/")) throw new VideoFileError();
  if (file.size > MAX_BYTES) {
    throw new ApiError(
      `"${file.name}" is ${(file.size / 1048576).toFixed(1)} MB. The phone accepts up to 25 MB — ` +
        "shrink it or export at a smaller size.",
      { status: 413, code: "file_too_large" },
    );
  }
  if (file.type === "image/gif" && file.size > MAX_GIF_BYTES) {
    throw new ApiError(
      `"${file.name}" is ${(file.size / 1048576).toFixed(1)} MB. Animated GIFs are capped at 10 MB — ` +
        "export fewer frames, or use a still image.",
      { status: 413, code: "file_too_large" },
    );
  }
  if (file.size === 0) {
    throw new ApiError(`"${file.name}" is empty.`, { status: 422, code: "empty_file" });
  }
}

/**
 * POST /api/media. Resolves with {id, url, mime, bytes, width, height}.
 * onProgress receives 0..1, or null when the browser cannot report it.
 */
export function uploadMedia(file, { onProgress } = {}) {
  precheck(file);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("file", file, file.name);

    xhr.open("POST", `${API_BASE}/api/media`, true);
    xhr.withCredentials = true;
    const token = getToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

    if (xhr.upload && onProgress) {
      xhr.upload.addEventListener("progress", (e) => {
        onProgress(e.lengthComputable ? e.loaded / e.total : null);
      });
    }

    xhr.addEventListener("error", () =>
      reject(new ApiError("The server is not reachable right now.", { offline: true })),
    );
    xhr.addEventListener("timeout", () =>
      reject(new ApiError("The upload timed out. The phone may be on a slow link.", { offline: true })),
    );
    xhr.addEventListener("abort", () =>
      reject(new ApiError("Upload cancelled.", { status: 0, code: "aborted" })),
    );

    xhr.addEventListener("load", () => {
      let data = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data && data.id != null) {
        remember(data);
        invalidateLibrary(); // the library listing is now one item out of date
        resolve(data);
        return;
      }
      const err = (data && data.error) || {};
      let message = err.message;
      if (!message) {
        if (xhr.status === 415)
          message =
            `The phone will not store "${file.name}". Images, PDFs and documents only — ` +
            "video is embedded from YouTube or Vimeo instead.";
        else if (xhr.status === 413)
          message = `"${file.name}" is too big for the phone. Up to 25 MB, or 10 MB for an animated GIF.`;
        else if (xhr.status === 401) message = "Your sign-in expired. Sign in again to keep uploading.";
        else if (xhr.status === 503)
          message = "The phone is running but not fully configured, so it cannot store files yet.";
        else message = `The upload failed (${xhr.status}).`;
      }
      reject(new ApiError(message, { status: xhr.status, code: err.code || "upload_failed" }));
    });

    xhr.send(form);
    // Give the caller a way to cancel.
    if (onProgress) onProgress(0);
  });
}

/* ------------------------------------------------------------------ */
/* URL resolution and the media library                                */
/* ------------------------------------------------------------------ */
// Blocks store only `media_id`, so the editor keeps a local map of
// id -> {url, thumb_url, …}. GET /api/media fills it for media uploaded on
// another device; until that answers, an unknown id falls back to
// /media/:id/file and degrades to a neutral tile if that 404s.
//
// Every url the server returns is relative (/media/31/cover.webp) and must be
// resolved against MEDIA_BASE, or it would resolve against the Pages origin.

const CACHE_KEY = "sh_admin_media";
let cache = read();

function read() {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function write() {
  try {
    const entries = Object.entries(cache);
    if (entries.length > 400) cache = Object.fromEntries(entries.slice(-400));
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* private mode or quota: urls simply are not remembered across reloads */
  }
}

export function remember(m) {
  if (!m || m.id == null) return;
  cache[m.id] = {
    url: m.url,
    thumb_url: m.thumb_url || null,
    mime: m.mime,
    bytes: m.bytes,
    width: m.width,
    height: m.height,
    name: m.name || m.filename || null,
  };
  write();
}

export function mediaInfo(id) {
  return id == null ? null : cache[id] || null;
}

/** Make a server-relative media path absolute against the API host. */
export function absolute(url) {
  if (!url) return "";
  return /^https?:/i.test(url) ? url : MEDIA_BASE + url;
}

/**
 * Absolute URL for a media id. `thumb` asks for the small rendition, which the
 * backend generates for every image — worth using everywhere a thumbnail is
 * shown, because the full file comes off a phone's uplink.
 * Never returns null; callers handle the image's error event.
 */
export function mediaUrl(id, { thumb = false } = {}) {
  if (id == null) return "";
  const info = cache[id];
  if (info) {
    if (thumb && info.thumb_url) return absolute(info.thumb_url);
    if (info.url) return absolute(info.url);
  }
  // Not in the session cache - which is the normal case when reopening a post
  // whose media was uploaded earlier. The backend serves media by id alone for
  // exactly this, so there is no filename to guess.
  const path = thumb ? "/thumb" : "";
  return `${MEDIA_BASE}/media/${encodeURIComponent(id)}${path}`;
}

export function isImage(id) {
  const info = cache[id];
  if (!info || !info.mime) return true; // assume image until proven otherwise
  return info.mime.startsWith("image/");
}

/**
 * GET /api/media — everything the blogger has ever uploaded, newest first.
 * Also refreshes the local url map, which is what makes thumbnails work for a
 * post written on another device.
 */
let libraryPromise = null;

export function invalidateLibrary() {
  libraryPromise = null;
}

export async function listMedia({ force = false } = {}) {
  if (force) libraryPromise = null;
  if (!libraryPromise) {
    libraryPromise = api("/api/media?limit=50", { auth: true })
      .then((res) => {
        const items = (res && (res.items || res)) || [];
        const list = Array.isArray(items) ? items : [];
        list.forEach(remember);
        return list;
      })
      .catch((err) => {
        libraryPromise = null;
        throw err;
      });
  }
  return libraryPromise;
}
