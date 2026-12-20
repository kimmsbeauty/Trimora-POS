import React from "react";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

var mockRpc = vi.fn(); var mockDb = vi.fn(function () { return Promise.resolve([]); });
vi.mock("../../lib/db", function () { return { db: function () { return mockDb.apply(null, arguments); }, dbRpcAuth: function () { return mockRpc.apply(null, arguments); } }; });
import DaycareCheckoutModal from "./DaycareCheckoutModal";

function iso(offsetMin) { return new Date(Date.now() + offsetMin * 60000).toISOString(); }
function visit(status, extra) {
  return Object.assign({ id: "v1", status: status, plan: "full_day", scheduled_start: iso(-60 * 30), scheduled_end: iso(-60 * 21), checked_in_at: null, collected_at: null }, extra || {});
}
function billing(extra) {
  return Object.assign({ status: "booked", plan: "full_day", service_name: "Full day", unit_price: 2000, units: 1, late_fee_enabled: false, late_hours: 0, late_unit_price: 0,
    late_total: 0, total: 2000, scheduled_end: iso(-60 * 21), collected_at: null, grace_minutes: 0, minutes_overdue: 0, invoice_id: null, invoice_number: null }, extra || {});
}
function setup(v, bill) {
  mockRpc.mockReset();
  mockRpc.mockImplementation(function (name) {
    if (name === "pet_daycare_billing") return Promise.resolve({ data: [bill || billing()] });
    return Promise.resolve({ data: "inv-1" });
  });
  var onDone = vi.fn();
  render(<DaycareCheckoutModal visit={v} petName="Biscuit" ownerName="Amina" onClose={function () {}} onDone={onDone} onOpenInvoice={function () {}} />);
  return onDone;
}
function checkoutCall() { return mockRpc.mock.calls.filter(function (c) { return c[0] === "pet_daycare_checkout"; })[0]; }

describe("DaycareCheckoutModal: extra services (migration 122)", function () {
  it("includes unbilled extra services in the total and lists them, and ignores ones already on an invoice", async function () {
    mockDb.mockImplementation(function (m, table) {
      if (table === "pet_visit_extras") return Promise.resolve([
        { id: "x1", description: "Nail clipping", quantity: 2, unit_price: 300, pet_invoice_lines: null },
        { id: "x2", description: "Full groom", quantity: 1, unit_price: 1500, pet_invoice_lines: { id: "l", pet_invoices: { invoice_number: "INV-0003", status: "issued" } } },
      ]);
      return Promise.resolve([]);
    });
    setup(visit("booked"));
    await screen.findByRole("button", { name: "Check out & invoice" });
    expect(await screen.findByText("Nail clipping × 2")).toBeInTheDocument();
    expect(screen.queryByText("Full groom × 1")).toBeNull();
    expect(screen.getAllByText(/2,600|2600/).length).toBeGreaterThan(0);          // 2000 booked + 600 nails
    mockDb.mockImplementation(function () { return Promise.resolve([]); });
  });
});

describe("DaycareCheckoutModal: billing at any stage with real times", function () {
  it("bills a past visit that was never checked in, sending the real drop-off and pick-up", async function () {
    var done = setup(visit("booked"));
    var btn = await screen.findByRole("button", { name: "Check out & invoice" });
    fireEvent.change(screen.getByLabelText("Drop-off (arrived)"), { target: { value: "2026-12-17T08:05" } });
    fireEvent.change(screen.getByLabelText("Pick-up (left)"), { target: { value: "2026-12-17T17:20" } });
    fireEvent.click(btn);
    await waitFor(function () { expect(checkoutCall()).toBeTruthy(); });
    var a = checkoutCall()[1];
    expect(a.p_dropoff_at).toBe("2026-12-17T05:05:00.000Z");
    expect(a.p_pickup_at).toBe("2026-12-17T14:20:00.000Z");
    expect(a.p_complete).toBe(true);
    await waitFor(function () { expect(done).toHaveBeenCalled(); });
  });

  it("morning drop-off and evening pick-up on the same day is accepted; pick-up before drop-off is refused with a plain message and nothing is sent", async function () {
    setup(visit("booked"));
    await screen.findByRole("button", { name: "Check out & invoice" });
    fireEvent.change(screen.getByLabelText("Drop-off (arrived)"), { target: { value: "2026-12-17T07:30" } });
    fireEvent.change(screen.getByLabelText("Pick-up (left)"), { target: { value: "2026-12-17T18:00" } });
    expect(screen.queryByText(/later than drop-off/)).toBeNull();
    expect(screen.getByRole("button", { name: "Check out & invoice" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Pick-up (left)"), { target: { value: "2026-12-17T07:00" } });
    expect((await screen.findAllByText(/Pick-up must be later than drop-off/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Check out & invoice" })).toBeDisabled();
    expect(checkoutCall()).toBeUndefined();
  });

  it("lets staff invoice before the pet has left: no times sent, the visit is not completed", async function () {
    var onSite = visit("in-daycare", { scheduled_start: iso(-120), scheduled_end: iso(240), checked_in_at: iso(-110) });
    setup(onSite, billing({ status: "in-daycare", scheduled_end: onSite.scheduled_end }));
    expect(await screen.findByRole("button", { name: "Create invoice" })).toBeEnabled();
    expect(screen.queryByLabelText("Pick-up (left)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    await waitFor(function () { expect(checkoutCall()).toBeTruthy(); });
    var a = checkoutCall()[1];
    expect(a.p_complete).toBe(false);
    expect(a.p_pickup_at).toBeNull();
    expect(a.p_late_hours).toBe(0);
    expect(await screen.findByText(/stays on the board/)).toBeInTheDocument();
  });

  it("after an early invoice, collecting the pet only records the pick-up and never bills again", async function () {
    var onSite = visit("in-daycare", { scheduled_start: iso(-120), scheduled_end: iso(240), checked_in_at: iso(-110) });
    setup(onSite, billing({ status: "in-daycare", invoice_id: "inv-9", invoice_number: "INV-0009" }));
    expect(await screen.findByText(/already billed on invoice/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Discount (optional)")).toBeNull();
    fireEvent.click(screen.getByLabelText(/Pet has left/));
    var btn = await screen.findByRole("button", { name: "Record pick-up" });
    expect(btn).toBeEnabled();
  });

  it("a completed, already-billed visit cannot be billed again", async function () {
    setup(visit("completed", { checked_in_at: iso(-600), collected_at: iso(-500) }), billing({ status: "completed", invoice_id: "inv-3", invoice_number: "INV-0003" }));
    expect(await screen.findByText(/already billed on invoice/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Check out|Create invoice|Record pick-up/ })).toBeDisabled();
  });
});
