import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { vi } from "vitest";

vi.mock("../lib/SalonContext", function () {
  var salon = { id: "s1", name: "High Point Carwash", slug: "hp" };
  return { useSalon: function () { return salon; }, fetchPublicSalonBranding: vi.fn() };
});
vi.mock("../lib/deviceAuth", function () { return { persistSession: vi.fn() }; });
import LoginPage from "./LoginPage";

test.each(["staff", "admin"])("%s PIN signs in through device-pin-login", async function (role) {
  global.fetch = vi.fn(function () { return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ success: true }); } }); });
  var onLogin = vi.fn();
  var view = render(<LoginPage isAuto={true} onLogin={onLogin} />);
  fireEvent.click(screen.getByRole("button", { name: role === "admin" ? "Admin" : "Staff" }));
  fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "1234" } });
  fireEvent.click(screen.getByRole("button", { name: /sign in/i }));
  await waitFor(function () { expect(onLogin).toHaveBeenCalledWith(role); });
  expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ salon_id: "s1", role: role, pin: "1234" });
  view.unmount();
});

test("three wrong PINs lock the form", async function () {
  global.fetch = vi.fn(function () { return Promise.resolve({ ok: false, status: 401, json: function () { return Promise.resolve({}); } }); });
  render(<LoginPage isAuto={true} onLogin={vi.fn()} />);
  for (var i = 0; i < 3; i++) {
    fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "0000" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));
    await waitFor(function () { expect(global.fetch).toHaveBeenCalledTimes(i + 1); });
    await waitFor(function () { expect(screen.queryByText("Verifying...")).toBeNull(); });
  }
  expect(await screen.findByText("Too many attempts")).toBeTruthy();
});
