import {
  computeTotals, validateCheckout, paymentsSum, paymentRows, outstanding, isOverdue, displayStatus, filterInvoices, summarize,
  invoiceErrorMessage, newIdempotencyKey, refundable, netPaid, hasProductLines, validateRefund, STATUS_LABELS, REFUND_PIN_REFUSED, todayKey, bookingServiceDay,
  canEditInvoice, editRowsFromInvoice, editTotals, validateEdit, editLinesPayload,
} from "./invoiceData";

describe("computeTotals", function () {
  var lines = [{ unit_price: 1500, quantity: 1 }, { unit_price: 2000, quantity: 3 }];
  it("totals lines with quantities", function () {
    expect(computeTotals({ lines: lines, discountType: "amount", discountValue: 0 }).total).toBe(7500);
  });
  it("applies an amount or percent discount", function () {
    expect(computeTotals({ lines: lines, discountType: "amount", discountValue: 500 }).total).toBe(7000);
    var p = computeTotals({ lines: lines, discountType: "percent", discountValue: 10 });
    expect(p.discount).toBe(750); expect(p.total).toBe(6750);
  });
  it("rejects a discount above the subtotal or a percent above 100", function () {
    expect(computeTotals({ lines: lines, discountType: "amount", discountValue: 9000 }).discountValid).toBe(false);
    expect(computeTotals({ lines: lines, discountType: "percent", discountValue: 150 }).discountValid).toBe(false);
    expect(computeTotals({ lines: lines, discountType: "amount", discountValue: -1 }).discountValid).toBe(false);
  });
  it("treats prices as VAT inclusive", function () {
    var t = computeTotals({ lines: [{ unit_price: 1160, quantity: 1 }], discountType: "amount", discountValue: 0, taxEnabled: true, taxRate: 16 });
    expect(t.total).toBe(1160); expect(t.taxAmount).toBe(160);
    expect(computeTotals({ lines: [{ unit_price: 1160, quantity: 1 }], discountType: "amount", discountValue: 0, taxEnabled: false, taxRate: 16 }).taxAmount).toBe(0);
  });
});

describe("validateCheckout", function () {
  var ok = { customer_id: "c", lines: [{ service_id: "s", quantity: "2" }], discountType: "amount", discountValue: 0, payments: [] };
  var totals = { total: 3000, discountValid: true };
  it("accepts a valid sale, with or without payment", function () {
    expect(validateCheckout(ok, totals)).toBe("");
    expect(validateCheckout(Object.assign({}, ok, { payments: [{ method: "cash", amount: "3000" }] }), totals)).toBe("");
  });
  it("needs a customer and at least one item", function () {
    expect(validateCheckout(Object.assign({}, ok, { customer_id: "" }), totals)).toMatch(/customer/);
    expect(validateCheckout(Object.assign({}, ok, { lines: [] }), totals)).toMatch(/at least one/);
  });
  it("rejects bad quantities", function () {
    expect(validateCheckout(Object.assign({}, ok, { lines: [{ service_id: "s", quantity: "0" }] }), totals)).toMatch(/Quantities/);
    expect(validateCheckout(Object.assign({}, ok, { lines: [{ service_id: "s", quantity: "1.5" }] }), totals)).toMatch(/Quantities/);
  });
  it("rejects bad or excessive payments", function () {
    expect(validateCheckout(Object.assign({}, ok, { payments: [{ method: "cash", amount: "-5" }] }), totals)).toMatch(/positive/);
    expect(validateCheckout(Object.assign({}, ok, { payments: [{ method: "bitcoin", amount: "10" }] }), totals)).toMatch(/method/);
    expect(validateCheckout(Object.assign({}, ok, { payments: [{ method: "cash", amount: "2000" }, { method: "mpesa", amount: "1500" }] }), totals)).toMatch(/more than the total/);
  });
  it("rejects an invalid discount", function () {
    expect(validateCheckout(ok, { total: 0, discountValid: false })).toMatch(/discount/);
  });
});

