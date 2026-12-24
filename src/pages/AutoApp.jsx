// src/pages/AutoApp.jsx
//
// Entry point for Trimora Auto, mirroring the shape of App.jsx's
// StaffRoute for POS: reuses the exact same LoginPage (staff PIN auth is
// device-session-based via DeviceGate/SalonGate, not Auto-specific --
// nothing about login needed to change). ModuleGate checks
// salon_enabled_modules before showing anything, so a salon with Auto
// disabled sees a clear, calm message instead of a broken or
// half-working screen.
//
// LoginPage's onLogin(role) is captured (role is "staff" or "admin",
// same distinction POS uses) to gate the Staff/Services tabs -- these
// are genuinely admin-only, matching POS's own admin-only nav items.
// Staff edits here operate on the same shared `staff` table POS uses
// (Core data, not an Auto-specific copy); Services edits operate on
// auto_services, which has no POS equivalent.

import { useState, useEffect } from "react";
import LoginPage from "./LoginPage";
import CheckInPage from "./auto/CheckInPage";
import BoardPage from "./auto/BoardPage";
import StaffPage from "./auto/StaffPage";
import ServicesPage from "./auto/ServicesPage";
import ReportsPage from "./auto/ReportsPage";
import ExpensesPage from "./auto/ExpensesPage";
import CustomersPage from "./auto/CustomersPage";
import AutoSettingsPage from "./auto/AutoSettingsPage";
import AutoMarketingPage from "./auto/AutoMarketingPage";
import AutoSetupChecklist from "../components/AutoSetupChecklist";
import { useSalon } from "../lib/SalonContext";
import { db } from "../lib/db";
import { INK, CHROME, PAPER, SIGNAL, ON_SIGNAL, MIST, FONT_HEADING } from "./auto/theme";
import DashboardPage from "./auto/DashboardPage";
import "./auto/auto.css";
import PetShell from "./pet/PetShell";
import { DropIcon } from "./auto/LoginIcons";
import "./pet/fonts";
import "@fontsource/dm-serif-display/400.css";

function ModuleGate({ children }) {
  var salon = useSalon();
  var statusState = useState("checking");
  var status = statusState[0]; var setStatus = statusState[1];

  useEffect(function () {
    if (!salon || !salon.id) return;
    var cancelled = false;
    db("GET", "salon_enabled_modules", null, "?module_key=eq.auto&enabled=eq.true").then(
      function (rows) {
        if (cancelled) return;
        setStatus(rows && rows.length > 0 ? "enabled" : "disabled");
      }
    );
    return function () { cancelled = true; };
  }, [salon]);

  if (status === "checking") {
    return <div style={{ minHeight: "100vh", background: INK }} />;
  }

  if (status === "disabled") {
    return (
      <div style={{
        minHeight: "100vh", background: INK, color: PAPER, display: "flex",
        flexDirection: "column", alignItems: "center", justifyContent: "center",
        padding: 24, textAlign: "center", fontFamily: "system-ui, -apple-system, sans-serif",
      }}>
        <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "0.02em", marginBottom: 8 }}>
          Trimora Auto isn't turned on for this business yet
        </div>
        <div style={{ fontSize: 13, color: CHROME, maxWidth: 320, lineHeight: 1.6 }}>
          Ask your Trimora account owner to enable it, or reach out to Trimora support.
        </div>
      </div>
    );
  }

  return children;
}

var GROUPS = {
  dashboard: "Operate", checkin: "Operate", board: "Operate",
  customers: "Manage", staff: "Manage", services: "Manage",
  reports: "Business", expenses: "Business", settings: "Business", marketing: "Business",
};

var ICONS = {
  dashboard: "overview", checkin: "checkout", board: "calendar", customers: "customers", staff: "staff", services: "supplies",
  reports: "reports", expenses: "invoices", settings: "settings", marketing: "reminders",
};

