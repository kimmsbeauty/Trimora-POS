import { isOverdue, minutesOverdue, dayKey, toInstant, dashboardCounts, planOptions, unitsFor, validateVisit, validateLog,
  clampLateHours, previewTotals, daycareErrorMessage, durationLabel, timeLabel, emptyVisit,
  validateCheckoutTimes, localToInstant, instantToLocal, isBillable, billLabel } from "./daycareData";

var NOW = new Date("2026-10-29T12:00:00+03:00");
function v(over) { return Object.assign({ status: "in-daycare", scheduled_start: "2026-10-29T08:00:00+03:00", scheduled_end: "2026-10-29T11:00:00+03:00" }, over); }

describe("time handling (East Africa Time)", function () {
  it("keys days in Nairobi, not UTC", function () {
    expect(dayKey("2026-10-29T22:30:00Z")).toBe("2026-10-30"); // 01:30 EAT next day
    expect(toInstant("2026-10-29", "08:30")).toBe("2026-10-29T05:30:00.000Z");
    expect(timeLabel("2026-10-29T05:30:00Z")).toBe("08:30");
    expect(durationLabel("2026-10-29T05:00:00Z", "2026-10-29T08:30:00Z")).toBe("3 h 30 min");
  });
});

describe("overdue", function () {
  it("applies the configured grace period and only to pets on site", function () {
    expect(minutesOverdue(v(), NOW)).toBe(60);
    expect(isOverdue(v(), NOW, 0)).toBe(true);
    expect(isOverdue(v(), NOW, 60)).toBe(false);
    expect(isOverdue(v(), NOW, 30)).toBe(true);
    expect(isOverdue(v({ status: "booked" }), NOW, 0)).toBe(false);
    expect(isOverdue(v({ status: "completed" }), NOW, 0)).toBe(false);
  });
});

describe("dashboardCounts", function () {
  it("counts today's arrivals, on-site pets, overdue, completed and capacity", function () {
    var visits = [
      v({ status: "booked", scheduled_start: "2026-10-29T14:00:00+03:00", scheduled_end: "2026-10-29T18:00:00+03:00" }),
      v({ status: "booked", scheduled_start: "2026-10-30T08:00:00+03:00", scheduled_end: "2026-10-30T18:00:00+03:00" }),
      v({ status: "checked-in", scheduled_end: "2026-10-29T18:00:00+03:00" }),
      v(), v({ status: "ready-for-pickup" }),
      v({ status: "completed", collected_at: "2026-10-29T10:00:00+03:00" }),
      v({ status: "cancelled" }),
    ];
    var c = dashboardCounts(visits, NOW, { capacity: 5, overdue_grace_minutes: 0 });
    expect(c).toMatchObject({ expected: 1, checkedIn: 1, inDaycare: 1, ready: 1, present: 3, overdue: 2, completedToday: 1, capacity: 5, available: 2, occupancyPct: 60 });
  });
  it("reports unknown capacity as null instead of inventing one", function () {
    var c = dashboardCounts([], NOW, null);
    expect(c.capacity).toBeNull(); expect(c.available).toBeNull(); expect(c.occupancyPct).toBeNull();
  });
});

describe("plans and pricing", function () {
  var settings = { full_day_service_id: "a", half_day_service_id: null, hourly_service_id: "c" };
  var services = [{ id: "a", name: "Full day", category: "Daycare", price: 2000, active: true }, { id: "c", name: "Hourly", category: "Daycare", price: 300, active: false }, { id: "x", name: "Bath", category: "Grooming", price: 1, active: true }];
  it("offers only configured, active Daycare services with their catalogue price", function () {
    expect(planOptions(settings, services)).toEqual([{ plan: "full_day", label: "Full day", name: "Full day", price: 2000 }]);
    expect(planOptions(null, services)).toEqual([]);
  });
  it("bills each started booked hour for hourly, one unit otherwise", function () {
    expect(unitsFor("hourly", "2026-10-29T05:00:00Z", "2026-10-29T08:10:00Z")).toBe(4);
    expect(unitsFor("full_day", "2026-10-29T05:00:00Z", "2026-10-29T15:00:00Z")).toBe(1);
  });
});

describe("validation", function () {
  var good = Object.assign(emptyVisit("2099-01-01"), { customer_id: "c", pet_id: "p", plan: "full_day" });
  it("accepts a good draft and explains bad ones", function () {
    expect(validateVisit(good)).toBe("");
    expect(validateVisit(Object.assign({}, good, { customer_id: "" }))).toMatch(/customer/i);
    expect(validateVisit(Object.assign({}, good, { plan: "" }))).toMatch(/option/i);
    // Drop-off before pick-up is the NORMAL order; only pick-up at or before drop-off is rejected.
    expect(validateVisit(Object.assign({}, good, { start: "17:00", end: "08:00" }))).toMatch(/later than drop-off/i);
    expect(validateVisit(Object.assign({}, good, { start: "09:00", end: "09:00" }))).toMatch(/later than drop-off/i);
    expect(validateVisit(Object.assign({}, good, { start: "08:00", end: "17:00" }))).toBe("");
    expect(validateVisit(Object.assign({}, good, { start: "05:00", end: "05:30" }))).toBe("");
    // A visit that already happened can be recorded: past dates are accepted.
    expect(validateVisit(Object.assign({}, good, { date: "2020-01-01" }))).toBe("");
  });
  it("care entries: medication needs name and dose; notes need text", function () {
    expect(validateLog({ kind: "feeding" })).toBe("");
    expect(validateLog({ kind: "medication", medication_name: "X" })).toMatch(/dose/i);
    expect(validateLog({ kind: "medication", medication_name: "X", dose: "1" })).toBe("");
    expect(validateLog({ kind: "incident", details: " " })).toMatch(/description/i);
    expect(validateLog({ kind: "nope" })).toMatch(/choose/i);
  });
});

