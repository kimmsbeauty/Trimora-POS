import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { vi } from "vitest";

var queries = [];
vi.mock("../../lib/db", async function (orig) {
  var real = await orig();
  var db = vi.fn(function (m, table, body, q) {
    queries.push([m, table, q]);
    if (table === "auto_bays") return Promise.resolve([{ active: true, current_job_id: null }]);
    if (table === "auto_jobs" && q.indexOf("checked_in_at=gte") > -1) return Promise.resolve([{ auto_vehicles: { reg_number: "KDA123A" } }]);
    if (table === "auto_jobs") return Promise.resolve([{ status: "waiting" }]);
    return Promise.resolve([]);
  });
  return Object.assign({}, real, { db: db });
});
vi.mock("../../lib/SalonContext", function () { var s = { id: "s1", name: "HP" }; return { useSalon: function () { return s; } }; });
import CheckInPage from "./CheckInPage";

test("tiles open the board and a recent car runs the plate search", async function () {
  var open = vi.fn();
  render(<CheckInPage onOpenBoard={open} />);
  fireEvent.click(await screen.findByText("Cars waiting"));
  expect(open).toHaveBeenCalled();
  fireEvent.click(screen.getByText("KDA123A"));
  await waitFor(function () {
    expect(queries.some(function (c) { return c[1] === "auto_vehicles" && c[2].indexOf("reg_number=eq.KDA123A") > -1; })).toBe(true);
  });
  expect(queries.every(function (c) { return c[0] === "GET"; })).toBe(true);
});
