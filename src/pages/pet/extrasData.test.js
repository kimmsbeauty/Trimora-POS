import { EXTRA_CATEGORIES, extraServices, extraState, extraInvoiceNumber, canRemoveExtra, unbilledExtras, extrasTotal, validateExtra, extraErrorMessage, billableExtras, lineTotal } from "./extrasData";

var X = function (status, extra) { return Object.assign({ id: "x" + status, description: "Nail clipping", quantity: 2, unit_price: 300, pet_invoice_lines: status ? { id: "l", pet_invoices: { invoice_number: "INV-0009", status: status } } : null }, extra || {}); };

describe("extra services data", function () {
  it("only Grooming and Add-on services are offered (boarding and daycare rates are the stay itself)", function () {
    expect(EXTRA_CATEGORIES).toEqual(["Grooming", "Add-on"]);
    var list = extraServices([
      { id: "1", name: "Nail clipping", category: "Add-on", active: true },
      { id: "2", name: "Full Board", category: "Boarding", active: true },
      { id: "3", name: "Daycare day", category: "Daycare", active: true },
      { id: "4", name: "Bath", category: "Grooming", active: true },
      { id: "5", name: "Old", category: "Add-on", active: false },
    ]);
    expect(list.map(function (s) { return s.name; })).toEqual(["Bath", "Nail clipping"]);
  });
  it("respects the species a service is offered for (empty = all)", function () {
    var all = [{ id: "1", name: "Dog spa", category: "Grooming", species: ["Dog"] }, { id: "2", name: "Nails", category: "Add-on", species: [] }];
    expect(extraServices(all, "Cat").map(function (s) { return s.name; })).toEqual(["Nails"]);
    expect(extraServices(all, "Dog").length).toBe(2);
    expect(extraServices(all).length).toBe(2);
  });
  it("tells where each extra is billed", function () {
    expect(extraState(X(null))).toBe("unbilled");
    expect(extraState(X("issued"))).toBe("open");
    expect(extraState(X("partial"))).toBe("open");
    expect(extraState(X("paid"))).toBe("paid");
    expect(extraState(X("void"))).toBe("unbilled");       // a voided invoice frees its extras
    expect(extraState(X("refunded"))).toBe("unbilled");
    expect(extraState({ pet_invoice_lines: [{ pet_invoices: [{ status: "paid" }] }] })).toBe("paid");   // embedded as arrays too
    expect(extraInvoiceNumber(X("issued"))).toBe("INV-0009");
    expect(extraInvoiceNumber(X(null))).toBe("");
  });
  it("only an extra on a fully paid invoice cannot be removed", function () {
    expect(canRemoveExtra(X(null))).toBe(true);
    expect(canRemoveExtra(X("issued"))).toBe(true);
    expect(canRemoveExtra(X("paid"))).toBe(false);
  });
  it("adds up quantity times the price it had when added", function () {
    expect(lineTotal(X(null))).toBe(600);
    expect(extrasTotal([X(null), X("issued", { id: "b", quantity: 1, unit_price: 1500 })])).toBe(2100);
    expect(extrasTotal([])).toBe(0);
    expect(unbilledExtras([X(null), X("issued"), X("void", { id: "v" })]).map(function (x) { return x.id; })).toEqual(["xnull", "v"].map(function (s) { return s === "xnull" ? "xnull" : s; }));
    expect(billableExtras([X(null)])).toEqual([{ id: "xnull", description: "Nail clipping", quantity: 2, unit_price: 300, total: 600 }]);
  });
  it("validates the add form", function () {
    var now = new Date("2026-12-19T09:00:00Z");
    expect(validateExtra({ service_id: "", quantity: 1 }, now)).toMatch(/Choose a service/);
    expect(validateExtra({ service_id: "s", quantity: 0 }, now)).toMatch(/1 to 100/);
    expect(validateExtra({ service_id: "s", quantity: 101 }, now)).toMatch(/1 to 100/);
    expect(validateExtra({ service_id: "s", quantity: 1.5 }, now)).toMatch(/whole number/);
    expect(validateExtra({ service_id: "s", quantity: 1, performed_on: "2026-12-25" }, now)).toMatch(/future/);
    expect(validateExtra({ service_id: "s", quantity: 1, note: "x".repeat(201) }, now)).toMatch(/too long/);
    expect(validateExtra({ service_id: "s", quantity: 2, performed_on: "2026-12-18", note: "Done at the desk" }, now)).toBe("");
  });
  it("explains the database codes in plain words", function () {
    expect(extraErrorMessage("EXTRA_BILLED_PAID")).toMatch(/fully paid/);
    expect(extraErrorMessage("SERVICE_SPECIES_MISMATCH")).toMatch(/kind of pet/);
    expect(extraErrorMessage("EDIT_BELOW_PAID")).toMatch(/already been paid/);
    expect(extraErrorMessage("Network error")).toMatch(/Couldn't reach/);
    expect(extraErrorMessage("boom")).toMatch(/Something went wrong/);
  });
});
