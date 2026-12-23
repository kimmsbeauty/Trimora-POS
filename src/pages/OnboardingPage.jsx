// src/pages/OnboardingPage.jsx
//
// Invite-only salon signup. Requires a valid ?token= in the URL.
// Token is validated via validate_invite() RPC (anon-callable).
// On successful signup, consume_invite() marks the token as used.
//
// Two real steps under the hood:
//  1. Sign up directly with Supabase Auth (anon key)
//  2. Use the returned session to call complete_salon_onboarding()
//
// If no token or invalid/expired token → shows "Invalid invite" screen.
//
// Theme/copy switches to Trimora Auto's own palette (theme.js) and
// car-wash wording whenever the invite is module_key='auto' -- an
// invite generated via the Car Washes "+ Invite"/"+ Onboard" flow
// should read as Auto from the very first screen, not switch over only
// after signup completes. The "Invite Required" (invalid/expired
// token) screen can't know this -- module_key is only ever returned
// for a *valid* token -- so it always stays salon-themed, which is
// correct rather than an oversight.

import { useState, useEffect } from "react";
import SalonBrandmark from "../components/SalonBrandmark";
import GoldBtn from "../components/GoldBtn";
import { SUPABASE_URL, SUPABASE_KEY, GOLD, GOLD_LT, GOLD_DIM, BLACK, WHITE, RED, GREEN } from "../lib/constants.js";
import { INK as AUTO_INK, STEEL as AUTO_STEEL, CHROME as AUTO_CHROME, SIGNAL as AUTO_SIGNAL, ALERT as AUTO_ALERT, PAPER as AUTO_PAPER, ON_SIGNAL } from "./auto/theme";
import { SIDEBAR as PET_INK, FOREGROUND as PET_STEEL, SIDEBAR_MUTED as PET_CHROME, PRIMARY as PET_SIGNAL, DESTRUCTIVE as PET_ALERT, SIDEBAR_FG as PET_PAPER, PET_NAME } from "./pet/theme";
import { persistSession } from "../lib/deviceAuth";
import { generateUniqueSlug } from "../lib/slugify";

var inputStyle = {
  width: "100%", borderRadius: 10,
  border: "1.5px solid " + GOLD_DIM,
  background: "rgba(255,255,255,0.06)",
  padding: "12px 14px", fontSize: 14,
  boxSizing: "border-box", fontFamily: "inherit",
  outline: "none", color: WHITE, marginBottom: 10,
};