var AUTO_CSS = [
  ".pet-shell { --shell-avatar-fg: " + MIST + "; }",
  ".pet-shell { --shell-background: " + INK + "; --shell-primary: " + SIGNAL + "; --shell-primary-fg: " + ON_SIGNAL + "; --shell-sidebar: " + PAPER + "; --shell-sidebar-fg: #F5FAFC; --shell-sidebar-muted: #9AAAB8; --shell-font-heading: " + FONT_HEADING + "; --shell-avatar: rgba(184,232,232,0.16); font-synthesis: none; }",
  ".pet-shell .pet-side, .pet-shell .pet-drawer { background-image: radial-gradient(ellipse at 0% 100%, rgba(0,127,149,0.35), transparent 55%); }",
  ".pet-shell .pet-nav-item.active .pet-nav-icon, .pet-shell .pet-signed-in { color: " + MIST + " !important; }",
  ".pet-shell .pet-nav-item.active::before { background: " + MIST + "; }",
  ".pet-shell .pet-side-foot button { color: inherit; }",
].join("\n");

function AutoStaffRoute() {
  var salon = useSalon();
  var loggedInState = useState(false);
  var loggedIn = loggedInState[0]; var setLoggedIn = loggedInState[1];
  var isAdminState = useState(false);
  var isAdmin = isAdminState[0]; var setIsAdmin = isAdminState[1];
  var sideState = useState(function () { try { return localStorage.getItem("trimora_auto_side") === "closed"; } catch (e) { return false; } });
  var collapsed = sideState[0]; var setCollapsed = sideState[1];
  var tabState = useState("checkin");
  var tab = tabState[0]; var setTab = tabState[1];

  if (!loggedIn) {
    return <LoginPage isAuto={true} onLogin={function (role) { setIsAdmin(role === "admin"); setLoggedIn(true); }} />;
  }

  var TABS = [
    { key: "dashboard", label: "Dashboard", adminOnly: true },
    { key: "checkin", label: "Check-In", adminOnly: false },
    { key: "board", label: "Queue & Bays", adminOnly: false },
    { key: "customers", label: "Customers", adminOnly: true },
    { key: "staff", label: "Staff", adminOnly: true },
    { key: "services", label: "Services", adminOnly: true },
    { key: "reports", label: "Reports", adminOnly: true },
    { key: "expenses", label: "Expenses", adminOnly: true },
    { key: "settings", label: "Settings", adminOnly: true },
    { key: "marketing", label: "Marketing", adminOnly: true },
  ];
  var visibleTabs = TABS.filter(function (t) { return !t.adminOnly || isAdmin; });

  var page;
  if (tab === "dashboard") page = <DashboardPage isAdmin={isAdmin} onNavigate={setTab} />;
  else if (tab === "checkin") page = <CheckInPage onOpenBoard={function () { setTab("board"); }} />;
  else if (tab === "board") page = <BoardPage />;
  else if (tab === "customers") page = <CustomersPage />;
  else if (tab === "staff") page = <StaffPage isAdmin={isAdmin} />;
  else if (tab === "services") page = <ServicesPage isAdmin={isAdmin} />;
  else if (tab === "reports") page = <ReportsPage isAdmin={isAdmin} />;
  else if (tab === "settings") page = <AutoSettingsPage />;
  else if (tab === "marketing") page = <AutoMarketingPage />;
  else page = <ExpensesPage isAdmin={isAdmin} />;

  function toggleSide() {
    setCollapsed(!collapsed);
    try { localStorage.setItem("trimora_auto_side", collapsed ? "open" : "closed"); } catch (e) { /* preference only */ }
  }
  var toggle = (
    <button type="button" className="auto-side-toggle auto-foot-keep" onClick={toggleSide} aria-pressed={collapsed}
      aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>{collapsed ? "»" : "« Collapse"}</button>
  );

  var nav = visibleTabs.map(function (t) { return { key: t.key, label: t.label, icon: ICONS[t.key], section: GROUPS[t.key], sectionLabel: GROUPS[t.key] }; });

  return (
    <div className={collapsed ? "auto-collapsed" : ""}>
    <PetShell footerSlot={toggle} nav={nav} active={tab} onSelect={setTab} brandName="Trimora Auto" brandIcon={salon && salon.logo_url ? <img src={salon.logo_url} alt="" style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: "inherit" }} /> : <DropIcon />}
      businessName={salon && salon.name} roleLabel={isAdmin ? "Admin" : "Staff"}>
      <style>{AUTO_CSS}</style>
      <div className="auto-ui">
        {isAdmin && <AutoSetupChecklist onNavigate={setTab} />}
        {page}
      </div>
    </PetShell>
    </div>
  );
}

export default function AutoApp() {
  return (
    <ModuleGate>
      <AutoStaffRoute />
    </ModuleGate>
  );
}
