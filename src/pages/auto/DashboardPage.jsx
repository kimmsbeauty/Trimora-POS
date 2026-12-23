// src/pages/auto/DashboardPage.jsx
//
// Admin-only, read-only overview. All figures come from saved records.
import { useCallback, useEffect, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { db } from "../../lib/db";
import { buildDashboard, periodStarts } from "./dashboardMetrics";
import { STEEL, CHROME, PAPER, SIGNAL, ALERT, FONT_BODY, FONT_HEADING } from "./theme";

var PAGE = 1000;

// Reads every page, so a busy month is never silently cut short.
async function readAll(table, query) {
  var rows = [];
  for (var offset = 0; ; offset += PAGE) {
    var page = await db("GET", table, null, query + "&limit=" + PAGE + "&offset=" + offset);
    if (!Array.isArray(page)) throw new Error("read failed");
    rows = rows.concat(page);
    if (page.length < PAGE) return rows;
  }
}

function money(n) { return "KSh " + Math.round(n).toLocaleString(); }

var panel = { background: STEEL, border: "1px solid " + CHROME + "33", borderRadius: 16, padding: 16, minWidth: 0 };
var grid = function (min) { return { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, " + min + "px), 1fr))", gap: 12, marginBottom: 12 }; };

function Tile({ label, value, note }) {
  return (
    <div style={panel}>
      <div style={{ fontSize: 12, fontWeight: 700, color: CHROME }}>{label}</div>
      <div style={{ fontFamily: FONT_HEADING, fontSize: 28, color: PAPER }}>{value}</div>
      {note ? <div style={{ fontSize: 12, color: CHROME }}>{note}</div> : null}
    </div>
  );
}

function Panel({ title, children }) {
  return (
    <section style={panel}>
      <h2 style={{ fontFamily: FONT_HEADING, fontWeight: 400, fontSize: 18, margin: "0 0 12px" }}>{title}</h2>
      {children}
    </section>
  );
}

function Line({ label, value }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "6px 0", fontSize: 13 }}>
      <span>{label}</span><strong>{value}</strong>
    </div>
  );
}

export default function DashboardPage({ isAdmin }) {
  var dataState = useState(null); var data = dataState[0]; var setData = dataState[1];
  var failState = useState(false); var failed = failState[0]; var setFailed = failState[1];

  var load = useCallback(async function () {
    var now = new Date();
    var p = periodStarts(now);
    var from = p.lastMonth < p.trend ? p.lastMonth : p.trend;
    var monthDate = p.month.getFullYear() + "-" + String(p.month.getMonth() + 1).padStart(2, "0") + "-01";
    try {
      var r = await Promise.all([
        readAll("auto_jobs", "?status=eq.completed&completed_at=gte." + encodeURIComponent(from.toISOString()) +
          "&order=completed_at.desc,id.asc&select=*,auto_job_services(auto_services(name))"),
        readAll("auto_jobs", "?status=in.(waiting,in_bay,ready_for_collection)&order=id.asc&select=status"),
        readAll("auto_jobs", "?status=eq.completed&payment_status=eq.unpaid&order=id.asc&select=total_price,discount_amount"),
        readAll("expenses", "?date=gte." + monthDate + "&order=id.asc&select=date,amount"),
        readAll("staff", "?order=id.asc&select=id,name"),
      ]);
      setData(buildDashboard({ completed: r[0], live: r[1], unpaid: r[2], expenses: r[3], staff: r[4] }, now));
      setFailed(false);
    } catch (e) {
      setFailed(true);
    }
  }, []);

  useEffect(function () { if (isAdmin) load(); }, [isAdmin, load]);

  if (!isAdmin) return <div style={{ padding: 20, color: CHROME }}>The dashboard is admin-only.</div>;

  var wrap = { maxWidth: 1280, margin: "0 auto", padding: "4px 20px", color: PAPER, fontFamily: FONT_BODY };
  var retry = <button type="button" onClick={load} style={{ border: "1px solid " + CHROME + "55", background: STEEL, borderRadius: 10, padding: "10px 16px", cursor: "pointer" }}>Refresh</button>;

  if (!data) {
    return (
      <div style={wrap}>
        {failed ? <div role="alert" style={{ color: ALERT, marginBottom: 12 }}>Couldn’t load the dashboard. Check the connection and try again.</div>
          : <div role="status" style={{ color: CHROME }}>Loading your figures…</div>}
        {failed ? retry : null}
      </div>
    );
  }

  var change = data.lastMonthRevenue ? Math.round(((data.monthRevenue - data.lastMonthRevenue) / data.lastMonthRevenue) * 100) : null;

  return (
    <div style={wrap}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 16 }}>
        <h1 style={{ fontFamily: FONT_HEADING, fontWeight: 400, fontSize: 30, margin: 0 }}>Dashboard</h1>
        {retry}
      </div>
      {failed ? <div role="alert" style={{ color: ALERT, marginBottom: 12 }}>Refresh failed. These figures are from the last successful load.</div> : null}

      <div style={grid(220)}>
        <Tile label="Today’s revenue" value={money(data.todayRevenue)} note={data.todayCars + " cars completed"} />
        <Tile label="This month" value={money(data.monthRevenue)}
          note={change === null ? "No revenue in the same days last month" : (change >= 0 ? "Up " : "Down ") + Math.abs(change) + "% on the same days last month"} />
        <Tile label="Average per car" value={money(data.average)} note={data.monthCars + " cars this month"} />
        <Tile label="Unpaid completed jobs" value={money(data.unpaid)} note={data.unpaidCount + " jobs, all time"} />
      </div>
      <div style={grid(150)}>
        <Tile label="Waiting" value={data.waiting} />
        <Tile label="Being washed" value={data.washing} />
        <Tile label="Ready to collect" value={data.ready} />
        <Tile label="Expenses today" value={money(data.todayExpenses)} />
      </div>

      <div style={grid(360)}>
        <Panel title="Revenue, last 14 days">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={data.trend}>
              <XAxis dataKey="day" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} width={48} />
              <Tooltip formatter={function (v) { return money(v); }} />
              <Bar dataKey="revenue" name="Revenue" fill={SIGNAL} radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
        <Panel title="This month after costs">
          <Line label="Revenue" value={money(data.monthRevenue)} />
          <Line label="Less refunds on these jobs" value={money(data.refunds)} />
          <Line label="Less staff commission" value={money(data.commission)} />
          <Line label="Less recorded expenses" value={money(data.expenses)} />
          <Line label="Left over" value={money(data.net)} />
          <p style={{ fontSize: 12, color: CHROME, margin: "8px 0 0" }}>An estimate, not accounting profit: it leaves out tax and anything not recorded here. Expenses are shared with the POS.</p>
        </Panel>
        <Panel title="Most sold services this month">
          {data.services.length === 0 ? <p style={{ color: CHROME, fontSize: 13 }}>No completed services yet this month.</p>
            : data.services.map(function (s) { return <Line key={s.name} label={s.name} value={s.count} />; })}
        </Panel>
        <Panel title="Staff this month">
          {data.washers.length === 0 ? <p style={{ color: CHROME, fontSize: 13 }}>No completed jobs assigned yet this month.</p>
            : data.washers.map(function (w, i) { return <Line key={w.name + i} label={w.name + " · " + w.cars + " cars"} value={money(w.revenue)} />; })}
        </Panel>
      </div>
    </div>
  );
}
