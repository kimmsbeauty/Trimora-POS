// src/pages/auto/CheckInSummary.jsx
//
// Read-only strip under the plate search: today's queue at a glance and recent
// cars as shortcuts. Shows nothing if the data cannot be read.
import { useEffect, useState } from "react";
import { db } from "../../lib/db";
import { STEEL, CHROME, PAPER, FONT_HEADING } from "./theme";

export default function CheckInSummary({ onOpenBoard, onPick }) {
  var state = useState(null); var data = state[0]; var setData = state[1];

  useEffect(function () {
    var alive = true;
    var midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    Promise.all([
      db("GET", "auto_bays", null, "?order=label.asc"),
      db("GET", "auto_jobs", null, "?status=in.(waiting,ready_for_collection)&select=status"),
      db("GET", "auto_jobs", null, "?checked_in_at=gte." + encodeURIComponent(midnight.toISOString()) +
        "&order=checked_in_at.desc&limit=20&select=checked_in_at,auto_vehicles(reg_number)"),
    ]).then(function (r) {
      if (!alive || !r.every(Array.isArray)) return;
      var regs = r[2].map(function (j) { return j.auto_vehicles && j.auto_vehicles.reg_number; }).filter(Boolean);
      setData({
        tiles: [
          ["Cars waiting", r[1].filter(function (j) { return j.status === "waiting"; }).length],
          ["Free bays", r[0].filter(function (b) { return b.active && !b.current_job_id; }).length],
          ["Ready for collection", r[1].filter(function (j) { return j.status === "ready_for_collection"; }).length],
        ],
        recent: Array.from(new Set(regs)).slice(0, 6),
      });
    }).catch(function () {});
    return function () { alive = false; };
  }, []);

  if (!data) return null;
  var card = { background: STEEL, border: "1px solid " + CHROME + "33", borderRadius: 16, color: PAPER, cursor: "pointer", textAlign: "left" };

  return (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginTop: 16 }}>
        {data.tiles.map(function (t) {
          return (
            <button key={t[0]} type="button" onClick={onOpenBoard} style={Object.assign({ padding: "14px 16px" }, card)}>
              <div style={{ fontSize: 12, color: CHROME, fontWeight: 700 }}>{t[0]}</div>
              <div style={{ fontFamily: FONT_HEADING, fontSize: 30 }}>{t[1]}</div>
            </button>
          );
        })}
      </div>
      {data.recent.length > 0 && (
        <div style={{ marginTop: 20 }}>
          <div style={{ fontSize: 12, color: CHROME, fontWeight: 700, marginBottom: 8 }}>Today’s cars</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {data.recent.map(function (reg) {
              return (
                <button key={reg} type="button" onClick={function () { onPick(reg); }}
                  style={Object.assign({}, card, { padding: "10px 14px", fontWeight: 700, letterSpacing: "0.08em" })}>
                  {reg}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
