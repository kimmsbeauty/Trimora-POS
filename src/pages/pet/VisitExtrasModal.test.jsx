import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

var mockDb = vi.fn(); var mockRpc = vi.fn();
vi.mock("../../lib/db", function () { return { db: function () { return mockDb.apply(null, arguments); }, dbRpcAuth: function () { return mockRpc.apply(null, arguments); } }; });
import VisitExtrasModal from "./VisitExtrasModal";

var SERVICES = [
  { id: "s1", name: "Nail clipping", category: "Add-on", price: 300, active: true, species: [] },
  { id: "s2", name: "Full groom", category: "Grooming", price: 1500, active: true, species: [] },
  { id: "s3", name: "Full Board", category: "Boarding", price: 1500, active: true, species: [] },
  { id: "s4", name: "Dog spa", category: "Grooming", price: 800, active: true, species: ["Dog"] },
];
var state;
function setup(opts) {
  opts = opts || {};
  state = { extras: opts.extras || [], invoice: opts.invoice || null, services: SERVICES.slice() };
  mockDb.mockReset(); mockRpc.mockReset();
  mockDb.mockImplementation(function (method, table, body) {
    if (method === "POST" && table === "pet_services") return Promise.resolve([Object.assign({ id: "new1" }, body)]);
    if (table === "pet_visit_extras") return Promise.resolve(state.extras);
    if (table === "pet_invoices") return Promise.resolve(state.invoice ? [state.invoice] : []);
    if (table === "pet_services") return Promise.resolve(state.services);
    return Promise.resolve([]);
  });
  mockRpc.mockResolvedValue({ data: "x1" });
  var onChanged = vi.fn(); var onClose = vi.fn();
  render(<VisitExtrasModal kind={opts.kind || "stay"} source={opts.source || { id: "st1", status: "occupied" }} pet={{ id: "p1", species: opts.species || "Cat" }} petName="Oreo" ownerName="Wanjiru" onClose={onClose} onChanged={onChanged} />);
  return { onChanged: onChanged, onClose: onClose };
}
function extra(over) { return Object.assign({ id: "x1", description: "Nail clipping", quantity: 1, unit_price: 300, performed_on: "2026-12-18", note: null, pet_invoice_lines: null }, over || {}); }
function onInvoice(status) { return { id: "l", pet_invoices: { invoice_number: "INV-0012", status: status } }; }
function rpcCall(name) { return mockRpc.mock.calls.filter(function (c) { return c[0] === name; })[0]; }

