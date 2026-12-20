// src/pages/pet/VisitExtrasModal.jsx
//
// Extra services (groom, nail clipping, anything under Grooming or Add-on) on one boarding stay or one daycare
// visit, so a pet that comes "purely for boarding" can still be billed for the extras it had. Prices are
// copied from the service list when the extra is added (migration 122). Where it ends up on the bill:
//   * the stay / visit has no invoice yet: it is added to the bill when you invoice it;
//   * the invoice is unpaid or part-paid: the line is put on that invoice straight away;
//   * the invoice is already fully paid: it waits, and can be billed on its own invoice from here.
// A new service option (for example "Nail clipping") can be created on the spot; it joins the service list.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { db, dbRpcAuth } from "../../lib/db";
import { fmt } from "../../lib/utils";
import { MUTED_FG, FOREGROUND, BORDER } from "./theme";
import { newIdempotencyKey, todayKey } from "./invoiceData";
import { validateService, serviceRow, isDuplicateService } from "./serviceData";
import { extraServices, extraState, extraInvoiceNumber, canRemoveExtra, unbilledExtras, extrasTotal, lineTotal, validateExtra, extraErrorMessage, EXTRA_CATEGORIES } from "./extrasData";
import { Button, Field, ErrorLine, Modal, Badge, inputStyle } from "./ui";

var STATE_BADGE = { unbilled: ["neutral", "Not billed yet"], open: ["info", "On the invoice"], paid: ["success", "Paid"] };

