// Supervisor-owned fetch wrapper. Agents read this, never edit it.
// Every network call in the app goes through here so that auth, errors and
// the offline state behave identically everywhere.

import { API_BASE } from "./config.js";

const TOKEN_KEY = "sh_token";

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(t) {
  try {
    t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode - session-only auth is acceptable */
  }
}

// Thrown for every failed call. `offline` means the phone did not answer at
// all, which the UI presents differently from a real API error.
export class ApiError extends Error {
  constructor(message, { status = 0, code = "unknown", offline = false, retryAfter = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.offline = offline;
    // Seconds to wait, from the Retry-After header on a 429. Null when the
    // server did not say. UIs should show the real wait, not "try later".
    this.retryAfter = retryAfter;
  }
}

export async function api(path, { method = "GET", body, auth = false, signal } = {}) {
  const headers = {};
  const token = auth ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload = body;
  if (body && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: payload,
      credentials: "include", // visitor token cookie
      signal,
    });
  } catch {
    throw new ApiError("The server is not reachable right now.", { offline: true });
  }

  if (res.status === 204) return null;

  const text = await res.text();
  const data = text ? JSON.parse(text) : null;

  if (!res.ok) {
    const e = data?.error ?? {};
    const header = res.headers.get("Retry-After");
    const retryAfter = header && /^\d+$/.test(header.trim())
      ? parseInt(header, 10)
      : null;
    throw new ApiError(e.message ?? `Request failed (${res.status}).`, {
      status: res.status,
      code: e.code ?? "unknown",
      retryAfter,
    });
  }
  return data;
}