describe("payments", function () {
  it("sums only valid whole amounts", function () { expect(paymentsSum([{ amount: "1000" }, { amount: "x" }, { amount: 500 }])).toBe(1500); });
  it("cleans rows for the database", function () {
    expect(paymentRows([{ method: "mpesa", amount: "1500", reference: " QWE123 " }, { method: "cash", amount: 200, reference: "  " }]))
      .toEqual([{ method: "mpesa", amount: 1500, reference: "QWE123" }, { method: "cash", amount: 200, reference: null }]);
  });
});

describe("outstanding and overdue", function () {
  var now = new Date(2026, 9, 24, 12, 0);
  it("outstanding is total minus paid, zero for void", function () {
    expect(outstanding({ status: "partial", total: 3000, amount_paid: 1000 })).toBe(2000);
    expect(outstanding({ status: "void", total: 3000, amount_paid: 0 })).toBe(0);
  });
  it("is overdue only when unpaid or part-paid and past due", function () {
    expect(isOverdue({ status: "issued", due_date: "2026-10-23" }, now)).toBe(true);
    expect(isOverdue({ status: "partial", due_date: "2026-10-01" }, now)).toBe(true);
    expect(isOverdue({ status: "issued", due_date: "2026-10-24" }, now)).toBe(false);
    expect(isOverdue({ status: "paid", due_date: "2026-01-01" }, now)).toBe(false);
    expect(isOverdue({ status: "void", due_date: "2026-01-01" }, now)).toBe(false);
    expect(isOverdue({ status: "issued", due_date: null }, now)).toBe(false);
    expect(displayStatus({ status: "issued", due_date: "2026-10-01" }, now)).toBe("overdue");
  });
  it("summarizes what is owed", function () {
    var list = [
      { status: "issued", total: 1000, amount_paid: 0, due_date: "2026-10-01" },
      { status: "partial", total: 3000, amount_paid: 1000, due_date: "2026-12-01" },
      { status: "paid", total: 500, amount_paid: 500 },
      { status: "void", total: 900, amount_paid: 0 },
    ];
    expect(summarize(list, now)).toEqual({ outstanding: 3000, overdue: 1000, overdueCount: 1 });
  });
});

describe("filterInvoices", function () {
  var now = new Date(2026, 9, 24);
  var list = [
    { id: "1", invoice_number: "INV-0001", status: "issued", due_date: "2026-10-01" },
    { id: "2", invoice_number: "INV-0002", status: "paid" },
  ];
  var names = function (i) { return i.id === "1" ? { customer: "Wanjiru", pet: "Simba" } : { customer: "James", pet: "Rex" }; };
  it("filters by derived status and text", function () {
    expect(filterInvoices(list, { status: "overdue" }, names, now).map(function (i) { return i.id; })).toEqual(["1"]);
    expect(filterInvoices(list, { status: "paid" }, names, now).map(function (i) { return i.id; })).toEqual(["2"]);
    expect(filterInvoices(list, { q: "inv-0002" }, names, now).length).toBe(1);
    expect(filterInvoices(list, { q: "simba" }, names, now).length).toBe(1);
  });

  it("'outstanding' keeps every invoice that still owes money (unpaid, part paid, overdue) and drops paid and void", function () {
    var all = [
      { id: "a", invoice_number: "INV-1", status: "issued", total: 1000, amount_paid: 0, due_date: "2026-12-01" },
      { id: "b", invoice_number: "INV-2", status: "partial", total: 1000, amount_paid: 400, due_date: "2026-12-01" },
      { id: "c", invoice_number: "INV-3", status: "issued", total: 1000, amount_paid: 0, due_date: "2026-10-01" },
      { id: "d", invoice_number: "INV-4", status: "paid", total: 1000, amount_paid: 1000 },
      { id: "e", invoice_number: "INV-5", status: "void", total: 1000, amount_paid: 0 },
    ];
    expect(filterInvoices(all, { status: "outstanding" }, names, now).map(function (i) { return i.id; })).toEqual(["a", "b", "c"]);
  });
});

