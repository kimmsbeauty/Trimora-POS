// src/components/UpdateBanner.jsx
//
// A small bar that appears when a newer version of the app has been released: "A new version is available. Update".
// It never reloads by itself, so nobody loses a half-filled form; staff tap Update when it suits them. It checks
// shortly after opening, whenever the app comes back to the foreground or the network returns, and every 10 minutes
// while it stays open. Self-contained styling so it looks right in every business type (pet, salon, auto).
import React, { useCallback, useEffect, useRef, useState } from "react";
import { CURRENT_BUILD_ID, CHECK_EVERY_MS, MIN_GAP_MS, fetchLatestBuildId, isUpdateAvailable } from "../lib/appVersion";

export default function UpdateBanner({ currentId, fetchLatest, reload }) {
  var current = currentId || CURRENT_BUILD_ID;
  var lookup = fetchLatest || fetchLatestBuildId;
  var latestS = useState(null); var latest = latestS[0]; var setLatest = latestS[1];
  var dismissedS = useState(null); var dismissed = dismissedS[0]; var setDismissed = dismissedS[1];   // the release id they said "Later" to
  var offlineS = useState(false); var offline = offlineS[0]; var setOffline = offlineS[1];
  var lastCheck = useRef(0);
  var alive = useRef(true);

  var check = useCallback(function () {
    var now = Date.now();
    if (now - lastCheck.current < MIN_GAP_MS) return;
    lastCheck.current = now;
    Promise.resolve(lookup()).then(function (id) { if (alive.current && id) setLatest(id); });
  }, [lookup]);

  useEffect(function () {
    alive.current = true;
    if (current === "dev") return function () { alive.current = false; };
    var first = setTimeout(check, 4000);
    var every = setInterval(function () { lastCheck.current = 0; check(); }, CHECK_EVERY_MS);
    function onVisible() { if (document.visibilityState === "visible") check(); }
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", onVisible);
    return function () {
      alive.current = false; clearTimeout(first); clearInterval(every);
      window.removeEventListener("focus", check); window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [current, check]);

  if (!isUpdateAvailable(current, latest) || dismissed === latest) return null;

  function update() {
    if (typeof navigator !== "undefined" && navigator.onLine === false) { setOffline(true); return; }
    setOffline(false);
    (reload || function () { window.location.reload(); })();
  }

  return (
    <div role="status" aria-live="polite" data-testid="update-banner" style={{
      position: "fixed", left: 12, right: 12, bottom: "calc(12px + env(safe-area-inset-bottom, 0px))", zIndex: 2147483000,
      maxWidth: 560, margin: "0 auto", display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap",
      padding: "12px 14px", borderRadius: 14, background: "#16181d", color: "#fff", boxShadow: "0 8px 28px rgba(0,0,0,.35)",
      fontFamily: "inherit", fontSize: 14, lineHeight: 1.35,
    }}>
      <span style={{ flex: "1 1 220px" }}>
        {offline ? "You're offline. Connect to the internet, then tap Update." : "A new version is available. Update to get the latest features and fixes."}
      </span>
      <span style={{ display: "flex", gap: 8 }}>
        <button type="button" onClick={function () { setDismissed(latest); }}
          style={{ border: "1px solid rgba(255,255,255,.3)", background: "transparent", color: "#fff", borderRadius: 10, padding: "8px 12px", cursor: "pointer", fontWeight: 600 }}>Later</button>
        <button type="button" onClick={update}
          style={{ border: "none", background: "#e3ac40", color: "#1a1a1a", borderRadius: 10, padding: "8px 14px", cursor: "pointer", fontWeight: 700 }}>Update</button>
      </span>
    </div>
  );
}
