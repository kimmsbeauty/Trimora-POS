// src/pages/pet/BoardingPage.jsx
//
// Boarding (Phase 7): kennels, stays, check-in / check-out and a 14-day occupancy
// timeline over pet_kennels and pet_boarding_stays (migration 089). The client only
// READS the tables; every change goes through the pet_* database functions, so
// double-booking a kennel or a pet is stopped by the database itself. The clash
// warning in the stay form is advisory.
//
// Kennel status is derived: occupied / reserved / available come from the stays and
// only "maintenance" is stored, so a kennel can't show "available" with a pet in it.
//
// Not built yet: stay invoicing and deposits (invoices phase), blocking boarding for
// overdue vaccinations (a warning is shown), daily care logs.
import React, { useEffect, useState } from "react";
import { db, dbRpcAuth } from "../../lib/db";
import { fmt } from "../../lib/utils";
import { MUTED_FG, MUTED, BORDER, FOREGROUND, PRIMARY, INFO, WARNING } from "./theme";
import { vaccinationStatus } from "./petData";
import {
  KENNEL_LABELS, KENNEL_TONES, STAY_LABELS, kennelStatus, kennelCounts, currentStay, nextReservation,
  upcomingArrivals, timelineDays, timelineCell, findStayConflict, validateStay, validateKennel, isDuplicateKennel,
  boardingErrorMessage, validateCareDetails, overdueDays, overdueLabel, earlyNights, earlyLabel, stayLengthLabel, estimatedCost, formatDay, todayKey, addDaysKey, KENNEL_STATUSES,
} from "./boardingData";
import { cleanContactText, MAX_CONTACT_NUMBER } from "./contactText";
import StayInvoiceModal from "./StayInvoiceModal";
import VisitExtrasModal from "./VisitExtrasModal";
import { stayNeedsInvoice } from "./stayBillingData";
import { PageHeader, Card, Button, Field, Badge, Modal, ErrorLine, EmptyState, inputStyle } from "./ui";

function emptyStay(today, kennelId, checkInNow) {
  return { customer_id: "", pet_id: "", kennel_id: kennelId || "", service_id: "", check_in_on: today, check_out_on: addDaysKey(today, 1),
    feeding_notes: "", care_notes: "", medication_notes: "", emergency_contact_name: "", emergency_contact_phone: "", check_in_now: !!checkInNow };
}
function stayDraft(s) {
  return { customer_id: s.customer_id, pet_id: s.pet_id, kennel_id: s.kennel_id, service_id: s.service_id || "", check_in_on: s.check_in_on,
    check_out_on: s.check_out_on, feeding_notes: s.feeding_notes || "", care_notes: s.care_notes || "", medication_notes: s.medication_notes || "",
    emergency_contact_name: s.emergency_contact_name || "", emergency_contact_phone: s.emergency_contact_phone || "", check_in_now: false };
}

async function fetchAll() {
  var res = await Promise.all([
    db("GET", "pet_kennels", null, "?select=*&order=name.asc&limit=500"),
    db("GET", "pet_boarding_stays", null, "?select=*&order=check_in_on.asc&limit=3000"),
    db("GET", "customers", null, "?select=id,name,phone&order=name.asc&limit=2000"),
    db("GET", "pet_pets", null, "?select=id,customer_id,name,species,archived_at&order=name.asc&limit=5000"),
    db("GET", "pet_vaccinations", null, "?select=id,pet_id,next_due_on&limit=5000"),
    db("GET", "pet_services", null, "?select=id,name,category,price,active&order=name.asc&limit=1000"),
  ]);
  // db() returns null when a request failed -- that is an error, not "no data".
  for (var i = 0; i < res.length; i++) if (!Array.isArray(res[i])) return null;
  // Customer-profile emergency contacts only PREFILL the stay form; if they can't be loaded, boarding still works.
  var profiles = await db("GET", "pet_customer_profiles", null, "?select=customer_id,emergency_contact_name,emergency_contact_phone&limit=5000");
  // Which stays already have a live invoice. Null until migration 107 is applied: then billing is simply hidden.
  var stayInvoices = await db("GET", "pet_invoices", null, "?select=stay_id&stay_id=not.is.null&status=not.in.(void,refunded)&limit=5000");
  // Extra services (groom, nail clipping...) on stays. Null until migration 122 is applied: then the "Services" button is hidden.
  var stayExtras = await db("GET", "pet_visit_extras", null, "?select=id,stay_id&stay_id=not.is.null&limit=5000");
  return { stayExtras: Array.isArray(stayExtras) ? stayExtras : null, stayInvoices: Array.isArray(stayInvoices) ? stayInvoices : null, kennels: res[0], stays: res[1], customers: res[2], pets: res[3], vaccs: res[4], services: res[5], profiles: Array.isArray(profiles) ? profiles : [] };
}

