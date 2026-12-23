import React from "react";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { vi } from "vitest";

var role = "admin";
var SALON = { id: "s1", name: "High Point Carwash", slug: "high-point-carwash" };
vi.mock("../lib/db", async function (orig) {
  var real = await orig();
  var db = vi.fn(function (m, t) { return Promise.resolve(t === "salon_enabled_modules" ? [{}] : []); });
  return Object.assign({}, real, { db: db, rpc: vi.fn(function () { return Promise.resolve([]); }) });
});
vi.mock("../lib/SalonContext", function () { return { useSalon: function () { return SALON; } }; });
vi.mock("./LoginPage", function () {
  return { default: function (p) { return <button onClick={function () { p.onLogin(role); }}>sign in</button>; } };
});
import AutoApp from "./AutoApp";

async function open(as) {
  role = as;
  render(<AutoApp />);
  fireEvent.click(await screen.findByText("sign in"));
  return screen.getByRole("navigation", { name: "Main navigation", hidden: true });
}
afterEach(cleanup);

test("admin can open every Carwash screen from the sidebar", async function () {
  var nav = await open("admin");
  var labels = ["Dashboard", "Check-In", "Queue & Bays", "Customers", "Staff", "Services", "Reports", "Expenses", "Settings", "Marketing"];
  expect(within(nav).getAllByRole("button", { hidden: true }).map(function (b) { return b.textContent; })).toEqual(labels);
  for (var label of labels) {
    var btn = within(nav).getByRole("button", { name: label, hidden: true });
    fireEvent.click(btn);
    await new Promise(function (r) { setTimeout(r, 20); });
    expect(btn.getAttribute("aria-current")).toBe("page");
  }
});

test("staff only see the two operational screens", async function () {
  var nav = await open("staff");
  expect(within(nav).getAllByRole("button", { hidden: true })).toHaveLength(2);
});
