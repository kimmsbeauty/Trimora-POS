// src/pages/auto/AutoLoginView.jsx
//
// Carwash sign-in, laid out from the owner's Lovable design ("GleamFlow Login").
// Presentation only: PIN state, checks, attempts and lockout live in LoginPage,
// the same way pet/PetLoginView works.
import { useState } from "react";
import { ArrowIcon, DropIcon, EyeIcon, KeyIcon, LockIcon } from "./LoginIcons";
import "@fontsource/manrope/400.css";
import "@fontsource/manrope/700.css";
import "@fontsource/dm-serif-display/400.css";
import "@fontsource/dm-serif-display/400-italic.css";
import "./autoLogin.css";

export default function AutoLoginView({ salon, role, onRoleChange, pin, onPinChange, onSubmit, error, locked, countdown, loading, shake, forgotHref }) {
  var showState = useState(false); var show = showState[0]; var setShow = showState[1];
  var photoState = useState(true); var hasPhoto = photoState[0]; var setHasPhoto = photoState[1];
  var name = (salon && salon.name) || "Trimora Auto";
  var logo = salon && salon.logo_url;
  var mark = logo ? <img src={logo} alt="" /> : <DropIcon />;

  return (
    <main className="wl">
      <section className="wl-photo" aria-label="Carwash operations">
        {hasPhoto && <img className="wl-photo-img" src="/carwash-detailing.jpg" alt="" onError={function () { setHasPhoto(false); }} />}
        <div className="wl-overlay" aria-hidden="true" />
        <div className="wl-row">
          <div className="wl-row wl-brand">
            <span className="wl-mark">{mark}</span>
            <span><strong>{name}</strong><small>WASH OPERATIONS</small></span>
          </div>
          <span className="wl-chip"><i />BUSINESS PORTAL</span>
        </div>
        <div className="wl-story">
          <p className="wl-over">THE ART OF A BETTER WASH</p>
          <h2>Raise the standard.<br /><em>Every single wash.</em></h2>
          <p className="wl-desc">Clarity for your crew. Consistency for every vehicle. Confidence in every shift.</p>
        </div>
      </section>

      <section className="wl-auth" aria-labelledby="wl-title">
        <div className="wl-row">
          <span className="wl-row wl-label"><span className="wl-icon"><LockIcon /></span>TEAM ACCESS</span>
          <span className="wl-edition">WORKSPACE PORTAL</span>
        </div>

        <div className="wl-content">
          <p className="wl-kicker">GOOD TO HAVE YOU BACK</p>
          <h1 id="wl-title">Welcome back<span>.</span></h1>
          <p className="wl-intro">Sign in to your wash operations workspace.</p>

          {locked ? (
            <div className="wl-locked" role="alert">
              <strong>Too many attempts</strong>
              <b>{countdown}s</b>
              <span>Access will restore automatically.</span>
            </div>
          ) : (
            <form className="wl-form" onSubmit={function (e) { e.preventDefault(); onSubmit(); }}>
              <div className="wl-roles" role="group" aria-label="Sign in as">
                {["staff", "admin"].map(function (r) {
                  return (
                    <button key={r} type="button" aria-pressed={role === r} onClick={function () { onRoleChange(r); }}>
                      {r === "admin" ? "Admin" : "Staff"}
                    </button>
                  );
                })}
              </div>

              <div className="wl-field">
                <div className="wl-row">
                  <label htmlFor="wl-pin">{role === "admin" ? "Owner PIN" : "Staff PIN"}</label>
                  {role === "admin" && <a href={forgotHref}>Forgot admin PIN?</a>}
                </div>
                <div className={"wl-input" + (shake ? " wl-shake" : "") + (error ? " wl-bad" : "")}>
                  <KeyIcon />
                  <input id="wl-pin" type={show ? "text" : "password"} placeholder="Enter PIN" autoComplete="off" maxLength={6}
                    value={pin} disabled={loading} onChange={function (e) { onPinChange(e.target.value); }} />
                  <button type="button" aria-label={show ? "Hide PIN" : "Show PIN"} aria-pressed={show} onClick={function () { setShow(!show); }}>
                    <EyeIcon off={show} />
                  </button>
                </div>
              </div>

              {error ? <p className="wl-error" role="alert">{error}</p> : null}

              <button className="wl-submit" type="submit" disabled={loading}>
                {loading ? "Verifying..." : "Sign in"}<ArrowIcon />
              </button>
            </form>
          )}

          <div className="wl-note">
            <span className="wl-icon"><KeyIcon /></span>
            <p><strong>Need access?</strong> Ask your administrator for the staff PIN.</p>
          </div>
        </div>

        <div className="wl-row wl-foot">
          <span>© {new Date().getFullYear()} {name.toUpperCase()}</span>
          <span>POWERED BY TRIMORA</span>
        </div>
      </section>
    </main>
  );
}
