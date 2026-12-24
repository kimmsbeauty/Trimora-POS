import { buildDashboard } from "./dashboardMetrics";

var at = function (m, d) { return new Date(2026, m, d, 12).toISOString(); };

test("totals match the Reports definitions", function () {
  var r = buildDashboard({
    completed: [
      { completed_at: at(11, 23), total_price: 1000, discount_amount: 100, commission: 90, refunded_amount: 0, assigned_staff_id: "a", auto_job_services: [{ auto_services: { name: "Full wash" } }] },
      { completed_at: at(11, 2), total_price: 500, commission: 50, refunded_amount: 200 },
      { completed_at: at(10, 10), total_price: 700 },
      { completed_at: at(10, 28), total_price: 9999 },
    ],
    live: [{ status: "waiting" }, { status: "in_bay" }, { status: "ready_for_collection" }],
    unpaid: [{ total_price: 300, discount_amount: 50 }],
    expenses: [{ date: "2026-12-23", amount: "100" }, { date: "2026-12-01", amount: 50 }, { date: "2026-12-30", amount: 999 }],
    staff: [{ id: "a", name: "Amina" }],
  }, new Date(2026, 11, 23, 15));
  expect(r.todayRevenue).toBe(900);
  expect(r.monthRevenue).toBe(1400);
  expect(r.lastMonthRevenue).toBe(700);
  expect(r.expenses).toBe(150);
  expect(r.net).toBe(1400 - 200 - 140 - 150);
  expect(r.unpaid).toBe(250);
  expect(r.washers).toEqual([{ name: "Amina", cars: 1, revenue: 900, commission: 90 }]);
  expect(r.services).toEqual([{ name: "Full wash", count: 1 }]);
  expect(r.trend).toHaveLength(14);
});

test("31st of a month compares with the whole shorter month only", function () {
  var r = buildDashboard({ completed: [{ completed_at: at(2, 1), total_price: 5 }, { completed_at: at(1, 28), total_price: 7 }], live: [], unpaid: [], expenses: [], staff: [] }, new Date(2026, 2, 31, 9));
  expect(r.lastMonthRevenue).toBe(7);
});
