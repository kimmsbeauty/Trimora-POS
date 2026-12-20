// src/pages/pet/DaycareCheckoutModal.jsx
//
// Bill (and optionally collect) one daycare visit, at ANY stage: before the pet leaves, when it is ready, or
// for an earlier day. The charge comes from the database (pet_daycare_billing); pet_daycare_checkout then
// records the real drop-off and pick-up times, completes the visit and creates the invoice in ONE transaction,
// using the existing invoice tables. Payment is taken afterwards in Invoices & Payments like any other invoice.
//   * "Pet has left" ticked: drop-off and pick-up times are recorded (they default to what is on record or the
//     booking, and may be set to the times it really happened) and any late-pickup fee is worked out from them.
//   * "Pet has left" unticked: only the invoice is made (the booked visit, no late fee yet); the pet stays on the
//     board and collecting it later records the pick-up on that same invoice.
// The booked visit is always charged; late-pickup hours appear only if the business switched that rule on,
// and staff can reduce them (never raise).
import React, { useEffect, useRef, useState } from "react";
import { db, dbRpcAuth } from "../../lib/db";
import { fmt } from "../../lib/utils";
import { MUTED_FG, FOREGROUND } from "./theme";
import { newIdempotencyKey } from "./invoiceData";
import { PLAN_LABELS, timeLabel, clampLateHours, previewTotals, daycareErrorMessage, durationLabel, localToInstant, instantToLocal, validateCheckoutTimes } from "./daycareData";
import { unbilledExtras, extrasTotal, lineTotal } from "./extrasData";
import { Button, Field, ErrorLine, Modal, Badge, inputStyle } from "./ui";

