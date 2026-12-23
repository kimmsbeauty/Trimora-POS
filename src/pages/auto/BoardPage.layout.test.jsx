import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { vi } from "vitest";

var car = function (reg) { return { reg_number: reg, make: "Toyota" }; };
var JOBS = [
  { id: "w", status: "waiting", checked_in_at: new Date().toISOString(), auto_vehicles: car("KAA111A"), total_price: 500 },
  { id: "b", status: "in_bay", bay_id: "1", assigned_staff_id: "s", checked_in_at: new Date().toISOString(), in_bay_at: new Date(Date.now() - 50 * 60000).toISOString(), auto_vehicles: car("KBB222B"), total_price: 500 },
  { id: "r", status: "ready_for_collection", checked_in_at: new Date().toISOString(), auto_vehicles: car("KCC333C"), total_price: 500 },
];
var calls = [];
vi.mock("../../lib/db", async function (orig) {
  var real = await orig();
  var db = vi.fn(function (method, table, body) {
    calls.push([method, table, body]);
    if (method !== "GET") return Promise.resolve([{}]);
    if (table === "auto_jobs") return Promise.resolve(JOBS);
    if (table === "auto_bays") return Promise.resolve([{ id: "1", label: "Bay 1", active: true, current_job_id: "b" }, { id: "2", label: "Bay 2", active: true, current_job_id: null }]);
    if (table === "staff") return Promise.resolve([{ id: "s", name: "Amina", role: "washer" }]);
    return Promise.resolve([]);
  });
  return Object.assign({}, real, { db: db, rpc: vi.fn(function () { return Promise.resolve([]); }) });
});
vi.mock("../../lib/SalonContext", function () { var s = { id: "s1", name: "HP" }; return { useSalon: function () { return s; } }; });
import BoardPage from "./BoardPage";

test("board sorts jobs into columns and still assigns a bay", async function () {
  render(<BoardPage />);
  var washing = await screen.findByRole("region", { name: "Washing" });
  expect(within(washing).getAllByText(/KBB222B/).length).toBeGreaterThan(0);
  var ready = screen.getByRole("region", { name: "Ready and payment" });
  expect(within(ready).getAllByText(/KCC333C/).length).toBeGreaterThan(0);
  expect(screen.getByText(/50 min · long/)).toBeTruthy();
  fireEvent.click(screen.getByText(/KAA111A/));
  fireEvent.click(screen.getByText("washer"));
  fireEvent.click(screen.getByText("Assign here"));
  await waitFor(function () {
    expect(calls.some(function (c) { return c[0] !== "GET" && c[2] && c[2].status === "in_bay" && c[2].bay_id === "2"; })).toBe(true);
  });
});
