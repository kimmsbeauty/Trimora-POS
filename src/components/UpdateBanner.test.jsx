import React from "react";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import UpdateBanner from "./UpdateBanner";

var lookup; var reload;
function mount(over) {
  lookup = vi.fn(function () { return Promise.resolve("new-build"); }); reload = vi.fn();
  return render(<UpdateBanner currentId="old-build" fetchLatest={lookup} reload={reload} {...(over || {})} />);
}
async function tick(ms) { await act(async function () { await vi.advanceTimersByTimeAsync(ms); }); }
function setVisibility(state) { Object.defineProperty(document, "visibilityState", { value: state, configurable: true }); }

beforeEach(function () { vi.useFakeTimers(); setVisibility("visible"); Object.defineProperty(navigator, "onLine", { value: true, configurable: true }); });
afterEach(function () { cleanup(); vi.useRealTimers(); });

describe("UpdateBanner", function () {
  it("stays out of the way until it has checked, then offers the update when a newer release is live", async function () {
    mount();
    expect(screen.queryByTestId("update-banner")).toBeNull();
    await tick(4100);
    expect(screen.getByTestId("update-banner")).toBeInTheDocument();
    expect(screen.getByText(/A new version is available/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Later" })).toBeInTheDocument();
  });

  it("shows nothing when the app is already the newest, or the answer is unknown", async function () {
    mount({ fetchLatest: function () { return Promise.resolve("old-build"); } });
    await tick(4100);
    expect(screen.queryByTestId("update-banner")).toBeNull();
    cleanup();
    mount({ fetchLatest: function () { return Promise.resolve(null); } });
    await tick(4100);
    expect(screen.queryByTestId("update-banner")).toBeNull();
  });

  it("a development build never checks and never shows", async function () {
    mount({ currentId: "dev" });
    await tick(30 * 60 * 1000);
    expect(lookup).not.toHaveBeenCalled();
    expect(screen.queryByTestId("update-banner")).toBeNull();
  });

  it("Update reloads the app; nothing reloads by itself", async function () {
    mount();
    await tick(4100);
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offline, Update explains instead of reloading into an error page", async function () {
    mount();
    await tick(4100);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(/You're offline/)).toBeInTheDocument();
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("Later hides it, and it only returns for a different, newer release", async function () {
    var latest = "new-build";
    mount({ fetchLatest: function () { return Promise.resolve(latest); } });
    await tick(4100);
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByTestId("update-banner")).toBeNull();
    await tick(10 * 60 * 1000 + 100);                                   // same release is still live: stays hidden
    expect(screen.queryByTestId("update-banner")).toBeNull();
    latest = "newer-build";
    await tick(10 * 60 * 1000 + 100);
    expect(screen.getByTestId("update-banner")).toBeInTheDocument();
  });

  it("checks again when the app returns to the foreground, but never more than once a minute", async function () {
    mount();
    await tick(4100);
    expect(lookup).toHaveBeenCalledTimes(1);
    setVisibility("visible"); document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    expect(lookup).toHaveBeenCalledTimes(1);                            // within a minute: skipped
    await tick(61 * 1000);
    window.dispatchEvent(new Event("focus"));
    expect(lookup).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("online"));
    expect(lookup).toHaveBeenCalledTimes(2);                            // again within a minute: skipped
  });

  it("does not check while the app is in the background", async function () {
    mount();
    await tick(4100);
    await tick(61 * 1000);
    setVisibility("hidden"); document.dispatchEvent(new Event("visibilitychange"));
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("checks every ten minutes while it stays open", async function () {
    var calls = 0;
    mount({ fetchLatest: function () { calls += 1; return Promise.resolve("old-build"); } });
    await tick(4100); expect(calls).toBe(1);
    await tick(10 * 60 * 1000); expect(calls).toBe(2);
    await tick(10 * 60 * 1000); expect(calls).toBe(3);
  });

  it("stops everything when the app closes", async function () {
    var view = mount();
    view.unmount();
    await tick(30 * 60 * 1000);
    window.dispatchEvent(new Event("focus"));
    expect(lookup).not.toHaveBeenCalled();
  });
});
