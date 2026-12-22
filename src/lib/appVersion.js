// src/lib/appVersion.js
//
// "Is the app I'm running the newest one?" Every build is stamped (vite.config.js) with an id that is compiled into
// the app and also published at /version.json. A phone or tablet that has had the app open for days keeps running the
// version it loaded, so this lets it notice a newer release and offer to update (see components/UpdateBanner.jsx).
// Pure helpers only: no React, no timers.

// The id of the code that is running now. "dev" when not built by Vite (tests, local dev server): never prompts.
export var CURRENT_BUILD_ID = typeof __BUILD_ID__ !== "undefined" ? String(__BUILD_ID__) : "dev";

export var CHECK_EVERY_MS = 10 * 60 * 1000;        // while the app stays open
export var MIN_GAP_MS = 60 * 1000;                 // never ask the server more than once a minute

// The id of the release that is live, or null when it can't be known (offline, server error, or the file doesn't
// exist so the host answered with the app's HTML page instead). Never throws.
export async function fetchLatestBuildId(fetchFn) {
  var f = fetchFn || (typeof fetch === "function" ? fetch : null);
  if (!f) return null;
  try {
    var res = await f("/version.json?t=" + Date.now(), { cache: "no-store", headers: { Accept: "application/json" } });
    if (!res || !res.ok) return null;
    var body = await res.json();
    return body && typeof body.id === "string" && body.id.trim() ? body.id.trim() : null;
  } catch (e) {
    return null;
  }
}

// True only when we know both ids and they differ. A development build (or an unknown answer) never prompts.
export function isUpdateAvailable(current, latest) {
  if (!latest || !current || current === "dev") return false;
  return String(latest) !== String(current);
}