export default function DaycareCheckoutModal({ visit, petName, ownerName, onClose, onDone, onOpenInvoice }) {
  var finished = visit.status === "completed";
  var leftByDefault = visit.status === "ready-for-pickup" || finished || new Date(visit.scheduled_end).getTime() <= Date.now();
  var xS = useState([]); var extras = xS[0]; var setExtras = xS[1];   // extra services (groom, nail clipping...) still to bill
  var infoS = useState(null); var info = infoS[0]; var setInfo = infoS[1];
  var loadS = useState("loading"); var load = loadS[0]; var setLoad = loadS[1];
  var lateS = useState("0"); var late = lateS[0]; var setLate = lateS[1];
  var dTypeS = useState("amount"); var dType = dTypeS[0]; var setDType = dTypeS[1];
  var dValS = useState(""); var dVal = dValS[0]; var setDVal = dValS[1];
  var notesS = useState(""); var notes = notesS[0]; var setNotes = notesS[1];
  var busyS = useState(false); var busy = busyS[0]; var setBusy = busyS[1];
  var errS = useState(""); var err = errS[0]; var setErr = errS[1];
  var doneS = useState(null); var done = doneS[0]; var setDone = doneS[1]; // { invoiceId, collected }
  var leftS = useState(leftByDefault); var left = leftS[0]; var setLeft = leftS[1];
  var dropS = useState(instantToLocal(visit.checked_in_at || (new Date(visit.scheduled_start).getTime() > Date.now() ? new Date().toISOString() : visit.scheduled_start)));
  var drop = dropS[0]; var setDrop = dropS[1];
  var pickS = useState(instantToLocal(finished ? visit.collected_at : (new Date(visit.scheduled_end).getTime() > Date.now() ? new Date().toISOString() : visit.scheduled_end)));
  var pick = pickS[0]; var setPick = pickS[1];
  var keyRef = useRef(newIdempotencyKey());
  var alive = useRef(true);

  var timesMsg = left && !finished ? validateCheckoutTimes(drop, pick) : "";
  var pickInstant = left && !finished && pick && !timesMsg ? localToInstant(pick) : null;

  useEffect(function () {
    alive.current = true;
    dbRpcAuth("pet_daycare_billing", { p_visit_id: visit.id, p_pickup_at: pickInstant }).then(function (res) {
      if (!alive.current) return;
      var row = res && Array.isArray(res.data) ? res.data[0] : null;
      if (res.error || !row) { setErr(daycareErrorMessage(res && res.error)); setLoad("error"); return; }
      setErr(""); setInfo(row); setLate(String(row.late_hours)); setLoad("ready");
    });
    return function () { alive.current = false; };
  }, [visit.id, pickInstant]);

  // Optional: empty until migration 122 is applied.
  useEffect(function () {
    var live = true;
    db("GET", "pet_visit_extras", null, "?select=*,pet_invoice_lines(id,pet_invoices(invoice_number,status))&daycare_visit_id=eq." + visit.id + "&order=created_at.asc&limit=200").then(function (r) {
      if (live && Array.isArray(r)) setExtras(unbilledExtras(r));
    });
    return function () { live = false; };
  }, [visit.id]);

  var hasInvoice = !!(info && info.invoice_id);
  // Billing before the pet has left never carries a late fee; the database does the same.
  var t = info ? previewTotals(info, left ? late : 0, dType, dVal, extrasTotal(extras)) : null;
  var recordOnly = hasInvoice && !finished; // billed earlier; this visit only needs its pick-up recorded

  async function checkout() {
    if (timesMsg) { setErr(timesMsg); return; }
    setBusy(true); setErr("");
    var res = await dbRpcAuth("pet_daycare_checkout", {
      p_idempotency_key: keyRef.current, p_visit_id: visit.id, p_late_hours: left ? t.lateHours : 0,
      p_discount_type: dType, p_discount_value: Number(dVal) || 0, p_due_date: null, p_notes: notes,
      p_dropoff_at: left && !finished ? localToInstant(drop) : null, p_pickup_at: left && !finished ? localToInstant(pick) : null, p_complete: !!left,
    });
    if (!alive.current) return;
    setBusy(false);
    if (res.error) { setErr(daycareErrorMessage(res.error)); return; }
    setDone({ invoiceId: res.data || null, collected: !!left }); onDone();
  }

  var actionLabel = recordOnly ? "Record pick-up" : left ? "Check out & invoice" : "Create invoice";
  var busyLabel = recordOnly ? "Saving…" : left ? "Checking out…" : "Creating…";
  var footer = done ? (
    <>
      {done.invoiceId ? <Button variant="outline" onClick={function () { onOpenInvoice(done.invoiceId); }}>Open invoice</Button> : null}
      <Button onClick={onClose}>Close</Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={onClose} disabled={busy}>Not now</Button>
      <Button onClick={checkout} disabled={busy || load !== "ready" || !t || !!timesMsg || (hasInvoice && finished) || (recordOnly && !left)}>{busy ? busyLabel : actionLabel}</Button>
    </>
  );

  return (
    <Modal open onClose={busy ? function () {} : onClose} title={(left || finished ? "Check out " : "Invoice ") + petName} description={ownerName} footer={footer}>
      {load === "loading" ? <div style={{ color: MUTED_FG, fontSize: 13 }}>Working out the charge…</div> : null}
      {load === "error" ? <ErrorLine>{err}</ErrorLine> : null}
      {done ? (
        <div style={{ fontSize: 14, color: FOREGROUND }}>
          {done.collected ? petName + " has been collected and the visit is complete. " : "The invoice has been created and " + petName + " stays on the board. "}
          {done.invoiceId ? "The invoice is under Invoices & Payments, where you can take payment." : "There was nothing to charge, so no invoice was needed."}
        </div>
      ) : null}
      {!done && hasInvoice ? <div style={{ fontSize: 14, marginBottom: 10 }}>This visit is already billed on invoice <strong>{info.invoice_number}</strong>.{recordOnly ? " Tick “Pet has left” to record the pick-up; it will not be billed again." : ""}</div> : null}
      {!done && load === "ready" && t && !(hasInvoice && finished) ? (
        <div style={{ display: "grid", gap: 12 }}>
          <div style={{ fontSize: 13, color: MUTED_FG }}>
            {PLAN_LABELS[info.plan]} · booked {timeLabel(visit.scheduled_start)}–{timeLabel(info.scheduled_end)} ({durationLabel(visit.scheduled_start, info.scheduled_end)}).
            The booked visit is always charged, even when the pet leaves early.
          </div>
          {!finished ? (
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
              <input type="checkbox" checked={left} onChange={function (e) { setLeft(e.target.checked); setErr(""); }} />
              <span>Pet has left (record drop-off and pick-up)</span>
            </label>
          ) : (
            <div style={{ fontSize: 13, color: MUTED_FG }}>Arrived {timeLabel(visit.checked_in_at)}, collected {timeLabel(visit.collected_at)}.</div>
          )}
          {left && !finished ? (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <Field label="Drop-off (arrived)" htmlFor="dc-drop"><input id="dc-drop" type="datetime-local" style={inputStyle} value={drop} onChange={function (e) { setDrop(e.target.value); setErr(""); }} /></Field>
              <Field label="Pick-up (left)" htmlFor="dc-pick"><input id="dc-pick" type="datetime-local" style={inputStyle} value={pick} onChange={function (e) { setPick(e.target.value); setErr(""); }} /></Field>
            </div>
          ) : null}
          {timesMsg ? <ErrorLine>{timesMsg}</ErrorLine> : null}
          {!recordOnly ? (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 6, fontSize: 14 }}>
                <span>{info.service_name} {info.plan === "hourly" ? "× " + info.units + (info.units === 1 ? " hour" : " hours") : ""} @ {fmt(info.unit_price)}</span><span>{fmt(t.base)}</span>
                {left && info.late_hours > 0 ? <><span>{t.lateHours} late {t.lateHours === 1 ? "hour" : "hours"} × {fmt(info.late_unit_price)}</span><span>{fmt(t.lateTotal)}</span></> : null}
                {extras.map(function (x) { return <React.Fragment key={x.id}><span>{x.description} × {x.quantity}</span><span>{fmt(lineTotal(x))}</span></React.Fragment>; })}
                {t.discount > 0 ? <><span>Discount</span><span>- {fmt(t.discount)}</span></> : null}
                <strong>Total</strong><strong>{fmt(t.total)}</strong>
              </div>
              {left && info.minutes_overdue > 0 && !info.late_fee_enabled ? <Badge tone="neutral">{info.minutes_overdue} min past scheduled pickup · no late fee is set up</Badge> : null}
              {left && info.late_hours > 0 ? (
                <Field label={"Late hours to charge (up to " + info.late_hours + ")"} htmlFor="dc-late">
                  <input id="dc-late" type="number" min={0} max={info.late_hours} inputMode="numeric" style={inputStyle} value={late}
                    onChange={function (e) { setLate(e.target.value); }} onBlur={function () { setLate(String(clampLateHours(late, info.late_hours))); }} />
                </Field>
              ) : null}
              {left && info.late_hours > 0 && t.lateHours === 0 ? <Badge tone="warning">Late charge waived</Badge> : null}
              {!left ? <div style={{ fontSize: 12, color: MUTED_FG }}>Billing before pick-up charges the booked visit only. Any late-pickup fee is not added to this invoice.</div> : null}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="Discount (optional)" htmlFor="dc-disc"><input id="dc-disc" inputMode="numeric" style={inputStyle} value={dVal} onChange={function (e) { setDVal(e.target.value); }} /></Field>
                <Field label="Discount type" htmlFor="dc-disc-type">
                  <select id="dc-disc-type" style={inputStyle} value={dType} onChange={function (e) { setDType(e.target.value); }}>
                    <option value="amount">Amount (KES)</option><option value="percent">Percent</option>
                  </select>
                </Field>
              </div>
              <Field label="Note for the invoice (optional)" htmlFor="dc-notes"><textarea id="dc-notes" rows={2} style={inputStyle} value={notes} onChange={function (e) { setNotes(e.target.value); }} /></Field>
            </>
          ) : null}
          <ErrorLine>{err}</ErrorLine>
        </div>
      ) : null}
    </Modal>
  );
}