describe("messages and keys", function () {
  it("maps database codes and never leaks raw text", function () {
    expect(invoiceErrorMessage("OVERPAYMENT")).toMatch(/more than the amount/);
    expect(invoiceErrorMessage("INVOICE_HAS_PAYMENTS")).toMatch(/Refund it instead/);
    expect(invoiceErrorMessage("INSUFFICIENT_STOCK")).toMatch(/enough stock/);
    expect(invoiceErrorMessage("ITEM_NOT_FOUND")).toMatch(/product/);
    expect(invoiceErrorMessage("duplicate key value violates unique constraint")).toMatch(/Something went wrong/);
    expect(invoiceErrorMessage("Network error")).toMatch(/Couldn't reach/);
  });
  it("creates distinct uuid-shaped keys", function () {
    var a = newIdempotencyKey(); var b = newIdempotencyKey();
    expect(a).toMatch(/^[0-9a-f-]{36}$/); expect(a).not.toBe(b);
  });
});

describe("refunds (migration 105)", function () {
  var paid = { status: "paid", total: 2000, amount_paid: 2000, amount_refunded: 0 };
  var part = { status: "partial", total: 2000, amount_paid: 800, amount_refunded: 0 };

  it("labels the refunded status and owes nothing on it, even when it was only part paid", function () {
    expect(STATUS_LABELS.refunded).toBe("Refunded");
    expect(outstanding({ status: "refunded", total: 2000, amount_paid: 800, amount_refunded: 800 })).toBe(0);
    expect(outstanding({ status: "refunded", total: 2000, amount_paid: 2000, amount_refunded: 2000 })).toBe(0);
  });

  it("refundable is what was paid minus what was paid back, only for paid or part-paid invoices", function () {
    expect(refundable(paid)).toBe(2000);
    expect(refundable(Object.assign({}, paid, { amount_refunded: 500 }))).toBe(1500);
    expect(refundable(part)).toBe(800);
    ["issued", "void", "refunded"].forEach(function (st) { expect(refundable({ status: st, amount_paid: 800, amount_refunded: 0 })).toBe(0); });
    expect(refundable(null)).toBe(0);
  });

  it("netPaid is the money kept", function () {
    expect(netPaid({ amount_paid: 2000, amount_refunded: 500 })).toBe(1500);
    expect(netPaid({ amount_paid: 2000 })).toBe(2000);
  });

  it("detects product lines", function () {
    expect(hasProductLines({ pet_invoice_lines: [{ service_id: "a" }] })).toBe(false);
    expect(hasProductLines({ pet_invoice_lines: [{ service_id: "a" }, { item_id: "x" }] })).toBe(true);
    expect(hasProductLines({})).toBe(false);
  });

  it("validates a refund the way the database will", function () {
    var ok = { amount: "500", method: "cash", reason: "Returned" };
    expect(validateRefund(paid, ok)).toBe("");
    expect(validateRefund(paid, Object.assign({}, ok, { amount: "2000" }))).toBe("");
    expect(validateRefund(paid, Object.assign({}, ok, { amount: "" }))).toMatch(/positive whole/);
    expect(validateRefund(paid, Object.assign({}, ok, { amount: "0" }))).toMatch(/positive whole/);
    expect(validateRefund(paid, Object.assign({}, ok, { amount: "12.5" }))).toMatch(/positive whole/);
    expect(validateRefund(paid, Object.assign({}, ok, { amount: "2001" }))).toMatch(/more than can still be refunded/);
    expect(validateRefund(paid, Object.assign({}, ok, { method: "bitcoin" }))).toMatch(/how the money/);
    expect(validateRefund(paid, Object.assign({}, ok, { reason: "   " }))).toMatch(/reason/);
    expect(validateRefund(Object.assign({}, paid, { amount_refunded: 2000, status: "refunded" }), ok)).toMatch(/nothing left/);
  });

  it("a part-paid invoice can only be refunded in full", function () {
    expect(validateRefund(part, { amount: "300", method: "cash", reason: "x" })).toMatch(/only be refunded in full/);
    expect(validateRefund(part, { amount: "800", method: "cash", reason: "x" })).toBe("");
  });

  it("explains each refund error in plain words and replaces the old 'refunds are not available' text", function () {
    ["INVALID_REFUND", "INVOICE_NOT_REFUNDABLE", "REFUND_EXCEEDS_PAID", "PARTIAL_INVOICE_FULL_REFUND_ONLY", "RETURN_STOCK_NEEDS_FULL_REFUND", "DUPLICATE_REFUND_REFERENCE", "IDEMPOTENCY_CONFLICT"].forEach(function (c) {
      var m = invoiceErrorMessage("Error: " + c);
      expect(m).not.toMatch(/Something went wrong/);
      expect(m.length).toBeGreaterThan(20);
    });
    expect(invoiceErrorMessage("INVOICE_HAS_PAYMENTS")).toMatch(/Refund it instead/);
    expect(invoiceErrorMessage("INVOICE_HAS_PAYMENTS")).not.toMatch(/not available/);
    expect(REFUND_PIN_REFUSED).toMatch(/admin PIN/);
  });
});

describe("service date (migration 120)", function () {
  var base = { customer_id: "c", lines: [{ quantity: "1" }], discountType: "amount", discountValue: "", payments: [] };
  var totals = { discountValid: true, total: 100 };
  it("accepts today and earlier days, refuses a future day", function () {
    expect(validateCheckout(Object.assign({}, base, { service_date: todayKey() }), totals)).toBe("");
    expect(validateCheckout(Object.assign({}, base, { service_date: todayKey(new Date(Date.now() - 2 * 86400000)) }), totals)).toBe("");
    expect(validateCheckout(Object.assign({}, base, { service_date: todayKey(new Date(Date.now() + 2 * 86400000)) }), totals)).toMatch(/future/);
    expect(validateCheckout(base, totals)).toBe("");
  });
  it("a booking's service day is its own day in East Africa Time, never after today", function () {
    var now = new Date("2026-12-18T10:00:00Z");
    expect(bookingServiceDay("2026-12-16T22:30:00Z", now)).toBe("2026-12-17"); // 01:30 on the 17th in Nairobi
    expect(bookingServiceDay("2026-12-30T09:00:00Z", now)).toBe("2026-12-18"); // future booking: capped at today
  });
  it("explains the new database codes", function () {
    expect(invoiceErrorMessage("INVALID_SERVICE_DATE")).toMatch(/service date/i);
    expect(invoiceErrorMessage("BOOKING_NOT_READY")).toMatch(/cancelled or no-show/);
  });
});

describe("correcting an invoice (migration 122)", function () {
  var inv = { id: "i1", status: "issued", amount_paid: 0, pet_invoice_lines: [
    { id: "b", item_id: null, description: "Nail clipping", quantity: 1, unit_price: 300, created_at: "2026-12-18T10:00:01Z" },
    { id: "a", item_id: "it1", description: "Shampoo", quantity: 2, unit_price: 500, created_at: "2026-12-18T10:00:00Z" },
  ] };
  var ok = function (o) { return Object.assign({ rows: editRowsFromInvoice(inv), discountType: "amount", discountValue: "", serviceDate: "", reason: "Wrong quantity" }, o || {}); };

  it("only unpaid and part-paid invoices can be edited", function () {
    expect(canEditInvoice({ status: "issued" })).toBe(true);
    expect(canEditInvoice({ status: "partial" })).toBe(true);
    ["paid", "void", "refunded"].forEach(function (s) { expect(canEditInvoice({ status: s })).toBe(false); });
    expect(canEditInvoice(null)).toBe(false);
  });
  it("starts from the invoice's own lines, in order, keeping their price and ids", function () {
    var rows = editRowsFromInvoice(inv);
    expect(rows.map(function (r) { return r.description + ":" + r.quantity + "@" + r.unit_price; })).toEqual(["Shampoo:2@500", "Nail clipping:1@300"]);
    expect(rows[0]).toMatchObject({ line_id: "a", item_id: "it1" });
  });
  it("totals the way the database does", function () {
    expect(editTotals(editRowsFromInvoice(inv), "amount", "")).toEqual({ subtotal: 1300, discount: 0, total: 1300 });
    expect(editTotals(editRowsFromInvoice(inv), "percent", 10)).toEqual({ subtotal: 1300, discount: 130, total: 1170 });
    expect(editTotals(editRowsFromInvoice(inv), "amount", 99999)).toEqual({ subtotal: 1300, discount: 1300, total: 0 });
    expect(editTotals([{ quantity: "x", unit_price: 5 }], "amount", 0).subtotal).toBe(0);
  });
  it("accepts a sensible edit and refuses the obvious mistakes, in plain words", function () {
    expect(validateEdit(inv, ok())).toBe("");
    expect(validateEdit(inv, ok({ rows: [] }))).toMatch(/at least one line/);
    var rows = editRowsFromInvoice(inv); rows[0].quantity = "0";
    expect(validateEdit(inv, ok({ rows: rows }))).toMatch(/quantities/);
    rows[0].quantity = "1.5"; expect(validateEdit(inv, ok({ rows: rows }))).toMatch(/quantities/);
    expect(validateEdit(inv, ok({ discountType: "percent", discountValue: "120" }))).toMatch(/more than 100/);
    expect(validateEdit(inv, ok({ discountValue: "-5" }))).toMatch(/negative/);
    expect(validateEdit(inv, ok({ discountValue: "5000" }))).toMatch(/more than the subtotal/);
    expect(validateEdit(inv, ok({ serviceDate: todayKey(new Date(Date.now() + 5 * 86400000)) }))).toMatch(/future/);
    expect(validateEdit(inv, ok({ reason: "  " }))).toMatch(/Say why/);
    expect(validateEdit(inv, ok({ reason: "x".repeat(201) }))).toMatch(/too long/);
  });
  it("will not let a part-paid invoice drop below what was already paid", function () {
    var part = Object.assign({}, inv, { status: "partial", amount_paid: 1000 });
    var rows = editRowsFromInvoice(part); rows[0].quantity = "1";                       // 500 + 300 = 800 < 1000
    expect(validateEdit(part, ok({ rows: rows }))).toMatch(/already been paid/);
    rows[0].quantity = "2";
    expect(validateEdit(part, ok({ rows: rows }))).toBe("");
  });
  it("sends kept lines by id and new lines by catalogue id", function () {
    var rows = editRowsFromInvoice(inv).concat([{ key: "n1", line_id: null, item_id: null, service_id: "svc", quantity: "2", unit_price: 800 }, { key: "n2", line_id: null, item_id: "it2", service_id: null, quantity: "1", unit_price: 400 }]);
    expect(editLinesPayload(rows)).toEqual([{ line_id: "a", quantity: 2 }, { line_id: "b", quantity: 1 }, { service_id: "svc", quantity: 2 }, { item_id: "it2", quantity: 1 }]);
  });
  it("explains the new database codes", function () {
    expect(invoiceErrorMessage("INVOICE_PAID_NOT_EDITABLE")).toMatch(/fully paid/);
    expect(invoiceErrorMessage("INVOICE_NOT_EDITABLE")).toMatch(/void or refunded/);
    expect(invoiceErrorMessage("EDIT_BELOW_PAID")).toMatch(/already been paid/);
    expect(invoiceErrorMessage("REASON_REQUIRED")).toBe("Enter a reason.");
  });
});
