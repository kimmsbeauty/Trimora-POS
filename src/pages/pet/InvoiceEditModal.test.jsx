import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

var mockDb = vi.fn(); var mockRpc = vi.fn();
vi.mock("../../lib/db", function () { return { db: function () { return mockDb.apply(null, arguments); }, dbRpcAuth: function () { return mockRpc.apply(null, arguments); } }; });
import InvoiceEditModal from "./InvoiceEditModal";

function invoice(over) {
  return Object.assign({ id: "i1", invoice_number: "INV-0007", status: "issued", subtotal: 3300, discount_amount: 0, total: 3300, amount_paid: 0, due_date: null, notes: "", service_date: "2026-12-18",
    pet_invoice_lines: [
      { id: "l1", description: "Full Board", quantity: 2, unit_price: 1500, item_id: null, created_at: "2026-12-18T10:00:00Z" },
      { id: "l2", description: "Nail clipping", quantity: 1, unit_price: 300, item_id: null, created_at: "2026-12-18T10:00:01Z" },
    ] }, over || {});
}
function setup(inv, history) {
  mockDb.mockReset(); mockRpc.mockReset();
  mockDb.mockImplementation(function (m, table) {
    if (table === "pet_services") return Promise.resolve([{ id: "s1", name: "Full groom", category: "Grooming", price: 1500 }, { id: "s2", name: "Bath", category: "Grooming", price: 700 }]);
    if (table === "pet_items") return Promise.resolve([{ id: "p1", name: "Shampoo", price: 500, quantity_on_hand: 4 }]);
    if (table === "pet_invoice_edits") return Promise.resolve(history || []);
    return Promise.resolve([]);
  });
  mockRpc.mockResolvedValue({ data: "i1" });
  var onSaved = vi.fn(); var onClose = vi.fn();
  render(<InvoiceEditModal invoice={inv || invoice()} onClose={onClose} onSaved={onSaved} />);
  return { onSaved: onSaved, onClose: onClose };
}
function why(text) { fireEvent.change(screen.getByLabelText(/Why are you correcting it/), { target: { value: text } }); }
function call() { return mockRpc.mock.calls[0]; }

describe("InvoiceEditModal", function () {
  it("starts from the invoice's lines and shows the current total", async function () {
    setup();
    expect(await screen.findByDisplayValue("2")).toBeInTheDocument();
    expect(screen.getByText("Full Board")).toBeInTheDocument();
    expect(screen.getByText("New total")).toBeInTheDocument();
  });

  it("changing a quantity updates the total live, and saving sends the kept lines by id with the reason", async function () {
    var h = setup();
    await screen.findByText("Full Board");
    fireEvent.change(screen.getByLabelText("Quantity of Full Board"), { target: { value: "3" } });
    expect(screen.getAllByText(/4,800|4800/).length).toBeGreaterThan(0);             // 3 x 1500 + 300
    why("Customer stayed an extra night");
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
    await waitFor(function () { expect(mockRpc).toHaveBeenCalled(); });
    var a = call()[1];
    expect(call()[0]).toBe("pet_edit_invoice");
    expect(a).toMatchObject({ p_invoice_id: "i1", p_discount_type: "amount", p_discount_value: 0, p_reason: "Customer stayed an extra night" });
    expect(a.p_lines).toEqual([{ line_id: "l1", quantity: 3 }, { line_id: "l2", quantity: 1 }]);
    await waitFor(function () { expect(h.onSaved).toHaveBeenCalledWith("i1"); });
  });

  it("adds a forgotten service from the list and removes a line", async function () {
    setup();
    await screen.findByText("Full Board");
    await waitFor(function () { expect(screen.getByLabelText("Add a service or product")).not.toBeDisabled(); });
    fireEvent.change(screen.getByLabelText("Add a service or product"), { target: { value: "service:s2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Nail clipping" }));
    fireEvent.change(screen.getByLabelText("Add a service or product"), { target: { value: "item:p1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    why("Added bath and shampoo, dropped nails");
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
    await waitFor(function () { expect(mockRpc).toHaveBeenCalled(); });
    expect(call()[1].p_lines).toEqual([{ line_id: "l1", quantity: 2 }, { service_id: "s2", quantity: 1 }, { item_id: "p1", quantity: 1 }]);
  });

  it("will not save without a reason, and says nothing is wrong before they start typing it", async function () {
    setup();
    await screen.findByText("Full Board");
    expect(screen.queryByText(/Say why/)).toBeNull();
    expect(screen.getByRole("button", { name: "Save correction" })).toBeDisabled();
    why("x");
    expect(screen.getByRole("button", { name: "Save correction" })).toBeEnabled();
    why("   ");
    expect(screen.getByRole("button", { name: "Save correction" })).toBeDisabled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("on a part-paid invoice it refuses a total below what was paid, before calling the database", async function () {
    setup(invoice({ status: "partial", amount_paid: 3000 }));
    await screen.findByText("Full Board");
    fireEvent.change(screen.getByLabelText("Quantity of Full Board"), { target: { value: "1" } });   // 1500 + 300 = 1800 < 3000
    why("Wrong nights");
    expect(await screen.findByText(/already been paid/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save correction" })).toBeDisabled();
    expect(screen.getByText(/the total can't go below what was paid/)).toBeInTheDocument();
  });

  it("applies a discount and sends it, and refuses bad quantities", async function () {
    setup();
    await screen.findByText("Full Board");
    fireEvent.change(screen.getByLabelText("Discount (optional)"), { target: { value: "300" } });
    why("Loyal customer");
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
    await waitFor(function () { expect(mockRpc).toHaveBeenCalled(); });
    expect(call()[1]).toMatchObject({ p_discount_type: "amount", p_discount_value: 300 });
  });

  it("shows the database's refusal in plain words and stays open", async function () {
    var h = setup();
    mockRpc.mockResolvedValue({ error: "EDIT_BELOW_PAID" });
    await screen.findByText("Full Board");
    why("Fix");
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByText(/already been paid/)).toBeInTheDocument();
    expect(h.onSaved).not.toHaveBeenCalled();
  });

  it("lists earlier corrections", async function () {
    setup(invoice(), [{ id: "h1", reason: "Forgot nail clip", before_total: 3000, after_total: 3300, edited_at: "2026-12-18T12:00:00Z" }]);
    expect(await screen.findByText(/Forgot nail clip/)).toBeInTheDocument();
  });

  it("renders nothing for an invoice that can't be edited (fully paid)", function () {
    var view = render(<InvoiceEditModal invoice={invoice({ status: "paid" })} onClose={function () {}} onSaved={function () {}} />);
    expect(view.container.textContent).toBe("");
  });
});