export default function BoardingPage({ canEdit }) {
  var dataState = useState(null); var data = dataState[0]; var setData = dataState[1];
  var loadState = useState("loading"); var loadStatus = loadState[0]; var setLoadStatus = loadState[1];
  var attemptState = useState(0); var attempt = attemptState[0]; var setAttempt = attemptState[1];
  var stayFormState = useState(null); var stayForm = stayFormState[0]; var setStayForm = stayFormState[1]; // {mode, id, draft}
  var kennelFormState = useState(null); var kennelForm = kennelFormState[0]; var setKennelForm = kennelFormState[1]; // {id, draft}
  var confirmState = useState(null); var confirm = confirmState[0]; var setConfirm = confirmState[1]; // {kind, stay?, house?}
  var xState = useState(null); var extrasStay = xState[0]; var setExtrasStay = xState[1];
  var billState = useState(null); var billStay = billState[0]; var setBillStay = billState[1];
  var busyState = useState(false); var busy = busyState[0]; var setBusy = busyState[1];
  var errState = useState(""); var err = errState[0]; var setErr = errState[1];

  useEffect(function () {
    var cancelled = false;
    setLoadStatus("loading");
    fetchAll().then(function (d) {
      if (cancelled) return;
      if (!d) { setLoadStatus("error"); return; }
      setData(d); setLoadStatus("ready");
    });
    return function () { cancelled = true; };
  }, [attempt]);

  if (loadStatus === "loading") {
    return <div><PageHeader title="Boarding" subtitle="Loading…" /><Card style={{ padding: 24, color: MUTED_FG, fontSize: 13 }}>Loading houses and stays…</Card></div>;
  }
  if (loadStatus === "error") {
    return (
      <div>
        <PageHeader title="Boarding" />
        <Card style={{ padding: 8 }}>
          <EmptyState title="Couldn't load boarding" description="Check your connection and try again."
            action={<Button onClick={function () { setAttempt(attempt + 1); }}>Try again</Button>} />
        </Card>
      </div>
    );
  }

  var today = todayKey();
  var houses = data.kennels; var stays = data.stays;
  var customersById = {}; data.customers.forEach(function (c) { customersById[c.id] = c; });
  var petsById = {}; data.pets.forEach(function (p) { petsById[p.id] = p; });
  var kennelsById = {}; houses.forEach(function (k) { kennelsById[k.id] = k; });
  var boardingServices = data.services.filter(function (s) { return s.category === "Boarding" && s.active; });
  var counts = kennelCounts(houses, stays, today);
  var arrivals = upcomingArrivals(stays, today);
  var extrasReady = !!data.stayExtras;
  var extraCount = {}; (data.stayExtras || []).forEach(function (r) { extraCount[r.stay_id] = (extraCount[r.stay_id] || 0) + 1; });
  function servicesLabel(stay) { return "Services" + (extraCount[stay.id] ? " (" + extraCount[stay.id] + ")" : ""); }
  var billingReady = !!data.stayInvoices;
  var invoicedIds = {}; (data.stayInvoices || []).forEach(function (r) { invoicedIds[r.stay_id] = true; });
  var toInvoice = billingReady ? stays.filter(function (x) { return stayNeedsInvoice(x, invoicedIds); })
    .sort(function (a, b) { return a.check_out_on < b.check_out_on ? 1 : a.check_out_on > b.check_out_on ? -1 : 0; }).slice(0, 10) : [];
  var days = timelineDays(today, 14);
  var petName = function (id) { return petsById[id] ? petsById[id].name : "Unknown pet"; };
  var ownerName = function (id) { return customersById[id] ? customersById[id].name : "Unknown owner"; };

  async function reload() {
    var d = await fetchAll();
    if (d) setData(d);
  }
  // Runs a database function; on success reloads, on failure shows the friendly message.
  async function run(fnName, args, onDone) {
    if (busy) return false;
    setBusy(true); setErr("");
    var res = await dbRpcAuth(fnName, args);
    if (res && res.error) { setBusy(false); setErr(boardingErrorMessage(res.error)); return false; }
    await reload();
    setBusy(false);
    if (onDone) onDone();
    return true;
  }

  function overdueVaccine(petId) {
    return data.vaccs.some(function (v) { return v.pet_id === petId && vaccinationStatus(v.next_due_on, today) === "overdue"; });
  }

  // ---- stays ----
  function openNewStay(kennelId, checkInNow) { setErr(""); setStayForm({ mode: "add", id: null, draft: emptyStay(today, kennelId, checkInNow) }); }
  function openEditStay(s) { setErr(""); setStayForm({ mode: "edit", id: s.id, draft: stayDraft(s) }); }
  function closeStay() { if (!busy) { setStayForm(null); setErr(""); } }
  function setStayField(k, v) {
    var next = Object.assign({}, stayForm.draft); next[k] = v;
    if (k === "customer_id") {
      next.pet_id = "";
      // Suggest the customer's profile contact, but never overwrite what staff already typed.
      var prof = (data.profiles || []).filter(function (x) { return x.customer_id === v; })[0];
      if (stayForm.mode === "add" && prof && !next.emergency_contact_name && !next.emergency_contact_phone) {
        next.emergency_contact_name = prof.emergency_contact_name || ""; next.emergency_contact_phone = prof.emergency_contact_phone || "";
      }
    }
    if (k === "check_in_on" && next.check_out_on < v) next.check_out_on = v;
    setStayForm(Object.assign({}, stayForm, { draft: next }));
  }
  async function saveStay() {
    var msg = validateStay(stayForm.draft) || validateCareDetails(stayForm.draft);
    if (msg) { setErr(msg); return; }
    var d = stayForm.draft;
    var ok = stayForm.mode === "add"
      ? await run("pet_create_stay", {
          p_customer_id: d.customer_id, p_pet_id: d.pet_id, p_kennel_id: d.kennel_id, p_check_in: d.check_in_on, p_check_out: d.check_out_on,
          p_service_id: d.service_id || null, p_feeding: d.feeding_notes, p_notes: d.care_notes, p_check_in_now: !!d.check_in_now,
          p_emergency_name: cleanContactText(d.emergency_contact_name), p_emergency_phone: cleanContactText(d.emergency_contact_phone), p_medication: d.medication_notes,
        })
      : await run("pet_update_stay", {
          p_id: stayForm.id, p_kennel_id: d.kennel_id, p_check_in: d.check_in_on, p_check_out: d.check_out_on,
          p_feeding: d.feeding_notes, p_notes: d.care_notes,
          p_emergency_name: cleanContactText(d.emergency_contact_name), p_emergency_phone: cleanContactText(d.emergency_contact_phone), p_medication: d.medication_notes,
        });
    if (ok) setStayForm(null);
  }
  async function changeStatus(stay, status) {
    var ok = await run("pet_set_stay_status", { p_id: stay.id, p_status: status });
    if (ok) {
      setConfirm(null);
      // Offer to bill straight away (only once billing is set up and the stay has a rate to bill).
      if (status === "checked-out" && billingReady && stay.service_id && Number(stay.nightly_rate) > 0) setBillStay(stay);
    }
  }

  // ---- kennels ----
  function openKennel(k) { setErr(""); setKennelForm({ id: k ? k.id : null, draft: { name: k ? k.name : "", kind: k ? k.kind : "Standard", notes: k ? k.notes || "" : "" } }); }
  function closeKennel() { if (!busy) { setKennelForm(null); setErr(""); } }
  function setKennelField(k, v) { var d = Object.assign({}, kennelForm.draft); d[k] = v; setKennelForm(Object.assign({}, kennelForm, { draft: d })); }
  async function saveKennel() {
    var msg = validateKennel(kennelForm.draft);
    if (msg) { setErr(msg); return; }
    if (isDuplicateKennel(houses, kennelForm.draft.name, kennelForm.id)) { setErr("You already have a house with that name."); return; }
    var d = kennelForm.draft;
    var ok = await run("pet_save_kennel", { p_id: kennelForm.id, p_name: d.name, p_kind: d.kind, p_notes: d.notes });
    if (ok) setKennelForm(null);
  }
  async function deleteKennel(k) {
    var ok = await run("pet_delete_kennel", { p_id: k.id });
    if (ok) setConfirm(null);
  }

  // ---- form helpers ----
  var draft = stayForm ? stayForm.draft : null;
  var ownerPets = draft ? data.pets.filter(function (p) { return p.customer_id === draft.customer_id && (!p.archived_at || p.id === draft.pet_id); }) : [];
  var formKennels = houses.filter(function (k) { return !k.maintenance || (draft && k.id === draft.kennel_id); });
  var conflict = draft && draft.kennel_id && draft.check_in_on && draft.check_out_on >= draft.check_in_on
    ? findStayConflict(stays, draft, stayForm.id) : null;
  var warnVaccine = draft && draft.pet_id && overdueVaccine(draft.pet_id);

  function StayDetails(props) {
    var s = props.stay;
    var cost = estimatedCost(s);
    return (
      <div>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{petName(s.pet_id)} <span style={{ fontWeight: 400, color: MUTED_FG }}>· {ownerName(s.customer_id)}</span></div>
        <div style={{ color: MUTED_FG, fontSize: 12 }}>{formatDay(s.check_in_on)} → {formatDay(s.check_out_on)} · {stayLengthLabel(s)}{cost !== null ? " · est. " + fmt(cost) : ""}</div>
        {s.feeding_notes ? <div style={{ color: MUTED_FG, fontSize: 12, marginTop: 4 }}><strong>Feeding:</strong> {s.feeding_notes}</div> : null}
        {s.care_notes ? <div style={{ color: MUTED_FG, fontSize: 12, marginTop: 2 }}><strong>Notes:</strong> {s.care_notes}</div> : null}
        {s.medication_notes ? <div style={{ color: MUTED_FG, fontSize: 12, marginTop: 2 }}><strong>Medication:</strong> {s.medication_notes}</div> : null}
        {s.emergency_contact_name ? <div style={{ color: MUTED_FG, fontSize: 12, marginTop: 2 }}><strong>Emergency contact:</strong> {s.emergency_contact_name} · {s.emergency_contact_phone}</div> : null}
        {overdueDays(s, today) > 0 ? <div style={{ marginTop: 6 }}><Badge tone="danger">{overdueLabel(overdueDays(s, today))}</Badge></div> : null}
        {overdueVaccine(s.pet_id) ? <div style={{ marginTop: 6 }}><Badge tone="danger">Vaccination overdue</Badge></div> : null}
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Boarding"
        subtitle="Houses, current stays and check-in / check-out."
        actions={<div style={{ display: "flex", gap: 8 }}>
          {canEdit ? <Button variant="outline" onClick={function () { openKennel(null); }}>+ Add house</Button> : null}
          <Button onClick={function () { openNewStay("", false); }}>+ New stay</Button>
        </div>}
      />
      {!stayForm && !kennelForm && !confirm ? <ErrorLine>{err}</ErrorLine> : null}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 16 }}>
        {KENNEL_STATUSES.map(function (st) {
          return (
            <Card key={st} style={{ padding: "12px 16px" }}>
              <div style={{ fontSize: 22, fontWeight: 700 }}>{counts[st]}</div>
              <div style={{ fontSize: 12, color: MUTED_FG }}>{KENNEL_LABELS[st]}</div>
            </Card>
          );
        })}
      </div>

      {houses.length === 0 ? (
        <Card><EmptyState title="No houses yet"
          description={canEdit ? "Add the houses, suites or condos you board in. Pets are placed in a house when you create a stay." : "An administrator needs to add your houses first."}
          action={canEdit ? <Button onClick={function () { openKennel(null); }}>+ Add house</Button> : null} /></Card>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 16, marginBottom: 24 }}>
          {houses.map(function (k) {
            var st = kennelStatus(k, stays, today);
            var cur = currentStay(k.id, stays);
            var nxt = cur ? null : nextReservation(k.id, stays, today);
            return (
              <Card key={k.id} style={{ overflow: "hidden" }}>
                <div style={{ padding: "10px 16px", borderBottom: "1px solid " + BORDER, background: MUTED, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{k.name}</div>
                    <div style={{ color: MUTED_FG, fontSize: 12 }}>{k.kind}</div>
                  </div>
                  <Badge tone={KENNEL_TONES[st]}>{KENNEL_LABELS[st]}</Badge>
                </div>
                <div style={{ padding: "12px 16px", minHeight: 70 }}>
                  {cur ? <StayDetails stay={cur} /> : nxt ? (
                    <div><div style={{ fontSize: 11, fontWeight: 700, color: WARNING, marginBottom: 4 }}>ARRIVING</div><StayDetails stay={nxt} /></div>
                  ) : (
                    <p style={{ margin: 0, color: MUTED_FG, fontSize: 12 }}>
                      {st === "maintenance" ? "Out of service." : "Ready for a new arrival."}{k.notes ? " " + k.notes : ""}
                    </p>
                  )}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, padding: "8px 12px", borderTop: "1px solid " + BORDER, justifyContent: "flex-end" }}>
                  {cur ? <Button size="sm" variant="outline" ariaLabel={"Check out " + petName(cur.pet_id)} onClick={function () { setErr(""); setConfirm({ kind: "checkout", stay: cur }); }}>Check out</Button> : null}
                  {cur && extrasReady ? <Button size="sm" variant="outline" ariaLabel={"Services for " + petName(cur.pet_id)} onClick={function () { setErr(""); setExtrasStay(cur); }}>{servicesLabel(cur)}</Button> : null}
                  {cur ? <Button size="sm" variant="ghost" ariaLabel={"Edit stay for " + petName(cur.pet_id)} onClick={function () { openEditStay(cur); }}>Edit</Button> : null}
                  {!cur && nxt ? <Button size="sm" variant="outline" ariaLabel={"Check in " + petName(nxt.pet_id)} onClick={function () { setErr(""); setConfirm({ kind: "checkin", stay: nxt }); }}>Check in</Button> : null}
                  {!cur && nxt && extrasReady ? <Button size="sm" variant="outline" ariaLabel={"Services for " + petName(nxt.pet_id)} onClick={function () { setErr(""); setExtrasStay(nxt); }}>{servicesLabel(nxt)}</Button> : null}
                  {!cur && nxt ? <Button size="sm" variant="ghost" ariaLabel={"Edit stay for " + petName(nxt.pet_id)} onClick={function () { openEditStay(nxt); }}>Edit</Button> : null}
                  {!cur && !nxt && st === "available" ? <Button size="sm" variant="outline" ariaLabel={"Check in a pet to " + k.name} onClick={function () { openNewStay(k.id, true); }}>Check in a pet</Button> : null}
                  {canEdit && !cur ? (
                    <Button size="sm" variant="ghost" ariaLabel={(k.maintenance ? "End maintenance on " : "Maintenance on ") + k.name}
                      onClick={function () { run("pet_set_kennel_maintenance", { p_id: k.id, p_maintenance: !k.maintenance }); }}>
                      {k.maintenance ? "End maintenance" : "Maintenance"}
                    </Button>
                  ) : null}
                  {canEdit ? <Button size="sm" variant="ghost" ariaLabel={"Edit house " + k.name} onClick={function () { openKennel(k); }}>Edit house</Button> : null}
                  {canEdit ? <Button size="sm" variant="ghost-danger" ariaLabel={"Delete house " + k.name} onClick={function () { setErr(""); setConfirm({ kind: "delete", kennel: k }); }}>Delete</Button> : null}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {toInvoice.length > 0 ? (
        <>
          <h2 style={{ fontSize: 15, margin: "0 0 8px", color: FOREGROUND }}>Stays to invoice</h2>
          <Card style={{ marginBottom: 24 }}>
            {toInvoice.map(function (x, i) {
              return (
                <div key={x.id} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between", padding: "10px 16px", borderTop: i === 0 ? "none" : "1px solid " + BORDER }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{petName(x.pet_id)} <span style={{ fontWeight: 400, color: MUTED_FG }}>· {ownerName(x.customer_id)}</span></div>
                    <div style={{ color: MUTED_FG, fontSize: 12 }}>{formatDay(x.check_in_on)} → {formatDay(x.check_out_on)} · {stayLengthLabel(x)}</div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    {extrasReady ? <Button size="sm" variant="ghost" ariaLabel={"Services for " + petName(x.pet_id)} onClick={function () { setErr(""); setExtrasStay(x); }}>{servicesLabel(x)}</Button> : null}
                    <Button size="sm" variant="outline" ariaLabel={"Bill the stay of " + petName(x.pet_id)} onClick={function () { setErr(""); setBillStay(x); }}>Bill stay</Button>
                  </div>
                </div>
              );
            })}
          </Card>
        </>
      ) : null}

      <h2 style={{ fontSize: 15, margin: "0 0 8px", color: FOREGROUND }}>Arrivals</h2>
      {arrivals.length === 0 ? (
        <Card style={{ padding: 16, marginBottom: 24, color: MUTED_FG, fontSize: 13 }}>No reserved stays.</Card>
      ) : (
        <Card style={{ marginBottom: 24 }}>
          {arrivals.map(function (s, i) {
            return (
              <div key={s.id} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between", padding: "10px 16px", borderTop: i === 0 ? "none" : "1px solid " + BORDER }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{petName(s.pet_id)} <span style={{ fontWeight: 400, color: MUTED_FG }}>· {ownerName(s.customer_id)}</span></div>
                  <div style={{ color: MUTED_FG, fontSize: 12 }}>
                    {(kennelsById[s.kennel_id] || { name: "Unknown house" }).name} · {formatDay(s.check_in_on)} → {formatDay(s.check_out_on)} · {stayLengthLabel(s)}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  <Badge tone="warning">{STAY_LABELS[s.status]}</Badge>
                  <Button size="sm" variant="outline" ariaLabel={"Check in " + petName(s.pet_id) + " now"} onClick={function () { setErr(""); setConfirm({ kind: "checkin", stay: s }); }}>Check in</Button>
                  <Button size="sm" variant="ghost-danger" ariaLabel={"Cancel stay for " + petName(s.pet_id)} onClick={function () { setErr(""); setConfirm({ kind: "cancel", stay: s }); }}>Cancel</Button>
                </div>
              </div>
            );
          })}
        </Card>
      )}

      {houses.length > 0 ? (
        <div>
          <h2 style={{ fontSize: 15, margin: "0 0 8px", color: FOREGROUND }}>Occupancy, next 14 days</h2>
          <Card style={{ padding: 16, overflowX: "auto" }}>
            <div style={{ minWidth: 640, display: "grid", gridTemplateColumns: "110px repeat(14, 1fr)", gap: 2, fontSize: 10 }}>
              <div />
              {days.map(function (d) { return <div key={d} style={{ textAlign: "center", color: MUTED_FG }}>{d.slice(8)}</div>; })}
              {houses.map(function (k) {
                return (
                  <React.Fragment key={k.id}>
                    <div style={{ fontSize: 12, fontWeight: 600, padding: "2px 6px 2px 0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{k.name}</div>
                    {days.map(function (d) {
                      var cell = timelineCell(k.id, stays, d);
                      var bg = cell ? (cell.status === "occupied" ? PRIMARY + "B3" : INFO + "80") : k.maintenance ? BORDER : MUTED;
                      var title = cell ? petName(cell.pet_id) + " (" + STAY_LABELS[cell.status] + ")" : k.maintenance ? "Maintenance" : "Free";
                      return <div key={d} title={k.name + ", " + d + ": " + title} style={{ height: 18, borderRadius: 3, background: bg }} />;
                    })}
                  </React.Fragment>
                );
              })}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 16, marginTop: 12, fontSize: 12, color: MUTED_FG }}>
              <span><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 2, background: PRIMARY + "B3", marginRight: 6 }} />Checked in</span>
              <span><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 2, background: INFO + "80", marginRight: 6 }} />Reserved</span>
              <span><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 2, background: MUTED, border: "1px solid " + BORDER, marginRight: 6 }} />Free</span>
            </div>
          </Card>
        </div>
      ) : null}

      <Modal open={!!stayForm} onClose={closeStay} title={stayForm && stayForm.mode === "edit" ? "Edit stay" : "New stay"}
        description="The system checks the house and the pet are free for these dates before saving."
        footer={<>
          <Button variant="ghost" onClick={closeStay} disabled={busy}>Cancel</Button>
          <Button onClick={saveStay} disabled={busy}>{busy ? "Saving…" : stayForm && stayForm.mode === "edit" ? "Save changes" : draft && draft.check_in_now ? "Check in" : "Reserve"}</Button>
        </>}>
        {draft ? (
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Customer" htmlFor="stay-customer">
              <select id="stay-customer" style={inputStyle} value={draft.customer_id} disabled={stayForm.mode === "edit"} onChange={function (e) { setStayField("customer_id", e.target.value); }}>
                <option value="">Choose a customer…</option>
                {data.customers.map(function (c) { return <option key={c.id} value={c.id}>{c.name}</option>; })}
              </select>
            </Field>
            <Field label="Pet" htmlFor="stay-pet">
              <select id="stay-pet" style={inputStyle} value={draft.pet_id} disabled={stayForm.mode === "edit" || !draft.customer_id} onChange={function (e) { setStayField("pet_id", e.target.value); }}>
                <option value="">{draft.customer_id && ownerPets.length === 0 ? "This customer has no pets yet" : "Choose a pet…"}</option>
                {ownerPets.map(function (p) { return <option key={p.id} value={p.id}>{p.name} ({p.species})</option>; })}
              </select>
            </Field>
            {warnVaccine ? <Badge tone="danger">This pet has an overdue vaccination</Badge> : null}
            <Field label="House" htmlFor="stay-kennel">
              <select id="stay-kennel" style={inputStyle} value={draft.kennel_id} onChange={function (e) { setStayField("kennel_id", e.target.value); }}>
                <option value="">Choose a house…</option>
                {formKennels.map(function (k) { return <option key={k.id} value={k.id}>{k.name} · {k.kind}</option>; })}
              </select>
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Check-in" htmlFor="stay-in"><input id="stay-in" type="date" style={inputStyle} value={draft.check_in_on} onChange={function (e) { setStayField("check_in_on", e.target.value); }} /></Field>
              <Field label="Check-out" htmlFor="stay-out"><input id="stay-out" type="date" style={inputStyle} value={draft.check_out_on} min={draft.check_in_on} onChange={function (e) { setStayField("check_out_on", e.target.value); }} /></Field>
            </div>
            {stayForm.mode === "add" ? (
              <Field label="Boarding rate (optional)" htmlFor="stay-service">
                <select id="stay-service" style={inputStyle} value={draft.service_id} onChange={function (e) { setStayField("service_id", e.target.value); }}>
                  <option value="">{boardingServices.length ? "Choose a boarding option (or bill later)" : "No rate"}</option>
                  {boardingServices.map(function (s) { return <option key={s.id} value={s.id}>{s.name} · {fmt(s.price)} per night</option>; })}
                </select>
              </Field>
            ) : null}
            {stayForm.mode === "add" && boardingServices.length === 0 ? (
              <p role="note" style={{ margin: 0, fontSize: 12, color: MUTED_FG }}>No boarding options yet. Add each option (for example Full Board and Half Board) as a service in the Grooming tab with the category Boarding and its nightly price. They will appear here automatically, and the price is copied onto the stay.</p>
            ) : null}
            <Field label="Feeding (optional)" htmlFor="stay-feeding"><textarea id="stay-feeding" rows={2} style={inputStyle} value={draft.feeding_notes} onChange={function (e) { setStayField("feeding_notes", e.target.value); }} /></Field>
            <Field label="Care notes (optional)" htmlFor="stay-notes"><textarea id="stay-notes" rows={2} style={inputStyle} value={draft.care_notes} onChange={function (e) { setStayField("care_notes", e.target.value); }} /></Field>
            <Field label="Medication instructions (optional)" htmlFor="stay-medication"><textarea id="stay-medication" rows={2} maxLength={500} placeholder="What to give, how much, and when" style={inputStyle} value={draft.medication_notes} onChange={function (e) { setStayField("medication_notes", e.target.value); }} /></Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Emergency contact name (optional)" htmlFor="stay-ec-name"><input id="stay-ec-name" maxLength={80} style={inputStyle} value={draft.emergency_contact_name} onChange={function (e) { setStayField("emergency_contact_name", e.target.value); }} /></Field>
              <Field label="Emergency contact number (optional)" htmlFor="stay-ec-phone"><input id="stay-ec-phone" inputMode="tel" maxLength={MAX_CONTACT_NUMBER} style={inputStyle} value={draft.emergency_contact_phone} onChange={function (e) { setStayField("emergency_contact_phone", e.target.value); }} /></Field>
            </div>
            {stayForm.mode === "add" ? (
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={!!draft.check_in_now} onChange={function (e) { setStayField("check_in_now", e.target.checked); }} />
                Check in now (the pet is arriving)
              </label>
            ) : null}
            {conflict ? <ErrorLine>{conflict === "kennel" ? "That house looks taken for some of these dates." : "This pet already has a stay on some of these dates."} The system will confirm when you save.</ErrorLine> : null}
            <ErrorLine>{err}</ErrorLine>
          </div>
        ) : null}
      </Modal>

      {extrasStay ? <VisitExtrasModal kind="stay" source={extrasStay} pet={(data.pets || []).filter(function (p) { return p.id === extrasStay.pet_id; })[0]}
        petName={petName(extrasStay.pet_id)} ownerName={ownerName(extrasStay.customer_id)}
        onClose={function () { setExtrasStay(null); }} onChanged={reload} /> : null}
      {billStay ? <StayInvoiceModal stay={billStay} petName={petName(billStay.pet_id)} ownerName={ownerName(billStay.customer_id)}
        onClose={function () { setBillStay(null); }} onCreated={reload} /> : null}

      <Modal open={!!kennelForm} onClose={closeKennel} title={kennelForm && kennelForm.id ? "Edit house" : "Add house"}
        footer={<>
          <Button variant="ghost" onClick={closeKennel} disabled={busy}>Cancel</Button>
          <Button onClick={saveKennel} disabled={busy}>{busy ? "Saving…" : kennelForm && kennelForm.id ? "Save changes" : "Add house"}</Button>
        </>}>
        {kennelForm ? (
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="House name" htmlFor="house-name"><input id="house-name" style={inputStyle} value={kennelForm.draft.name} onChange={function (e) { setKennelField("name", e.target.value); }} placeholder="e.g. Suite 1" /></Field>
            <Field label="Type" htmlFor="house-kind"><input id="house-kind" style={inputStyle} value={kennelForm.draft.kind} onChange={function (e) { setKennelField("kind", e.target.value); }} placeholder="e.g. Deluxe suite, Standard, Feline" /></Field>
            <Field label="Notes (optional)" htmlFor="house-notes"><textarea id="house-notes" rows={2} style={inputStyle} value={kennelForm.draft.notes} onChange={function (e) { setKennelField("notes", e.target.value); }} /></Field>
            <ErrorLine>{err}</ErrorLine>
          </div>
        ) : null}
      </Modal>

      <Modal open={!!confirm} onClose={function () { if (!busy) { setConfirm(null); setErr(""); } }}
        title={!confirm ? "" : confirm.kind === "checkout" ? "Check out " + petName(confirm.stay.pet_id) + "?"
          : confirm.kind === "checkin" ? "Check in " + petName(confirm.stay.pet_id) + "?"
          : confirm.kind === "cancel" ? "Cancel this reservation?" : "Delete " + confirm.kennel.name + "?"}
        footer={<>
          <Button variant="ghost" onClick={function () { setConfirm(null); setErr(""); }} disabled={busy}>Keep as is</Button>
          {confirm ? (
            <Button variant={confirm.kind === "cancel" || confirm.kind === "delete" ? "danger" : "primary"} disabled={busy}
              onClick={function () {
                if (confirm.kind === "delete") deleteKennel(confirm.kennel);
                else changeStatus(confirm.stay, confirm.kind === "checkout" ? "checked-out" : confirm.kind === "checkin" ? "occupied" : "cancelled");
              }}>
              {busy ? "Working…" : confirm.kind === "checkout" ? "Check out" : confirm.kind === "checkin" ? "Check in" : confirm.kind === "cancel" ? "Cancel reservation" : "Delete house"}
            </Button>
          ) : null}
        </>}>
        <p style={{ margin: 0, fontSize: 13, color: FOREGROUND, lineHeight: 1.5 }}>
          {!confirm ? "" : confirm.kind === "checkout" ? ((earlyNights(confirm.stay, today) > 0 ? earlyLabel(earlyNights(confirm.stay, today)) + " The full booked stay is still charged. " : overdueDays(confirm.stay, today) > 0 ? overdueLabel(overdueDays(confirm.stay, today)) + ". Each late day is charged as an extra night. " : "") + "This frees the house straight away, even if the planned check-out date is later.")
            : confirm.kind === "checkin" ? "The house will show as occupied from now."
            : confirm.kind === "cancel" ? "This frees the house for those dates. A cancelled stay can't be restored."
            : "Only houses with no stay history can be deleted. Otherwise put it in maintenance."}
        </p>
        <ErrorLine>{err}</ErrorLine>
      </Modal>
    </div>
  );
}
