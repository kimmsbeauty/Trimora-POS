// src/pages/auto/dashboardMetrics.js
//
// Pure calculations for the owner dashboard. Definitions match ReportsPage:
// revenue = completed jobs, total_price minus discount_amount, by completed_at.
// Refunds are totalled separately, against the jobs they belong to.

export function payable(job) { return (job.total_price || 0) - (job.discount_amount || 0); }

function sum(list, pick) { return list.reduce(function (a, x) { return a + (Number(pick(x)) || 0); }, 0); }
function dayKey(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }

export function periodStarts(now) {
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  var month = new Date(now.getFullYear(), now.getMonth(), 1);
  var lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  // Same point last month, without spilling into this month.
  var lastMonthSame = new Date(Math.min(new Date(now.getFullYear(), now.getMonth() - 1, now.getDate() + 1).getTime(), month.getTime()));
  var trend = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13);
  return { today: today, month: month, lastMonth: lastMonth, lastMonthSame: lastMonthSame, trend: trend };
}

export function buildDashboard(input, now) {
  var p = periodStarts(now);
  var done = input.completed.filter(function (j) { return j.completed_at; });
  function since(from, to) {
    return done.filter(function (j) { var t = new Date(j.completed_at); return t >= from && (!to || t < to); });
  }
  var today = since(p.today);
  var month = since(p.month);
  var monthRevenue = sum(month, payable);
  var refunds = sum(month, function (j) { return j.refunded_amount; });
  var commission = sum(month, function (j) { return j.commission; });
  var todayKey = dayKey(now);
  var monthKey = dayKey(p.month);
  var monthExpenses = input.expenses.filter(function (e) { return e.date >= monthKey && e.date <= todayKey; });
  var expenses = sum(monthExpenses, function (e) { return e.amount; });

  var services = {};
  var washers = {};
  var names = {};
  input.staff.forEach(function (s) { names[s.id] = s.name; });
  month.forEach(function (j) {
    (j.auto_job_services || []).forEach(function (line) {
      var n = (line.auto_services && line.auto_services.name) || "Unnamed service";
      services[n] = (services[n] || 0) + 1;
    });
    if (j.assigned_staff_id) {
      var w = washers[j.assigned_staff_id] || (washers[j.assigned_staff_id] = { name: names[j.assigned_staff_id] || "Former staff", cars: 0, revenue: 0, commission: 0 });
      w.cars += 1; w.revenue += payable(j); w.commission += j.commission || 0;
    }
  });

  var trend = [];
  for (var i = 0; i < 14; i++) {
    var d = new Date(p.trend.getFullYear(), p.trend.getMonth(), p.trend.getDate() + i);
    var next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    trend.push({ day: d.getDate() + "/" + (d.getMonth() + 1), revenue: sum(since(d, next), payable) });
  }

  return {
    todayRevenue: sum(today, payable),
    todayCars: today.length,
    todayExpenses: sum(monthExpenses.filter(function (e) { return e.date === todayKey; }), function (e) { return e.amount; }),
    monthRevenue: monthRevenue,
    lastMonthRevenue: sum(since(p.lastMonth, p.lastMonthSame), payable),
    monthCars: month.length,
    average: month.length ? Math.round(monthRevenue / month.length) : 0,
    refunds: refunds,
    commission: commission,
    expenses: expenses,
    net: monthRevenue - refunds - commission - expenses,
    waiting: input.live.filter(function (j) { return j.status === "waiting"; }).length,
    washing: input.live.filter(function (j) { return j.status === "in_bay"; }).length,
    ready: input.live.filter(function (j) { return j.status === "ready_for_collection"; }).length,
    unpaid: sum(input.unpaid, payable),
    unpaidCount: input.unpaid.length,
    services: Object.keys(services).map(function (n) { return { name: n, count: services[n] }; })
      .sort(function (a, b) { return b.count - a.count; }).slice(0, 6),
    washers: Object.values(washers).sort(function (a, b) { return b.cars - a.cars; }),
    trend: trend,
  };
}
