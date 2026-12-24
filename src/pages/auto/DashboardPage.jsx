// src/pages/auto/DashboardPage.jsx
//
// Admin-only, read-only overview. All figures come from saved records.
import { useCallback, useEffect, useState } from "react";
import { BarChart, Bar, CartesianGrid, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { db } from "../../lib/db";
import { buildDashboard, periodStarts } from "./dashboardMetrics";
import { STEEL, CHROME, PAPER, SIGNAL, ALERT, ON_SIGNAL, MIST, FONT_BODY, FONT_HEADING } from "./theme";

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
    <div className="auto-card" style={panel}>
      <div style={{ fontSize: 12, fontWeight: 700, color: CHROME }}>{label}</div>
      <div style={{ fontFamily: FONT_HEADING, fontSize: 28, color: PAPER }}>{value}</div>
      {note ? <div style={{ fontSize: 12, color: CHROME }}>{note}</div> : null}
    </div>
  );
}

function Panel({ title, children }) {
  return (
    <section className="auto-card" style={panel}>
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

export default function DashboardPage({ isAdmin, onNavigate }) {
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
        readAll("auto_jobs", "?status=in.(waiting,in_bay,ready_for_collection)&order=id.asc&select=status,checked_in_at,auto_vehicles(reg_number,make,model)"),
        readAll("auto_jobs", "?status=eq.completed&payment_status=eq.unpaid&order=id.asc&select=total_price,discount_amount"),
        readAll("expenses", "?date=gte." + monthDate + "&order=id.asc&select=date,amount"),
        readAll("staff", "?order=id.asc&select=id,name"),
      ]);
      setData(Object.assign(buildDashboard({ completed: r[0], live: r[1], unpaid: r[2], expenses: r[3], staff: r[4] }, now), { cars: r[1] }));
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

  var action = { border: 0, borderRadius: 10, padding: "10px 16px", fontWeight: 700, fontSize: 13, cursor: "pointer" };
  var go = function (key) { return function () { if (onNavigate) onNavigate(key); }; };
  var label = { waiting: "Waiting", in_bay: "Being washed", ready_for_collection: "Ready" };

  return (
    <div style={wrap}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
        <div>
          <h1 style={{ fontFamily: FONT_HEADING, fontWeight: 400, fontSize: 30, margin: 0 }}>Dashboard</h1>
          <div style={{ fontSize: 13, color: CHROME }}>{new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {retry}
          <button type="button" onClick={go("board")} style={Object.assign({}, action, { background: STEEL, border: "1px solid " + CHROME + "55" })}>Open queue</button>
          <button type="button" onClick={go("checkin")} style={Object.assign({}, action, { background: SIGNAL, color: ON_SIGNAL })}>New check-in</button>
        </div>
      </div>
      {failed ? <div role="alert" style={{ color: ALERT, marginBottom: 12 }}>Refresh failed. These figures are from the last successful load.</div> : null}

      <div className="auto-kpi" style={grid(230)}>
        <div className="auto-card" style={{ borderRadius: 16, padding: 18, color: "#F5FAFC", background: "radial-gradient(ellipse at 100% 0%, rgba(0,130,151,.65), transparent 60%), " + PAPER }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: MIST }}>Today’s revenue</div>
          <div style={{ fontFamily: FONT_HEADING, fontSize: 36 }}>{money(data.todayRevenue)}</div>
          <div style={{ fontSize: 12, opacity: .75 }}>{data.todayCars} completed · {money(data.todayExpenses)} spent</div>
        </div>
        <Tile label="This month" value={money(data.monthRevenue)}
          note={change === null ? "No revenue in the same days last month" : (change >= 0 ? "▲ " : "▼ ") + Math.abs(change) + "% on the same days last month"} />
        <Tile label="Average per car" value={money(data.average)} note={data.monthCars + " cars this month"} />
        <Tile label="Unpaid completed jobs" value={money(data.unpaid)} note={data.unpaidCount + " jobs, all time"} />
      </div>

      <div className="auto-dash">
        <div style={{ display: "grid", gap: 14, minWidth: 0 }}>
          <Panel title="Revenue, last 14 days">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={data.trend}>
                <CartesianGrid vertical={false} stroke={CHROME + "22"} />
                <XAxis dataKey="day" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis tick={{ fontSize: 11 }} width={48} tickLine={false} axisLine={false} />
                <Tooltip formatter={function (v) { return money(v); }} cursor={{ fill: MIST + "55" }} />
                <Bar dataKey="revenue" name="Revenue" fill={SIGNAL} radius={[6, 6, 0, 0]} maxBarSize={34} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </Panel>
          <div style={Object.assign(grid(260), { marginBottom: 0 })}>
            <Panel title="Top services this month">
              {data.services.length === 0 ? <p style={{ color: CHROME, fontSize: 13 }}>No completed services yet this month.</p>
                : data.services.map(function (s) { return <Line key={s.name} label={s.name} value={s.count} />; })}
            </Panel>
            <Panel title="Staff this month">
              {data.washers.length === 0 ? <p style={{ color: CHROME, fontSize: 13 }}>No completed jobs assigned yet this month.</p>
                : data.washers.map(function (w, i) { return <Line key={w.name + i} label={w.name + " · " + w.cars + " cars"} value={money(w.revenue)} />; })}
            </Panel>
          </div>
        </div>
        <div style={{ display: "grid", gap: 14, minWidth: 0 }}>
          <Panel title="On the floor now">
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 12 }}>
              {[["Waiting", data.waiting], ["Washing", data.washing], ["Ready", data.ready]].map(function (t) {
                return <div key={t[0]} style={{ background: MIST + "44", borderRadius: 12, padding: "10px 12px" }}><div style={{ fontFamily: FONT_HEADING, fontSize: 24 }}>{t[1]}</div><div style={{ fontSize: 11, color: CHROME }}>{t[0]}</div></div>;
              })}
            </div>
            {(data.cars || []).length === 0 ? <p style={{ color: CHROME, fontSize: 13 }}>No cars in the wash right now.</p>
              : data.cars.slice(0, 6).map(function (c, i) {
                var v = c.auto_vehicles || {};
                return <Line key={i} label={(v.reg_number || "Vehicle") + (v.model ? " · " + v.model : "")} value={label[c.status]} />;
              })}
          </Panel>
          <Panel title="This month after costs">
            <Line label="Revenue" value={money(data.monthRevenue)} />
            <Line label="Less refunds on these jobs" value={money(data.refunds)} />
            <Line label="Less staff commission" value={money(data.commission)} />
            <Line label="Less recorded expenses" value={money(data.expenses)} />
            <Line label="Left over" value={money(data.net)} />
            <p style={{ fontSize: 12, color: CHROME, margin: "8px 0 0" }}>An estimate, not accounting profit: it leaves out tax and anything not recorded here. Expenses are shared with the POS.</p>
          </Panel>
        </div>
      </div>
    </div>
  );
}