export default function OnboardingPage() {
  // ── Invite token state ───────────────────────────────────────────
  var [tokenStatus, setTokenStatus] = useState("checking"); // checking | valid | invalid
  var [inviteToken, setInviteToken] = useState("");
  var [moduleKey, setModuleKey] = useState(null); // null = regular salon invite, "auto" = car wash

  // ── Form fields ──────────────────────────────────────────────────
  var [salonName, setSalonName] = useState("");
  var [email,     setEmail]     = useState("");
  var [password,  setPassword]  = useState("");
  var [staffPin,  setStaffPin]  = useState("");
  var [adminPin,  setAdminPin]  = useState("");

  // ── UI state ─────────────────────────────────────────────────────
  var [showPass,  setShowPass]  = useState(false);
  var [termsAccepted, setTermsAccepted] = useState(false);
  var [fatalError, setFatalError] = useState("");
  var [loading,      setLoading]      = useState(false);
  var [needsConfirm, setNeedsConfirm] = useState(false);
  var [error,        setError]        = useState("");

  // ── Validate token on mount ──────────────────────────────────────
  useEffect(function() {
    async function checkToken() {
      var params = new URLSearchParams(window.location.search);
      var token  = params.get("token");

      if (!token) {
        setTokenStatus("invalid");
        return;
      }

      try {
        var res = await fetch(SUPABASE_URL + "/rest/v1/rpc/validate_invite", {
          method: "POST",
          headers: {
            apikey:         SUPABASE_KEY,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ p_token: token }),
        });

        if (!res.ok) {
          setTokenStatus("invalid");
          return;
        }

        var data = await res.json();

        if (data && data.valid) {
          setInviteToken(token);
          if (data.email)      setEmail(data.email);
          if (data.salon_name) setSalonName(data.salon_name);
          if (data.module_key) setModuleKey(data.module_key);
          setTokenStatus("valid");
        } else {
          setTokenStatus("invalid");
        }
      } catch (e) {
        console.error("Token validation error:", e);
        setTokenStatus("invalid");
      }
    }

    checkToken();
  }, []);

  function validate() {
    if (!salonName.trim()) return "Please enter your " + thingWord + " name.";
    if (!email.trim())     return "Please enter your email address.";
    if (!password || password.length < 6) return "Password must be at least 6 characters.";
    if (!staffPin || !adminPin) return "Please choose both a staff PIN and an admin PIN.";
    if (!/^\d{4,6}$/.test(staffPin)) return "Staff PIN must be 4–6 digits.";
    if (!/^\d{4,6}$/.test(adminPin)) return "Admin PIN must be 4–6 digits.";
    if (staffPin === adminPin) return "Staff and admin PINs must be different.";
    if (!termsAccepted) return "Please read and accept the Terms & Conditions to continue.";
    return null;
  }

  async function handleSignup() {
    var err = validate();
    if (err) return setError(err);

    setLoading(true);
    setError("");

    try {
      // Step 1: Create Supabase Auth user
      var signupRes = await fetch(SUPABASE_URL + "/auth/v1/signup", {
        method: "POST",
        headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      var signupData = await signupRes.json();

      if (!signupRes.ok) {
        setLoading(false);
        return setError(signupData.msg || signupData.error_description || "Could not create your account. That email may already be registered.");
      }

      if (!signupData.access_token) {
        setLoading(false);
        setNeedsConfirm(true);
        return;
      }

      // Step 2: Create salon via RPC
      var slug;
      try {
        slug = await generateUniqueSlug(salonName);
      } catch (slugErr) {
        setLoading(false);
        return setError("Failed to generate salon URL. Please try again. (" + slugErr.message + ")");
      }

      var rpcRes = await fetch(SUPABASE_URL + "/rest/v1/rpc/complete_salon_onboarding", {
        method: "POST",
        headers: {
          apikey:          SUPABASE_KEY,
          Authorization:   "Bearer " + signupData.access_token,
          "Content-Type":  "application/json",
        },
        body: JSON.stringify({
          p_salon_name: salonName.trim(),
          p_slug:       slug,
          p_staff_pin:  staffPin,
          p_admin_pin:  adminPin,
          p_token:      inviteToken,
        }),
      });

      if (!rpcRes.ok) {
        var rpcErr = await rpcRes.json().catch(function() { return {}; });
        setLoading(false);
        return setError("Salon setup failed: " + (rpcErr.message || rpcErr.hint || rpcErr.details || JSON.stringify(rpcErr) || "Unknown error. Contact support."));
      }

      var rpcData   = await rpcRes.json();
      // The RPC returns a composite type (salon_id, slug) which Supabase
      // wraps as [{"complete_salon_onboarding":"(uuid,slug-value)"}]
      // Parse the composite string to extract the slug.
      var resultRow = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      var slug_result  = null;
      var salonId_result = null;

      if (resultRow) {
        // Try direct object first (in case it returns named columns)
        if (resultRow.slug) {
          slug_result    = resultRow.slug;
          salonId_result = resultRow.salon_id || null;
        } else if (resultRow.p_slug) {
          slug_result = resultRow.p_slug;
        } else {
          // Parse composite type string: "(uuid-value,slug-value)"
          var composite = resultRow.complete_salon_onboarding || Object.values(resultRow)[0] || "";
          var match = String(composite).match(/^\(([^,]+),(.+)\)$/);
          if (match) {
            salonId_result = match[1].trim();
            slug_result    = match[2].trim();
          }
        }
      }

      if (!slug_result) {
        setLoading(false);
        return setError("Salon was created but redirect failed. Your salon is active — contact support to get your login link. Raw: " + JSON.stringify(rpcData));
      }

      // Invite is now claimed atomically inside complete_salon_onboarding
      // itself (Step 2) — no separate consume_invite call needed.

      // Step 3: Set up silent device login for this new salon.
      // Fire-and-forget — a failure here must NOT block the salon from
      // getting their login link. If it silently fails, the auto-resync
      // in silent-device-login will recover it on first access anyway.
      // NOTE: admin-set-device-secret now requires the Supabase SERVICE
      // ROLE key (hardened for security), which the browser never has
      // access to. We deliberately do NOT call it from here anymore —
      // calling it with the anon key would just get a 401 every time.
      // This is safe to skip: silent-device-login auto-resyncs the
      // device secret on the salon's very first /pos visit anyway, so
      // the new owner's first login transparently sets it up with zero
      // manual steps and zero broken state in between.

      // Step 4: Persist device session and redirect. Car-wash invites go
      // straight to /auto -- never through /pos, even briefly -- since
      // complete_salon_onboarding (migration below) sets business_type=
      // 'auto' for these salons, and /pos itself now redirects business_
      // type='auto' salons to /auto anyway. Redirecting directly here
      // just skips that extra round-trip rather than depending on it.
      persistSession(signupData);
      window.location.href = "/" + slug_result + (isPetInvite ? "/pet" : isAuto ? "/auto" : "/pos");

    } catch (e) {
      setLoading(false);
      console.error("Onboarding error:", e);
      setError("Unexpected error: " + (e.message || "Please try again or contact support."));
    }
  }

  // ── Theme/copy switch ────────────────────────────────────────────
  // Trimora Auto's own palette (theme.js: INK/STEEL/CHROME/SIGNAL/
  // ALERT/PAPER) is deliberately not the salon gold/black look -- see
  // that file's own header comment. An 'auto'-tagged invite means
  // someone is signing up specifically for a car wash, so this page
  // should look and read like Auto from the first screen, not switch
  // over only after they log in.
  //
  // Trimora Pet invites (module_key='pet') reuse this same fixed-palette
  // treatment with Pet's own colours: `isAuto` is therefore the "fixed
  // palette" flag for both modules, and the palette names below are
  // resolved per module. Wording and the post-signup path use moduleKey /
  // thingWord so Pet never shows car-wash text or lands on /auto. For salon
  // and Auto invites every value is identical to before.
  var isPetInvite = moduleKey === "pet";
  var isAuto = moduleKey === "auto" || isPetInvite;
  var INK    = isPetInvite ? PET_INK    : AUTO_INK;
  var STEEL  = isPetInvite ? PET_STEEL  : AUTO_STEEL;
  var CHROME = isPetInvite ? PET_CHROME : AUTO_CHROME;
  var SIGNAL = isPetInvite ? PET_SIGNAL : AUTO_SIGNAL;
  var ALERT  = isPetInvite ? PET_ALERT  : AUTO_ALERT;
  var PAPER  = isPetInvite ? PET_PAPER  : AUTO_PAPER;
  var thingWord   = isPetInvite ? "pet business" : isAuto ? "car wash" : "salon";
  var thingCap    = thingWord.charAt(0).toUpperCase() + thingWord.slice(1);
  var productName = isPetInvite ? PET_NAME : isAuto ? "Trimora Auto" : "Trimora POS";

  // ── FATAL ERROR ──────────────────────────────────────────────────
  if (fatalError) {
    return (
      <div style={{ minHeight: "100vh", background: isAuto ? INK : "linear-gradient(160deg," + BLACK + " 0%,#1A1400 100%)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
        <div style={{ background: isAuto ? STEEL : "rgba(255,255,255,0.04)", border: "1.5px solid " + (isAuto ? ALERT : RED), borderRadius: 24, padding: 36, maxWidth: 340, width: "100%", textAlign: "center" }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>⚠️</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: isAuto ? ALERT : RED, marginBottom: 10 }}>Something went wrong</div>
          <div style={{ fontSize: 13, color: isAuto ? CHROME : "rgba(255,255,255,0.5)", marginBottom: 20, lineHeight: 1.6 }}>{fatalError}</div>
          <a href="mailto:admin@trimorasystems.com" style={{ color: isAuto ? SIGNAL : GOLD, fontWeight: 800, fontSize: 13 }}>Contact support →</a>
        </div>
      </div>
    );
  }

  // ── CHECKING token ───────────────────────────────────────────────
  if (tokenStatus === "checking") {
    return (
      <div style={{ minHeight: "100vh", background: isAuto ? INK : "linear-gradient(160deg," + BLACK + " 0%,#1A1400 60%,#2C1F00 100%)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ color: isAuto ? CHROME : GOLD_DIM, fontSize: 14 }}>Validating invite...</div>
      </div>
    );
  }

  // ── INVALID token ────────────────────────────────────────────────
  if (tokenStatus === "invalid") {
    return (
      <div style={{ minHeight: "100vh", background: "linear-gradient(160deg," + BLACK + " 0%,#1A1400 60%,#2C1F00 100%)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
        <div style={{ background: "rgba(255,255,255,0.04)", border: "1.5px solid " + GOLD_DIM, borderRadius: 24, padding: 36, maxWidth: 340, width: "100%", textAlign: "center" }}>
          <SalonBrandmark salon={null} size="md" />
          <div style={{ borderTop: "1px solid " + GOLD_DIM, margin: "20px 0 18px", opacity: 0.4 }} />
          <div style={{ fontSize: 36, marginBottom: 12 }}>🔒</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: GOLD_LT, marginBottom: 10 }}>Invite Required</div>
          <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", lineHeight: 1.7 }}>
            This link is invalid or has already been used.<br /><br />
            To get started with Trimora POS, contact us:
          </div>
          <a href="mailto:admin@trimorasystems.com"
            style={{ display: "inline-block", marginTop: 16, color: GOLD, fontWeight: 800, fontSize: 13 }}>
            admin@trimorasystems.com
          </a>
        </div>
      </div>
    );
  }

  // ── NEEDS EMAIL CONFIRMATION ─────────────────────────────────────
  if (needsConfirm) {
    return (
      <div style={{ minHeight: "100vh", background: isAuto ? INK : "linear-gradient(160deg," + BLACK + " 0%,#1A1400 60%,#2C1F00 100%)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
        <div style={{ background: isAuto ? STEEL : "rgba(255,255,255,0.04)", border: "1.5px solid " + (isAuto ? CHROME + "44" : GOLD_DIM), borderRadius: 24, padding: 36, maxWidth: 340, width: "100%", textAlign: "center" }}>
          <div style={{ fontSize: 40, marginBottom: 8 }}>📧</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: isAuto ? PAPER : GOLD_LT, marginBottom: 8 }}>Check your email</div>
          <div style={{ fontSize: 13, color: isAuto ? CHROME : "rgba(255,255,255,0.5)", lineHeight: 1.6 }}>
            We sent a confirmation link to <b style={{ color: isAuto ? SIGNAL : GOLD_DIM }}>{email}</b>. Click it, then contact us to complete your {thingWord} setup.
          </div>
          <a href="mailto:admin@trimorasystems.com"
            style={{ display: "inline-block", marginTop: 16, color: isAuto ? SIGNAL : GOLD, fontWeight: 800, fontSize: 13 }}>
            admin@trimorasystems.com
          </a>
        </div>
      </div>
    );
  }

  // ── VALID INVITE — show signup form ──────────────────────────────
  var panelBg     = isAuto ? STEEL : "rgba(255,255,255,0.04)";
  var panelBorder = isAuto ? CHROME + "44" : GOLD_DIM;
  var titleColor  = isAuto ? PAPER : GOLD_LT;
  var dimColor    = isAuto ? CHROME : "rgba(255,255,255,0.5)";
  var accentColor = isAuto ? SIGNAL : GOLD;
  var textColor   = isAuto ? PAPER : WHITE;
  var thingLabel  = thingWord;

  var autoInputStyle = {
    width: "100%", borderRadius: 10,
    border: "1.5px solid " + CHROME + "44",
    background: INK,
    padding: "12px 14px", fontSize: 14,
    boxSizing: "border-box", fontFamily: "inherit",
    outline: "none", color: PAPER, marginBottom: 10,
  };
  var effectiveInputStyle = isAuto ? autoInputStyle : inputStyle;

  return (
    <div style={{ minHeight: "100vh", background: isAuto ? INK : "linear-gradient(160deg," + BLACK + " 0%,#1A1400 60%,#2C1F00 100%)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: panelBg, border: "1.5px solid " + panelBorder, borderRadius: 24, padding: 36, maxWidth: 360, width: "100%", textAlign: "center", boxShadow: "0 8px 40px rgba(0,0,0,0.6)" }}>

        {isAuto ? (
          <>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: CHROME }}>{isPetInvite ? PET_NAME : "Trimora Auto"}</div>
            <div style={{ fontSize: 20, fontWeight: 800, color: PAPER, marginTop: 2 }}>{isPetInvite ? "🐾 Pet Business Setup" : "🚗 Car Wash Setup"}</div>
          </>
        ) : (
          <SalonBrandmark salon={null} size="md" />
        )}
        <div style={{ borderTop: "1px solid " + panelBorder, margin: "20px 0 18px", opacity: isAuto ? 1 : 0.4 }} />

        <div style={{ fontSize: 16, fontWeight: 900, color: titleColor, marginBottom: 4 }}>Set up your {thingLabel}</div>
        <div style={{ fontSize: 11, color: isAuto ? CHROME : GOLD_DIM + "88", marginBottom: 20 }}>
          ✓ Invite verified — you're good to go
        </div>

        <input placeholder={thingCap + " name"} value={salonName}
          onChange={function(e) { setSalonName(e.target.value); setError(""); }}
          disabled={loading} style={effectiveInputStyle} />

        <input type="email" placeholder="Your email" value={email}
          onChange={function(e) { setEmail(e.target.value); setError(""); }}
          disabled={loading} style={effectiveInputStyle} />

        <div style={{ position: "relative", marginBottom: 10 }}>
          <input type={showPass ? "text" : "password"} placeholder="Choose a password (min 6 chars)" value={password}
            onChange={function(e) { setPassword(e.target.value); setError(""); }}
            disabled={loading}
            style={{ width: "100%", borderRadius: 10, border: "1.5px solid " + panelBorder, background: isAuto ? INK : "rgba(255,255,255,0.06)", padding: "12px 44px 12px 14px", fontSize: 14, boxSizing: "border-box", fontFamily: "inherit", outline: "none", color: textColor }}
          />
          <button onClick={function() { setShowPass(!showPass); }} type="button"
            style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", fontSize: 18, color: isAuto ? CHROME : "rgba(255,255,255,0.4)", padding: 0, lineHeight: 1 }}>
            {showPass ? "🙈" : "👁"}
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 8, width: "100%" }}>
          <input
            placeholder="Staff PIN" value={staffPin} maxLength={6} inputMode="numeric"
            onChange={function(e) { setStaffPin(e.target.value.replace(/\D/g, "")); setError(""); }}
            disabled={loading}
            style={{ flex: 1, minWidth: 0, borderRadius: 10, border: "1.5px solid " + panelBorder, background: isAuto ? INK : "rgba(255,255,255,0.06)", padding: "12px 8px", fontSize: 14, boxSizing: "border-box", fontFamily: "inherit", outline: "none", color: textColor, textAlign: "center" }}
          />
          <input
            placeholder="Admin PIN" value={adminPin} maxLength={6} inputMode="numeric"
            onChange={function(e) { setAdminPin(e.target.value.replace(/\D/g, "")); setError(""); }}
            disabled={loading}
            style={{ flex: 1, minWidth: 0, borderRadius: 10, border: "1.5px solid " + panelBorder, background: isAuto ? INK : "rgba(255,255,255,0.06)", padding: "12px 8px", fontSize: 14, boxSizing: "border-box", fontFamily: "inherit", outline: "none", color: textColor, textAlign: "center" }}
          />
        </div>
        <div style={{ fontSize: 10, color: isAuto ? CHROME + "cc" : "rgba(255,255,255,0.3)", marginBottom: 14, textAlign: "left" }}>
          Staff PIN: for all staff · Admin PIN: for {thingWord + " owner"} only. Both 4–6 digits, must be different.
        </div>

        {error && (
          <div style={{ color: isAuto ? ALERT : RED, fontSize: 12, marginBottom: 10, padding: "6px 10px", background: isAuto ? ALERT + "1a" : "rgba(239,68,68,0.1)", borderRadius: 8, border: "1px solid " + (isAuto ? ALERT + "55" : "rgba(239,68,68,0.3)") }}>
            {error}
          </div>
        )}

        {/* T&C checkbox */}
        <div style={{ display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 14, textAlign: "left" }}>
          <input
            type="checkbox"
            id="terms"
            checked={termsAccepted}
            onChange={function(e) { setTermsAccepted(e.target.checked); setError(""); }}
            style={{ marginTop: 3, width: 16, height: 16, flexShrink: 0, accentColor: isAuto ? SIGNAL : "#C9A84C", cursor: "pointer" }}
          />
          <label htmlFor="terms" style={{ fontSize: 12, color: dimColor, lineHeight: 1.6, cursor: "pointer" }}>
            I have read and agree to the{" "}
            <a href="/terms" target="_blank" rel="noreferrer"
              style={{ color: accentColor, fontWeight: 800, textDecoration: "underline" }}>
              Terms & Conditions
            </a>
            {" "}of {productName}. I understand the subscription plans, data ownership policy, and the 7-day grace period for late payments.
          </label>
        </div>

        {isAuto ? (
          <button onClick={handleSignup} disabled={loading || !termsAccepted} style={{
            width: "100%", marginTop: 4, padding: "13px 0", borderRadius: 10, border: "none",
            background: (loading || !termsAccepted) ? CHROME + "55" : SIGNAL,
            color: isPetInvite ? INK : ON_SIGNAL, fontWeight: 900, fontSize: 15,
            cursor: (loading || !termsAccepted) ? "not-allowed" : "pointer",
          }}>
            {loading ? "Setting up your " + thingWord + "..." : "Create my " + thingWord + " →"}
          </button>
        ) : (
          <GoldBtn onClick={handleSignup} disabled={loading || !termsAccepted} style={{ width: "100%", marginTop: 4, opacity: !termsAccepted ? 0.5 : 1 }}>
            {loading ? "Setting up your salon..." : "Create my salon →"}
          </GoldBtn>
        )}

        <div style={{ fontSize: 10, color: isAuto ? CHROME + "88" : "rgba(255,255,255,0.2)", marginTop: 16 }}>
          © 2026 Trimora Systems · Nairobi, Kenya
        </div>
      </div>
    </div>
  );
}