describe("VisitExtrasModal", function () {
  it("offers only Grooming and Add-on services that suit the pet (never the boarding rate itself)", async function () {
    setup({ species: "Cat" });
    var select = await screen.findByLabelText("Service");
    var names = Array.prototype.map.call(select.querySelectorAll("option"), function (o) { return o.textContent; });
    expect(names.join("|")).toMatch(/Nail clipping/);
    expect(names.join("|")).toMatch(/Full groom/);
    expect(names.join("|")).not.toMatch(/Full Board/);
    expect(names.join("|")).not.toMatch(/Dog spa/);
  });

  it("adds a service to a stay: sends the stay, service, quantity, date and note", async function () {
    var h = setup();
    fireEvent.change(await screen.findByLabelText("Service"), { target: { value: "s2" } });
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "Matted coat" } });
    fireEvent.click(screen.getByRole("button", { name: "Add service" }));
    await waitFor(function () { expect(rpcCall("pet_add_visit_extra")).toBeTruthy(); });
    expect(rpcCall("pet_add_visit_extra")[1]).toMatchObject({ p_source_type: "stay", p_source_id: "st1", p_service_id: "s2", p_quantity: 2, p_note: "Matted coat" });
    await waitFor(function () { expect(h.onChanged).toHaveBeenCalled(); });
    expect(await screen.findByRole("status")).toHaveTextContent(/on the bill when you invoice this stay/);
  });

  it("uses 'daycare' for a visit", async function () {
    setup({ kind: "daycare", source: { id: "v1", status: "checked-in" } });
    fireEvent.change(await screen.findByLabelText("Service"), { target: { value: "s1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add service" }));
    await waitFor(function () { expect(rpcCall("pet_add_visit_extra")).toBeTruthy(); });
    expect(rpcCall("pet_add_visit_extra")[1]).toMatchObject({ p_source_type: "daycare", p_source_id: "v1" });
  });

  it("says where a new service goes when the stay is already invoiced: straight onto that invoice", async function () {
    setup({ invoice: { id: "i1", invoice_number: "INV-0012", status: "issued" } });
    expect(await screen.findByText(/put straight onto invoice INV-0012/)).toBeInTheDocument();
  });

  it("shows each service with where it is billed, and lets staff remove it unless its invoice is fully paid", async function () {
    var h = setup({ extras: [extra({ id: "a" }), extra({ id: "b", description: "Full groom", unit_price: 1500, pet_invoice_lines: onInvoice("issued") }), extra({ id: "c", description: "Bath", pet_invoice_lines: onInvoice("paid") })] });
    expect(await screen.findByText("Not billed yet")).toBeInTheDocument();
    expect(screen.getByText("On the invoice")).toBeInTheDocument();
    expect(screen.getByText("Paid")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove Nail clipping" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove Full groom" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Bath" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove Full groom" }));
    await waitFor(function () { expect(rpcCall("pet_remove_visit_extra")).toBeTruthy(); });
    expect(rpcCall("pet_remove_visit_extra")[1]).toEqual({ p_extra_id: "b" });
    await waitFor(function () { expect(h.onChanged).toHaveBeenCalled(); });
  });

  it("when the main invoice is fully paid, unbilled services can be billed on a new invoice (once per click key)", async function () {
    setup({ invoice: { id: "i1", invoice_number: "INV-0012", status: "paid" }, extras: [extra({ id: "a", unit_price: 300, quantity: 2 })] });
    var btn = await screen.findByRole("button", { name: /Bill .*600.* on a new invoice/ });
    fireEvent.click(btn);
    await waitFor(function () { expect(rpcCall("pet_invoice_unbilled_extras")).toBeTruthy(); });
    expect(rpcCall("pet_invoice_unbilled_extras")[1]).toMatchObject({ p_source_type: "stay", p_source_id: "st1", p_discount_value: 0 });
    expect(rpcCall("pet_invoice_unbilled_extras")[1].p_idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("creates a new service option on the spot and selects it", async function () {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "+ New service option" }));
    fireEvent.change(screen.getByLabelText("New service name"), { target: { value: "Teeth brushing" } });
    fireEvent.change(screen.getByLabelText("Price (KES)"), { target: { value: "250" } });
    fireEvent.click(screen.getByRole("button", { name: "Save option" }));
    await waitFor(function () { expect(mockDb.mock.calls.some(function (c) { return c[0] === "POST" && c[1] === "pet_services"; })).toBe(true); });
    var post = mockDb.mock.calls.filter(function (c) { return c[0] === "POST"; })[0][2];
    expect(post).toMatchObject({ name: "Teeth brushing", category: "Add-on", price: 250, active: true });
    expect(await screen.findByText(/Teeth brushing is now in your service list/)).toBeInTheDocument();
    expect(screen.getByLabelText("Service")).toHaveValue("new1");
  });

  it("rejects a duplicate or invalid new option before calling the database", async function () {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "+ New service option" }));
    fireEvent.change(screen.getByLabelText("New service name"), { target: { value: "nail clipping" } });
    fireEvent.change(screen.getByLabelText("Price (KES)"), { target: { value: "250" } });
    fireEvent.click(screen.getByRole("button", { name: "Save option" }));
    expect(await screen.findByText(/already a Add-on service called/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("New service name"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save option" }));
    expect(await screen.findByText(/Service name is required/)).toBeInTheDocument();
    expect(mockDb.mock.calls.some(function (c) { return c[0] === "POST"; })).toBe(false);
  });

  it("shows the database's refusal in plain words", async function () {
    setup();
    mockRpc.mockResolvedValue({ error: "SERVICE_SPECIES_MISMATCH" });
    fireEvent.change(await screen.findByLabelText("Service"), { target: { value: "s1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add service" }));
    expect(await screen.findByText(/isn't offered for this kind of pet/)).toBeInTheDocument();
  });

  it("does not offer the add form on a cancelled stay", async function () {
    setup({ source: { id: "st1", status: "cancelled" } });
    expect(await screen.findByText(/was cancelled, so no more services can be added/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add service" })).toBeNull();
  });
});