export default function VisitExtrasModal({ kind, source, pet, petName, ownerName, onClose, onChanged }) {
  var isStay = kind === "stay";
  var extrasS = useState([]); var extras = extrasS[0]; var setExtras = extrasS[1];
  var invS = useState(null); var invoice = invS[0]; var setInvoice = invS[1];
  var svcS = useState([]); var services = svcS[0]; var setServices = svcS[1];
  var loadS = useState("loading"); var load = loadS[0]; var setLoad = loadS[1];
  var formS = useState({ service_id: "", quantity: "1", performed_on: todayKey(), note: "" }); var form = formS[0]; var setForm = formS[1];
  var newS = useState(null); var neu = newS[0]; var setNeu = newS[1];                    // { name, price, category } while creating a service option
  var busyS = useState(false); var busy = busyS[0]; var setBusy = busyS[1];
  var errS = useState(""); var err = errS[0]; var setErr = errS[1];
  var noteS = useState(""); var flash = noteS[0]; var setFlash = noteS[1];
  var alive = useRef(true);

  var filter = (isStay ? "stay_id=eq." : "daycare_visit_id=eq.") + source.id;
  var refresh = useCallback(async function () {
    var res = await Promise.all([
      db("GET", "pet_visit_extras", null, "?select=*,pet_invoice_lines(id,pet_invoices(invoice_number,status))&" + filter + "&order=created_at.asc&limit=200"),
      db("GET", "pet_invoices", null, "?select=id,invoice_number,status,total,amount_paid&" + (isStay ? "stay_id=eq." : "daycare_visit_id=eq.") + source.id + "&status=not.in.(void,refunded)&limit=1"),
      db("GET", "pet_services", null, "?select=id,name,category,price,active,species&active=eq.true&order=name.asc&limit=1000"),
    ]);
    if (!alive.current) return;
    if (!Array.isArray(res[0]) || !Array.isArray(res[2])) { setLoad("error"); return; }
    setExtras(res[0]); setInvoice(Array.isArray(res[1]) && res[1][0] ? res[1][0] : null); setServices(res[2]); setLoad("ready");
  }, [source.id, isStay]);
  useEffect(function () { alive.current = true; refresh(); return function () { alive.current = false; }; }, [refresh]);

  var options = extraServices(services, pet && pet.species);
  var unbilled = unbilledExtras(extras);
  var mainPaid = invoice && invoice.status === "paid";
  var closed = isStay ? source.status === "cancelled" : (source.status === "cancelled" || source.status === "no-show");

  function setF(k, v) { var o = {}; o[k] = v; setForm(Object.assign({}, form, o)); }

  async function add() {
    var msg = validateExtra(form);
    if (msg) { setErr(msg); return; }
    setBusy(true); setErr(""); setFlash("");
    var res = await dbRpcAuth("pet_add_visit_extra", {
      p_source_type: kind, p_source_id: source.id, p_service_id: form.service_id, p_quantity: Number(form.quantity),
      p_performed_on: form.performed_on || null, p_note: form.note || null,
    });
    if (!alive.current) return;
    setBusy(false);
    if (res.error) { setErr(extraErrorMessage(res.error)); return; }
    setForm({ service_id: "", quantity: "1", performed_on: todayKey(), note: "" });
    setFlash(invoice && invoice.status !== "paid" ? "Added, and put on invoice " + invoice.invoice_number + "." : mainPaid ? "Added. The invoice is fully paid, so bill it below." : "Added. It will be on the bill when you invoice this " + (isStay ? "stay" : "visit") + ".");
    await refresh(); onChanged();
  }

  async function remove(x) {
    setBusy(true); setErr(""); setFlash("");
    var res = await dbRpcAuth("pet_remove_visit_extra", { p_extra_id: x.id });
    if (!alive.current) return;
    setBusy(false);
    if (res.error) { setErr(extraErrorMessage(res.error)); return; }
    await refresh(); onChanged();
  }

  var keyRef = useRef(newIdempotencyKey());
  async function billSeparately() {
    setBusy(true); setErr(""); setFlash("");
    var res = await dbRpcAuth("pet_invoice_unbilled_extras", {
      p_idempotency_key: keyRef.current, p_source_type: kind, p_source_id: source.id, p_discount_type: "amount", p_discount_value: 0, p_due_date: null, p_notes: null,
    });
    if (!alive.current) return;
    setBusy(false);
    if (res.error) { setErr(extraErrorMessage(res.error)); return; }
    keyRef.current = newIdempotencyKey();
    setFlash("Billed on a new invoice. You'll find it under Invoices.");
    await refresh(); onChanged();
  }

  async function createOption() {
    var draft = { name: neu.name, category: neu.category, price: neu.price, duration_minutes: "", species: [], active: true };
    var msg = validateService(draft);
    if (msg) { setErr(msg); return; }
    var row = serviceRow(draft);
    if (isDuplicateService(services, row)) { setErr("There is already a " + row.category + " service called " + row.name + "."); return; }
    setBusy(true); setErr("");
    var created = await db("POST", "pet_services", row);
    if (!alive.current) return;
    setBusy(false);
    if (!Array.isArray(created) || !created[0]) { setErr("Couldn't save the service. Check your connection and try again."); return; }
    setServices(services.concat([created[0]]));
    setForm(Object.assign({}, form, { service_id: created[0].id }));
    setNeu(null);
    setFlash(row.name + " is now in your service list.");
  }

  var footer = <Button onClick={onClose} disabled={busy}>Done</Button>;
  return (
    <Modal open onClose={busy ? function () {} : onClose} title={"Services for " + petName} description={ownerName + " · extra services on this " + (isStay ? "stay" : "visit")} footer={footer} width={640}>
      {load === "loading" ? <div style={{ color: MUTED_FG, fontSize: 13 }}>Loading…</div> : null}
      {load === "error" ? <ErrorLine>Couldn't load the services. Check your connection and try again.</ErrorLine> : null}
      {load === "ready" ? (
        <div style={{ display: "grid", gap: 14 }}>
          <div style={{ fontSize: 13, color: MUTED_FG }}>
            {invoice ? (mainPaid
              ? "The " + (isStay ? "stay" : "visit") + " invoice " + invoice.invoice_number + " is fully paid. Anything you add now is billed on its own invoice."
              : "Services you add are put straight onto invoice " + invoice.invoice_number + ".")
              : "Services you add are included when you invoice this " + (isStay ? "stay" : "visit") + "."}
          </div>

          {extras.length ? (
            <div style={{ border: "1px solid " + BORDER, borderRadius: 12 }}>
              {extras.map(function (x, i) {
                var st = extraState(x); var b = STATE_BADGE[st];
                return (
                  <div key={x.id} style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", padding: "8px 12px", borderTop: i === 0 ? "none" : "1px solid " + BORDER }}>
                    <div style={{ fontSize: 13, color: FOREGROUND }}>
                      {x.description} × {x.quantity} · {fmt(lineTotal(x))}
                      <div style={{ fontSize: 11, color: MUTED_FG }}>{x.performed_on}{x.note ? " · " + x.note : ""}{st !== "unbilled" ? " · " + extraInvoiceNumber(x) : ""}</div>
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <Badge tone={b[0]}>{b[1]}</Badge>
                      {canRemoveExtra(x) ? <Button size="sm" variant="ghost-danger" disabled={busy} ariaLabel={"Remove " + x.description} onClick={function () { remove(x); }}>Remove</Button> : null}
                    </div>
                  </div>
                );
              })}
              <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 12px", borderTop: "1px solid " + BORDER, fontSize: 13, fontWeight: 700 }}><span>Services total</span><span>{fmt(extrasTotal(extras))}</span></div>
            </div>
          ) : <div style={{ fontSize: 13, color: MUTED_FG }}>No extra services yet.</div>}

          {mainPaid && unbilled.length ? (
            <Button variant="outline" onClick={billSeparately} disabled={busy}>{busy ? "Billing…" : "Bill " + fmt(extrasTotal(unbilled)) + " on a new invoice"}</Button>
          ) : null}

          {closed ? <div style={{ fontSize: 13, color: MUTED_FG }}>This {isStay ? "stay" : "visit"} was cancelled, so no more services can be added.</div> : (
            <div style={{ display: "grid", gap: 10, borderTop: "1px solid " + BORDER, paddingTop: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 13 }}>Add a service</div>
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
                <Field label="Service" htmlFor="vx-service">
                  <select id="vx-service" style={inputStyle} value={form.service_id} onChange={function (e) { setF("service_id", e.target.value); }}>
                    <option value="">{options.length ? "Choose a service…" : "No services yet, create one below"}</option>
                    {options.map(function (s) { return <option key={s.id} value={s.id}>{s.name} · {fmt(s.price)}</option>; })}
                  </select>
                </Field>
                <Field label="Quantity" htmlFor="vx-qty"><input id="vx-qty" inputMode="numeric" style={inputStyle} value={form.quantity} onChange={function (e) { setF("quantity", e.target.value); }} /></Field>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 10 }}>
                <Field label="Date done" htmlFor="vx-date"><input id="vx-date" type="date" max={todayKey()} style={inputStyle} value={form.performed_on} onChange={function (e) { setF("performed_on", e.target.value); }} /></Field>
                <Field label="Note (optional)" htmlFor="vx-note"><input id="vx-note" maxLength={200} style={inputStyle} value={form.note} onChange={function (e) { setF("note", e.target.value); }} /></Field>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button onClick={add} disabled={busy || !form.service_id}>{busy ? "Adding…" : "Add service"}</Button>
                {neu ? null : <Button variant="ghost" onClick={function () { setErr(""); setNeu({ name: "", price: "", category: EXTRA_CATEGORIES[1] }); }}>+ New service option</Button>}
              </div>
              {neu ? (
                <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr auto", gap: 8, alignItems: "end", background: "transparent" }}>
                  <Field label="New service name" htmlFor="vx-new-name"><input id="vx-new-name" style={inputStyle} value={neu.name} onChange={function (e) { setNeu(Object.assign({}, neu, { name: e.target.value })); }} /></Field>
                  <Field label="Price (KES)" htmlFor="vx-new-price"><input id="vx-new-price" inputMode="numeric" style={inputStyle} value={neu.price} onChange={function (e) { setNeu(Object.assign({}, neu, { price: e.target.value })); }} /></Field>
                  <Field label="Type" htmlFor="vx-new-cat">
                    <select id="vx-new-cat" style={inputStyle} value={neu.category} onChange={function (e) { setNeu(Object.assign({}, neu, { category: e.target.value })); }}>
                      {EXTRA_CATEGORIES.map(function (c) { return <option key={c} value={c}>{c}</option>; })}
                    </select>
                  </Field>
                  <div style={{ display: "flex", gap: 6 }}>
                    <Button size="sm" onClick={createOption} disabled={busy}>Save option</Button>
                    <Button size="sm" variant="ghost" onClick={function () { setNeu(null); setErr(""); }} disabled={busy}>Cancel</Button>
                  </div>
                </div>
              ) : null}
            </div>
          )}
          {flash ? <div role="status" style={{ fontSize: 13, color: FOREGROUND }}>{flash}</div> : null}
          <ErrorLine>{err}</ErrorLine>
        </div>
      ) : null}
    </Modal>
  );
}
