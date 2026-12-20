// src/pages/pet/InvoiceEditModal.jsx
//
// Correct an invoice that was already prepared (unpaid or part-paid). Existing lines keep the price they had; a
// line added here takes today's catalogue price. The database (pet_edit_invoice, migration 122) keeps the invoice
// number, re-totals, never lets the total fall below what was already paid, puts product stock back or takes more
// out, and records a before / after copy with the reason. A fully paid invoice cannot be edited (refund it).
import React, { useEffect, useRef, useState } from "react";
import { db, dbRpcAuth } from "../../lib/db";
import { fmt } from "../../lib/utils";
import { MUTED_FG, FOREGROUND, BORDER } from "./theme";
import { invoiceErrorMessage, todayKey, canEditInvoice, editRowsFromInvoice, editTotals, validateEdit, editLinesPayload } from "./invoiceData";
import { Button, Field, ErrorLine, Modal, Badge, inputStyle } from "./ui";

var NEXT_KEY = 0;
function newKey() { NEXT_KEY += 1; return "new" + NEXT_KEY; }

export default function InvoiceEditModal({ invoice, onClose, onSaved }) {
  var rowsS = useState(function () { return editRowsFromInvoice(invoice); }); var rows = rowsS[0]; var setRows = rowsS[1];
  var dTypeS = useState("amount"); var dType = dTypeS[0]; var setDType = dTypeS[1];
  var dValS = useState(Number(invoice.discount_amount) > 0 ? String(invoice.discount_amount) : ""); var dVal = dValS[0]; var setDVal = dValS[1];
  var dueS = useState(invoice.due_date || ""); var due = dueS[0]; var setDue = dueS[1];
  var notesS = useState(invoice.notes || ""); var notes = notesS[0]; var setNotes = notesS[1];
  var sdateS = useState(invoice.service_date || ""); var sdate = sdateS[0]; var setSdate = sdateS[1];
  var reasonS = useState(""); var reason = reasonS[0]; var setReason = reasonS[1];
  var pickS = useState(""); var pick = pickS[0]; var setPick = pickS[1];
  var catS = useState({ services: [], items: [], ready: false }); var cat = catS[0]; var setCat = catS[1];
  var histS = useState([]); var history = histS[0]; var setHistory = histS[1];
  var busyS = useState(false); var busy = busyS[0]; var setBusy = busyS[1];
  var errS = useState(""); var err = errS[0]; var setErr = errS[1];
  var alive = useRef(true);

  useEffect(function () {
    alive.current = true;
    Promise.all([
      db("GET", "pet_services", null, "?select=id,name,category,price,active&active=eq.true&order=name.asc&limit=1000"),
      db("GET", "pet_items", null, "?select=id,name,price,quantity_on_hand&kind=eq.retail&active=eq.true&order=name.asc&limit=1000"),
      db("GET", "pet_invoice_edits", null, "?select=id,reason,before_total,after_total,edited_at&invoice_id=eq." + invoice.id + "&order=edited_at.desc&limit=20"),
    ]).then(function (res) {
      if (!alive.current) return;
      setCat({ services: Array.isArray(res[0]) ? res[0] : [], items: Array.isArray(res[1]) ? res[1] : [], ready: true });
      setHistory(Array.isArray(res[2]) ? res[2] : []);
    });
    return function () { alive.current = false; };
  }, [invoice.id]);

  if (!canEditInvoice(invoice)) return null;
  var paid = Number(invoice.amount_paid) || 0;
  var t = editTotals(rows, dType, dVal);
  var msg = validateEdit(invoice, { rows: rows, discountType: dType, discountValue: dVal, serviceDate: sdate, reason: reason });
  // Show problems as they happen, but do not nag about the missing reason before they have started typing it.
  var live = msg && msg.indexOf("Say why") === -1 ? msg : "";

  function setQty(key, v) { setRows(rows.map(function (r) { return r.key === key ? Object.assign({}, r, { quantity: v }) : r; })); }
  function remove(key) { setRows(rows.filter(function (r) { return r.key !== key; })); }
  function addPicked() {
    if (!pick) return;
    var kind = pick.split(":")[0]; var id = pick.slice(kind.length + 1);
    var src = (kind === "item" ? cat.items : cat.services).filter(function (x) { return x.id === id; })[0];
    if (!src) return;
    setRows(rows.concat([{ key: newKey(), line_id: null, item_id: kind === "item" ? id : null, service_id: kind === "service" ? id : null, description: src.name, unit_price: Number(src.price) || 0, quantity: "1" }]));
    setPick("");
  }

  async function save() {
    if (msg) { setErr(msg); return; }
    setBusy(true); setErr("");
    var res = await dbRpcAuth("pet_edit_invoice", {
      p_invoice_id: invoice.id, p_lines: editLinesPayload(rows), p_discount_type: dType, p_discount_value: Number(dVal) || 0,
      p_due_date: due || null, p_notes: notes || null, p_service_date: sdate || null, p_reason: reason.trim(),
    });
    if (!alive.current) return;
    setBusy(false);
    if (res.error) { setErr(invoiceErrorMessage(res.error)); return; }
    onSaved(invoice.id);
  }

  var changed = t.total !== Number(invoice.total);
  var footer = (
    <>
      <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button onClick={save} disabled={busy || !!msg}>{busy ? "Saving…" : "Save correction"}</Button>
    </>
  );

  return (
    <Modal open onClose={busy ? function () {} : onClose} title={"Edit invoice " + invoice.invoice_number} description="Fix a quantity, add a forgotten service, remove a line or change the discount. The invoice keeps its number." footer={footer} width={720}>
      <div style={{ display: "grid", gap: 14 }}>
        <div style={{ border: "1px solid " + BORDER, borderRadius: 12 }}>
          {rows.map(function (r, i) {
            return (
              <div key={r.key} style={{ display: "grid", gridTemplateColumns: "1fr 76px 90px 32px", gap: 8, alignItems: "center", padding: "8px 12px", borderTop: i === 0 ? "none" : "1px solid " + BORDER }}>
                <div style={{ fontSize: 13, color: FOREGROUND }}>
                  {r.description}
                  <div style={{ fontSize: 11, color: MUTED_FG }}>{fmt(r.unit_price)} each{r.line_id ? "" : " · new"}{r.item_id ? " · product" : ""}</div>
                </div>
                <input aria-label={"Quantity of " + r.description} inputMode="numeric" style={inputStyle} value={r.quantity} onChange={function (e) { setQty(r.key, e.target.value); }} />
                <div style={{ textAlign: "right", fontSize: 13 }}>{fmt((Math.floor(Number(r.quantity)) || 0) * r.unit_price)}</div>
                <button type="button" aria-label={"Remove " + r.description} onClick={function () { remove(r.key); }} style={{ border: "none", background: "transparent", color: MUTED_FG, cursor: "pointer", fontSize: 16 }}>✕</button>
              </div>
            );
          })}
          {rows.length === 0 ? <div style={{ padding: 12, fontSize: 13, color: MUTED_FG }}>No lines left. Add one below, or cancel and void the invoice instead.</div> : null}
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
          <div style={{ flex: 1 }}>
            <Field label="Add a service or product" htmlFor="ie-pick">
              <select id="ie-pick" style={inputStyle} value={pick} onChange={function (e) { setPick(e.target.value); }} disabled={!cat.ready}>
                <option value="">{cat.ready ? "Choose…" : "Loading…"}</option>
                {cat.services.length ? <optgroup label="Services">{cat.services.map(function (s) { return <option key={s.id} value={"service:" + s.id}>{s.name} · {fmt(s.price)}</option>; })}</optgroup> : null}
                {cat.items.length ? <optgroup label="Products">{cat.items.map(function (p) { return <option key={p.id} value={"item:" + p.id}>{p.name} · {fmt(p.price)} ({p.quantity_on_hand} in stock)</option>; })}</optgroup> : null}
              </select>
            </Field>
          </div>
          <Button variant="outline" onClick={addPicked} disabled={!pick}>Add</Button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <Field label="Discount (optional)" htmlFor="ie-disc"><input id="ie-disc" inputMode="numeric" style={inputStyle} value={dVal} onChange={function (e) { setDVal(e.target.value); }} /></Field>
          <Field label="Discount type" htmlFor="ie-disc-type">
            <select id="ie-disc-type" style={inputStyle} value={dType} onChange={function (e) { setDType(e.target.value); }}>
              <option value="amount">Amount (KES)</option><option value="percent">Percent</option>
            </select>
          </Field>
          <Field label="Service date" htmlFor="ie-sdate"><input id="ie-sdate" type="date" max={todayKey()} style={inputStyle} value={sdate} onChange={function (e) { setSdate(e.target.value); }} /></Field>
          <Field label="Due date (optional)" htmlFor="ie-due"><input id="ie-due" type="date" style={inputStyle} value={due} onChange={function (e) { setDue(e.target.value); }} /></Field>
        </div>
        <Field label="Note on the invoice (optional)" htmlFor="ie-notes"><textarea id="ie-notes" rows={2} style={inputStyle} value={notes} onChange={function (e) { setNotes(e.target.value); }} /></Field>

        <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 4, fontSize: 14 }}>
          <span>Subtotal</span><span>{fmt(t.subtotal)}</span>
          {t.discount > 0 ? <><span>Discount</span><span>- {fmt(t.discount)}</span></> : null}
          <strong>New total</strong><strong>{fmt(t.total)}</strong>
          {changed ? <><span style={{ color: MUTED_FG, fontSize: 12 }}>It was</span><span style={{ color: MUTED_FG, fontSize: 12 }}>{fmt(invoice.total)}</span></> : null}
          {paid > 0 ? <><span style={{ color: MUTED_FG, fontSize: 12 }}>Already paid</span><span style={{ color: MUTED_FG, fontSize: 12 }}>{fmt(paid)}</span></> : null}
        </div>
        {paid > 0 ? <Badge tone="info">Part-paid: the total can't go below what was paid</Badge> : null}

        <Field label="Why are you correcting it? (kept on record)" htmlFor="ie-reason">
          <input id="ie-reason" maxLength={200} style={inputStyle} placeholder="e.g. Forgot the nail clipping" value={reason} onChange={function (e) { setReason(e.target.value); }} />
        </Field>
        <ErrorLine>{err || live}</ErrorLine>

        {history.length ? (
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: MUTED_FG, marginBottom: 4 }}>Earlier corrections</div>
            {history.map(function (h) {
              return <div key={h.id} style={{ fontSize: 12, color: MUTED_FG, padding: "2px 0" }}>{new Date(h.edited_at).toLocaleDateString()} · {fmt(h.before_total)} → {fmt(h.after_total)} · {h.reason}</div>;
            })}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