describe("checkout preview", function () {
  var info = { units: 1, unit_price: 2000, late_hours: 2, late_unit_price: 300 };
  it("never lets staff raise late hours above the rule, and caps discounts", function () {
    expect(clampLateHours("9", 2)).toBe(2); expect(clampLateHours("-1", 2)).toBe(0); expect(clampLateHours("x", 2)).toBe(0);
    expect(previewTotals(info, 5, "amount", 0).total).toBe(2600);
    expect(previewTotals(info, 0, "amount", 0).total).toBe(2000);
    expect(previewTotals(info, 2, "percent", 10).total).toBe(2340);
    expect(previewTotals(info, 2, "amount", 99999).total).toBe(0);
  });
});

describe("error messages", function () {
  it("maps database codes to friendly text and falls back safely", function () {
    expect(daycareErrorMessage("DAYCARE_FULL")).toMatch(/full/i);
    expect(daycareErrorMessage("... VISIT_ALREADY_INVOICED ...")).toMatch(/already has an invoice/i);
    expect(daycareErrorMessage("Network error")).toMatch(/connection/i);
    expect(daycareErrorMessage("boom")).toMatch(/Couldn't save/);
  });
});

describe("drop-off before pick-up, any day (migration 120)", function () {
  var good = Object.assign(emptyVisit("2020-06-01"), { customer_id: "c", pet_id: "p", plan: "full_day" });
  it("drop-off in the morning and pick-up in the evening on the same day is valid, in the past or future", function () {
    expect(validateVisit(Object.assign({}, good, { start: "07:30", end: "18:00" }))).toBe("");
    expect(validateVisit(Object.assign({}, good, { date: "2099-01-01", start: "07:30", end: "18:00" }))).toBe("");
  });
  it("different drop-off and pick-up times are supported, including a short visit", function () {
    expect(validateVisit(Object.assign({}, good, { start: "10:15", end: "10:45" }))).toBe("");
  });
  it("the message names the real problem and never calls drop-off-before-pick-up an error", function () {
    var m = validateVisit(Object.assign({}, good, { start: "18:00", end: "07:30" }));
    expect(m).toMatch(/Pick-up must be later than drop-off/);
    expect(m).not.toMatch(/past/i);
  });
  it("the database codes are explained separately", function () {
    expect(daycareErrorMessage("INVALID_TIMES")).toMatch(/later than drop-off/);
    expect(daycareErrorMessage("INVALID_TIMES")).not.toMatch(/past/i);
    expect(daycareErrorMessage("VISIT_TOO_LONG")).toMatch(/24 hours/);
    expect(daycareErrorMessage("VISIT_NOT_READY")).toMatch(/cancelled or no-show/);
  });
  it("validateCheckoutTimes: ordered, not in the future, blanks allowed", function () {
    var now = new Date("2026-12-18T12:00:00Z"); // 15:00 in Nairobi
    expect(validateCheckoutTimes("2026-12-18T08:00", "2026-12-18T14:00", now)).toBe("");
    expect(validateCheckoutTimes("", "", now)).toBe("");
    expect(validateCheckoutTimes("2026-12-17T07:00", "2026-12-17T17:30", now)).toBe("");
    expect(validateCheckoutTimes("2026-12-18T14:00", "2026-12-18T08:00", now)).toMatch(/later than drop-off/);
    expect(validateCheckoutTimes("2026-12-18T14:00", "2026-12-18T14:00", now)).toMatch(/later than drop-off/);
    expect(validateCheckoutTimes("", "2026-12-18T20:00", now)).toMatch(/future/);
  });
  it("round-trips a time through the East Africa datetime-local box", function () {
    expect(localToInstant("2026-12-17T08:30")).toBe("2026-12-17T05:30:00.000Z");
    expect(instantToLocal("2026-12-17T05:30:00.000Z")).toBe("2026-12-17T08:30");
  });
  it("a visit is billable at every live stage and after collection only when it has no invoice", function () {
    ["booked", "checked-in", "in-daycare", "ready-for-pickup"].forEach(function (s) { expect(isBillable({ status: s }, false)).toBe(true); });
    expect(isBillable({ status: "completed" }, false)).toBe(true);
    expect(isBillable({ status: "completed" }, true)).toBe(false);
    expect(isBillable({ status: "cancelled" }, false)).toBe(false);
    expect(isBillable({ status: "no-show" }, false)).toBe(false);
    expect(billLabel({ status: "ready-for-pickup" }, false)).toBe("Check out");
    expect(billLabel({ status: "in-daycare" }, false)).toBe("Invoice");
    expect(billLabel({ status: "in-daycare" }, true)).toBe("Record pick-up");
  });
});

describe("extra services in the daycare preview (migration 122)", function () {
  var info = { units: 1, unit_price: 2000, late_hours: 2, late_unit_price: 300 };
  it("add to the subtotal before the discount", function () {
    expect(previewTotals(info, 0, "amount", 0, 1800)).toMatchObject({ extrasTotal: 1800, subtotal: 3800, total: 3800 });
    expect(previewTotals(info, 2, "amount", 0, 300).total).toBe(2000 + 600 + 300);
    expect(previewTotals(info, 0, "percent", 10, 1000).total).toBe(2700);
    expect(previewTotals(info, 0, "amount", 0).extrasTotal).toBe(0);
  });
});
