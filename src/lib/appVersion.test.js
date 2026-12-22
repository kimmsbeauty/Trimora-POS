import { CURRENT_BUILD_ID, fetchLatestBuildId, isUpdateAvailable, CHECK_EVERY_MS, MIN_GAP_MS } from "./appVersion";

function respond(body, ok) { return { ok: ok !== false, json: function () { return body instanceof Error ? Promise.reject(body) : Promise.resolve(body); } }; }

describe("appVersion", function () {
  it("the running build has a stamp, and checks are polite (every 10 minutes, never more than once a minute)", function () {
    expect(typeof CURRENT_BUILD_ID).toBe("string");
    expect(CURRENT_BUILD_ID.length).toBeGreaterThan(0);
    expect(CHECK_EVERY_MS).toBe(600000);
    expect(MIN_GAP_MS).toBe(60000);
  });

  describe("fetchLatestBuildId", function () {
    it("reads the id of the live release, trimmed", async function () {
      var f = vi.fn(function () { return Promise.resolve(respond({ id: "  abc123 " })); });
      expect(await fetchLatestBuildId(f)).toBe("abc123");
    });
    it("always goes to the network: unique address, no-store", async function () {
      var f = vi.fn(function () { return Promise.resolve(respond({ id: "x" })); });
      await fetchLatestBuildId(f); await fetchLatestBuildId(f);
      expect(f.mock.calls[0][0]).toMatch(/^\/version\.json\?t=\d+$/);
      expect(f.mock.calls[0][1]).toMatchObject({ cache: "no-store" });
    });
    it("says 'unknown' (null) rather than guessing: server error, offline, missing file, junk", async function () {
      expect(await fetchLatestBuildId(function () { return Promise.resolve(respond({ id: "x" }, false)); })).toBeNull();      // 500 / 404
      expect(await fetchLatestBuildId(function () { return Promise.reject(new Error("Failed to fetch")); })).toBeNull();        // offline
      expect(await fetchLatestBuildId(function () { return Promise.resolve(respond(new SyntaxError("Unexpected token <"))); })).toBeNull();   // host returned the app's HTML page
      expect(await fetchLatestBuildId(function () { return Promise.resolve(respond({})); })).toBeNull();
      expect(await fetchLatestBuildId(function () { return Promise.resolve(respond({ id: "   " })); })).toBeNull();
      expect(await fetchLatestBuildId(function () { return Promise.resolve(respond({ id: 5 })); })).toBeNull();
      expect(await fetchLatestBuildId(function () { return Promise.resolve(null); })).toBeNull();
    });
  });

  describe("isUpdateAvailable", function () {
    it("only when both are known and different", function () {
      expect(isUpdateAvailable("aaa", "bbb")).toBe(true);
      expect(isUpdateAvailable("aaa", "aaa")).toBe(false);
      expect(isUpdateAvailable("aaa", null)).toBe(false);
      expect(isUpdateAvailable("aaa", "")).toBe(false);
      expect(isUpdateAvailable("", "bbb")).toBe(false);
    });
    it("a development build never asks staff to update", function () {
      expect(isUpdateAvailable("dev", "bbb")).toBe(false);
    });
  });
});
