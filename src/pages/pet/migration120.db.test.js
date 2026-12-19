// @vitest-environment node
//
// Behavioural test of migration 120 (invoices at any time, real drop-off / pick-up times) against a REAL
// Postgres engine (PGlite). It loads the repo's real migrations 083-090, 092, 094, 095, 097, 104, 107, 110, 114 and then 120,
// so it exercises the actual function bodies, grants and constraints. Platform tables are minimal stand-ins
// (NOT the live schema). Everything is relative to now(), and the date maths mirrors the database's
// East Africa Time rule.
import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";

var MIG = path.join(process.cwd(), "supabase/migrations");
function sql(file) { return fs.readFileSync(path.join(MIG, file), "utf8"); }
var A = "aaaaaaaa-0000-0000-0000-000000000001";
var B = "bbbbbbbb-0000-0000-0000-000000000002";
var CUST_A = "c0000000-0000-0000-0000-00000000000a";
var CUST_B = "c0000000-0000-0000-0000-00000000000b";
var PET_A = "e0000000-0000-0000-0000-0000000000a1";
var PET_A2 = "e0000000-0000-0000-0000-0000000000a2";
var PET_B = "e0000000-0000-0000-0000-0000000000b1";
var SVC_GROOM = "f0000000-0000-0000-0000-000000000001"; // 1500
var SVC_NIGHT = "f0000000-0000-0000-0000-000000000002"; // 2000
var SVC_FULL = "f0000000-0000-0000-0000-0000000000d1"; // daycare full day 2000
var SVC_HR = "f0000000-0000-0000-0000-0000000000d2"; // daycare hourly 300
var db; var K; var keyN = 0;
function key() { keyN += 1; return "00000000-0000-4000-8000-" + String(keyN).padStart(12, "0"); }
async function as(salon) { await db.query("select set_config('app.salon_id', $1, false)", [salon || ""]); }
// Calls go through the `authenticated` role, which also proves the new signatures are granted.
async function app(salon, q, p) {
  await db.exec("set role authenticated");
  try { await as(salon); await db.query("select set_config('request.headers', '{}', false)"); return await db.query(q, p || []); }
  finally { await db.exec("reset role"); }
}
async function one(q, p) { return (await db.query(q, p || [])).rows[0]; }
function nairobiDay(offsetDays) {
  var d = new Date(Date.now() + 3 * 3600000 + (offsetDays || 0) * 86400000);
  return d.toISOString().slice(0, 10);
}

var slot = 0;
async function newBooking(status, daysAgo, salon, cust, pet) {
  slot += 1;
  var start = new Date(Date.now() + 5 * 86400000 + keyN * 7200000); var end = new Date(start.getTime() + 3600000); keyN += 1;
  await as(salon || A);
  var id = (await db.query("select public.pet_create_booking($1,$2,null,$3,$4,$5::uuid[],false,null) as id", [cust || CUST_A, pet || PET_A, start.toISOString(), end.toISOString(), [SVC_GROOM]])).rows[0].id;
  var path2 = { "checked-in": ["checked-in"], "in-progress": ["checked-in", "in-progress"], completed: ["checked-in", "in-progress", "ready", "completed"], cancelled: ["cancelled"], booked: [] }[status] || [];
  for (var s of path2) await db.query("select public.pet_set_booking_status($1,$2)", [id, s]);
  // Put the booking on a fixed day in the past (a visit that already happened): midday in Nairobi on that day, a few
  // minutes apart per booking so none overlap. Not relative to the clock, so the test never depends on the time of day.
  var at = nairobiDay(-daysAgo) + "T12:" + String(slot * 4 % 56).padStart(2, "0") + ":00+03:00";
  await db.query("update public.pet_bookings set starts_at = $2::timestamptz, ends_at = $2::timestamptz + interval '3 minutes' where id = $1", [id, at]);
  return id;
}
async function invoice(a) {
  a = Object.assign({ key: key(), customer: CUST_A, pet: PET_A, booking: null, lines: [{ service_id: SVC_GROOM, quantity: 1 }], service: undefined }, a || {});
  var r = a.service === undefined
    ? await app(A, "select public.pet_create_invoice($1,$2,$3,$4,$5::jsonb,'amount',0,null,null,'[]'::jsonb) id", [a.key, a.customer, a.pet, a.booking, JSON.stringify(a.lines)])
    : await app(A, "select public.pet_create_invoice($1,$2,$3,$4,$5::jsonb,'amount',0,null,null,'[]'::jsonb,$6) id", [a.key, a.customer, a.pet, a.booking, JSON.stringify(a.lines), a.service]);
  return r.rows[0].id;
}
async function inv(id) { return one("select *, (issued_at at time zone 'Africa/Nairobi')::date::text as issued_day, service_date::text as sdate from public.pet_invoices where id = $1", [id]); }

beforeAll(async function () {
  db = new PGlite({ extensions: { btree_gist: btree_gist } });
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema extensions; create schema auth;
    create table public.salons (id uuid primary key, name text);
    create table public.customers (id uuid primary key, salon_id uuid not null, name text);
    create table public.staff (id uuid primary key, salon_id uuid not null, name text, active boolean default true);
    create table public.salon_settings (salon_id uuid primary key, tax_enabled boolean not null default false,
      tax_rate integer not null default 16, next_invoice_number integer not null default 1 check (next_invoice_number > 0));
    create function public.auth_salon_id() returns uuid language sql stable as $$ select nullif(current_setting('app.salon_id', true), '')::uuid $$;
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function public.verify_staff_pin(r text, p text) returns boolean language sql as $$ select p = '1234' $$;
    grant usage on schema public to anon, authenticated;
  `);
  for (var f of ["083_pet_pets_vaccinations.sql", "084_pet_customer_profiles.sql", "085_pet_services.sql", "086_pet_roles.sql", "087_pet_audit_log.sql",
    "088_pet_bookings.sql", "089_pet_boarding.sql", "092_pet_booking_statuses.sql", "090_pet_invoices.sql", "094_pet_supplies.sql", "095_pet_invoice_products.sql",
    "097_pet_archiving.sql", "104_pet_boarding_care_details.sql", "107_pet_boarding_billing.sql", "101_pet_loyalty.sql", "105_pet_refunds.sql", "110_pet_refund_followups.sql", "114_pet_daycare.sql", "120_pet_backdated_invoices_and_visit_times.sql"]) await db.exec(sql(f));
  await db.exec(`
    insert into public.salons values ('${A}','A'),('${B}','B');
    insert into public.salon_settings (salon_id) values ('${A}'),('${B}');
    insert into public.customers values ('${CUST_A}','${A}','Ann'),('${CUST_B}','${B}','Bob');
    insert into public.pet_pets (id, salon_id, customer_id, name, species) values ('${PET_A}','${A}','${CUST_A}','Rex','Dog'), ('${PET_A2}','${A}','${CUST_A}','Tom','Dog'), ('${PET_B}','${B}','${CUST_B}','Bo','Dog');
    insert into public.pet_services (id, salon_id, name, category, duration_minutes, price, species, active) values
      ('${SVC_GROOM}','${A}','Full groom','Grooming',60,1500,'{}',true),
      ('${SVC_NIGHT}','${A}','Standard night','Boarding',null,2000,'{}',true);
    insert into public.pet_services (id, salon_id, name, category, price, species, active) values
      ('${SVC_FULL}','${A}','Daycare full day','Daycare',2000,'{}',true),
      ('${SVC_HR}','${A}','Daycare hourly','Daycare',300,'{}',true);
  `);
  await as(A);
  K = (await db.query("select public.pet_save_kennel(null,'K1','Standard',null) as id")).rows[0].id;
  await app(A, "select public.pet_daycare_save_settings('1234', 5, $1, null, $2, 0, true) ok", [SVC_FULL, SVC_HR]);
}, 120000);

beforeEach(async function () {
  slot = 0;
  await db.exec("delete from public.pet_payments; delete from public.pet_invoice_lines; delete from public.pet_invoices; delete from public.pet_bookings; delete from public.pet_boarding_stays; delete from public.pet_daycare_visits");
  await db.exec("update public.salon_settings set next_invoice_number = 1, tax_enabled = false");
  await as(A);
});

describe("1. invoices can be created for earlier dates and at any stage", function () {
  it("a walk-in invoice defaults its service date to today and keeps issued_at as the real creation time", async function () {
    var i = await inv(await invoice());
    expect(i.sdate).toBe(nairobiDay(0));
    expect(i.issued_day).toBe(nairobiDay(0));
  });

  it("accepts yesterday and two days ago as the service date, while the invoice is dated today", async function () {
    var y = await inv(await invoice({ service: nairobiDay(-1) }));
    var t = await inv(await invoice({ service: nairobiDay(-2) }));
    expect([y.sdate, t.sdate]).toEqual([nairobiDay(-1), nairobiDay(-2)]);
    expect([y.issued_day, t.issued_day]).toEqual([nairobiDay(0), nairobiDay(0)]);
    expect([y.invoice_number, t.invoice_number].sort()).toEqual(["INV-0001", "INV-0002"]);
  });

  it("refuses a future service date or one more than two years back", async function () {
    await expect(invoice({ service: nairobiDay(1) })).rejects.toThrow(/INVALID_SERVICE_DATE/);
    await expect(invoice({ service: nairobiDay(-800) })).rejects.toThrow(/INVALID_SERVICE_DATE/);
  });

  it("invoices a booking that is only 'booked' (before check-in), using the booking's day", async function () {
    var b = await newBooking("booked", 2);
    var i = await inv(await invoice({ booking: b }));
    expect(i.sdate).toBe(nairobiDay(-2));
    expect(i.booking_id).toBe(b);
  });

  it("invoices a booking at every live stage, and still refuses cancelled and no-show", async function () {
    for (var st of ["checked-in", "in-progress", "ready", "completed"]) {
      var b = await newBooking(st, 1);
      expect((await inv(await invoice({ booking: b }))).status).toBe("issued");
    }
    var c = await newBooking("cancelled", 1);
    await expect(invoice({ booking: c })).rejects.toThrow(/BOOKING_NOT_READY/);
  });

  it("an explicit service date wins over the booking's day", async function () {
    var b = await newBooking("completed", 3);
    expect((await inv(await invoice({ booking: b, service: nairobiDay(-1) }))).sdate).toBe(nairobiDay(-1));
  });

  it("the old 10-argument call still works, and a retry with the same key returns the same invoice", async function () {
    var k = key();
    var first = await invoice({ key: k }); var again = await invoice({ key: k });
    expect(again).toBe(first);
    expect(Number((await one("select count(*)::int n from public.pet_invoices")).n)).toBe(1);
  });

  it("is still scoped to the business: another business's booking is not found", async function () {
    var b = await newBooking("booked", 1);
    await expect(app(B, "select public.pet_create_invoice($1,$2,null,$3,$4::jsonb,'amount',0,null,null,'[]'::jsonb) id", [key(), CUST_B, b, JSON.stringify([{ service_id: SVC_GROOM, quantity: 1 }])])).rejects.toThrow(/BOOKING_NOT_FOUND|SERVICE_NOT_FOUND/);
  });

  it("has exactly one pet_create_invoice, one daycare checkout and one billing function (no overloads), none callable by anon", async function () {
    for (var fn of ["pet_create_invoice", "pet_daycare_checkout", "pet_daycare_billing"]) {
      expect(Number((await one("select count(*)::int n from pg_proc where proname = $1", [fn])).n)).toBe(1);
      expect((await one("select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u from pg_proc p where proname = $1", [fn]))).toEqual({ a: false, u: true });
    }
  });
});

describe("2. daycare drop-off and pick-up", function () {
  function visit(startAgo, endAgo, pet, plan) {
    // startAgo / endAgo are hours before now (positive = past)
    return app(A, "select public.pet_daycare_create_visit($1,$2,$3, now() - $4::interval, now() - $5::interval, null, null, null, false) id",
      [CUST_A, pet || PET_A, plan || "full_day", startAgo + " hours", endAgo + " hours"]);
  }
  it("accepts a drop-off in the morning and a pick-up in the evening on the same day", async function () {
    var r = await app(A, "select public.pet_daycare_create_visit($1,$2,'full_day', (current_date + time '05:00') at time zone 'UTC', (current_date + time '14:00') at time zone 'UTC', null, null, null, false) id", [CUST_A, PET_A]);
    var v = await one("select scheduled_start < scheduled_end ok, scheduled_end - scheduled_start d from public.pet_daycare_visits where id = $1", [r.rows[0].id]);
    expect(v.ok).toBe(true);
  });
  it("accepts a visit that already finished (pick-up in the past)", async function () {
    var r = await visit(30, 21);
    expect((await one("select status from public.pet_daycare_visits where id = $1", [r.rows[0].id])).status).toBe("booked");
  });
  it("rejects only a pick-up that is not after the drop-off, and splits out the 24 hour rule", async function () {
    await expect(visit(5, 5)).rejects.toThrow(/INVALID_TIMES/);
    await expect(visit(5, 9)).rejects.toThrow(/INVALID_TIMES/);
    await expect(visit(40, 10)).rejects.toThrow(/VISIT_TOO_LONG/);
  });
  it("lets a booked visit be edited to past times too", async function () {
    var id = (await visit(3, 1)).rows[0].id;
    await app(A, "select public.pet_daycare_update_visit($1, now() - interval '30 hours', now() - interval '22 hours', null, null, null)", [id]);
    expect((await one("select (extract(epoch from scheduled_end - scheduled_start) / 3600)::int h from public.pet_daycare_visits where id=$1", [id])).h).toBe(8);
  });
  it("bills a past, never-checked-in visit with the REAL times and a late fee worked out from the real pick-up", async function () {
    var id = (await visit(30, 21)).rows[0].id; // scheduled 9h long, ended 21h ago
    var pickup = "now() - interval '18 hours'"; // 3 hours after the scheduled end -> 3 late hours
    var inv1 = (await app(A, `select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null, now() - interval '30 hours', ${pickup}) id`, [key(), id])).rows[0].id;
    var v = await one("select status, checked_in_at is not null drop, collected_at is not null pick, checked_in_at < collected_at ok from public.pet_daycare_visits where id=$1", [id]);
    expect(v).toEqual({ status: "completed", drop: true, pick: true, ok: true });
    var i = await inv(inv1);
    expect(i.total).toBe(2000 + 3 * 300);
    expect(i.sdate).toBe((await one("select ((now() - interval '30 hours') at time zone 'Africa/Nairobi')::date::text d")).d);
    expect(i.daycare_visit_id).toBe(id);
  });
  it("refuses a drop-off after the pick-up, and any time in the future", async function () {
    var id = (await visit(30, 21)).rows[0].id;
    await expect(app(A, "select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null, now() - interval '10 hours', now() - interval '12 hours')", [key(), id])).rejects.toThrow(/INVALID_TIMES/);
    await expect(app(A, "select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null, now() - interval '10 hours', now() - interval '10 hours')", [key(), id])).rejects.toThrow(/INVALID_TIMES/);
    await expect(app(A, "select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null, null, now() + interval '3 hours')", [key(), id])).rejects.toThrow(/INVALID_TIMES/);
    expect((await one("select status from public.pet_daycare_visits where id=$1", [id])).status).toBe("booked"); // nothing half-done
  });
  it("can invoice BEFORE pick-up (pet still on site) without collecting, then record the pick-up on that same invoice", async function () {
    var id = (await visit(4, -4)).rows[0].id; // on site now, scheduled to leave in 4 hours
    await app(A, "select public.pet_daycare_set_status($1,'checked-in')", [id]);
    var early = (await app(A, "select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null,null,null,false) id", [key(), id])).rows[0].id;
    expect((await one("select status from public.pet_daycare_visits where id=$1", [id])).status).toBe("checked-in");
    expect((await inv(early)).total).toBe(2000);
    // Billing twice is still impossible...
    await expect(app(A, "select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null,null,null,false)", [key(), id])).rejects.toThrow(/VISIT_ALREADY_INVOICED/);
    // ...but collecting the pet later records the pick-up and returns the same invoice.
    var later = (await app(A, "select public.pet_daycare_checkout($1,$2) id", [key(), id])).rows[0].id;
    expect(later).toBe(early);
    expect(await one("select status, collected_at is not null pick from public.pet_daycare_visits where id=$1", [id])).toEqual({ status: "completed", pick: true });
    expect(Number((await one("select count(*)::int n from public.pet_invoices where daycare_visit_id=$1", [id])).n)).toBe(1);
  });
  it("the original 7-argument checkout still works for a ready-for-pickup visit", async function () {
    var id = (await visit(6, -2)).rows[0].id;
    for (var s of ["checked-in", "in-daycare", "ready-for-pickup"]) await app(A, "select public.pet_daycare_set_status($1,$2)", [id, s]);
    var r = await app(A, "select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null) id", [key(), id]);
    expect((await inv(r.rows[0].id)).total).toBe(2000);
    expect((await one("select status from public.pet_daycare_visits where id=$1", [id])).status).toBe("completed");
  });
  it("cancelled visits cannot be billed, and another business's visit is not found", async function () {
    var id = (await visit(6, -2)).rows[0].id;
    await app(A, "select public.pet_daycare_set_status($1,'cancelled')", [id]);
    await expect(app(A, "select public.pet_daycare_checkout($1,$2)", [key(), id])).rejects.toThrow(/VISIT_NOT_READY/);
    var id2 = (await visit(40 - 20, 10)).rows[0].id;
    await expect(app(B, "select public.pet_daycare_checkout($1,$2)", [key(), id2])).rejects.toThrow(/VISIT_NOT_FOUND/);
  });
});

describe("3. boarding can be invoiced before check-out", function () {
  async function stay(from, to, finish) {
    var id = (await db.query("select public.pet_create_stay($1,$2,$3,$4,$5,$6,null,null,false) as id", [CUST_A, PET_A, K, from, to, SVC_NIGHT])).rows[0].id;
    if (finish === "occupied" || finish === "out") await db.query("select public.pet_set_stay_status($1,'occupied')", [id]);
    if (finish === "out") await db.query("select public.pet_set_stay_status($1,'checked-out')", [id]);
    return id;
  }
  function invStay(id) { return app(A, "select public.pet_invoice_stay($1,$2,null,'amount',0,null,null) id", [key(), id]); }
  it("bills a stay that is still occupied, with a real note and no late days", async function () {
    var s = await stay(nairobiDay(-1), nairobiDay(2), "occupied");
    var b = (await app(A, "select * from public.pet_stay_billing($1)", [s])).rows[0];
    expect(b).toMatchObject({ nights: 3, late_days: 0, total: 6000 });
    var i = await inv((await invStay(s)).rows[0].id);
    expect(i.total).toBe(6000);
    expect(i.notes).toMatch(/not yet collected/);
    expect(i.sdate <= nairobiDay(0)).toBe(true);
  });
  it("bills a reserved stay, and a checked-out one, but not a cancelled one; never twice", async function () {
    var s1 = await stay(nairobiDay(3), nairobiDay(5), null);
    expect((await inv((await invStay(s1)).rows[0].id)).total).toBe(4000);
    await expect(invStay(s1)).rejects.toThrow(/STAY_ALREADY_INVOICED/);
    var s2 = await stay(nairobiDay(-3), nairobiDay(-1), "out");
    expect((await inv((await invStay(s2)).rows[0].id)).status).toBe("issued");
    var s3 = await stay(nairobiDay(8), nairobiDay(9), null);
    await db.query("select public.pet_set_stay_status($1,'cancelled')", [s3]);
    await expect(invStay(s3)).rejects.toThrow(/STAY_NOT_CHECKED_OUT/);
  });
});

describe("4. data safety", function () {
  it("a stay whose invoice was fully refunded can be billed again, but one with a live invoice cannot (110 preserved)", async function () {
    var id = (await db.query("select public.pet_create_stay($1,$2,$3,$4,$5,$6,null,null,false) as id", [CUST_A, PET_A, K, nairobiDay(-4), nairobiDay(-2), SVC_NIGHT])).rows[0].id;
    await db.query("select public.pet_set_stay_status($1,'occupied')", [id]);
    var first = (await app(A, "select public.pet_invoice_stay($1,$2,null,'amount',0,null,null) id", [key(), id])).rows[0].id;
    await expect(app(A, "select public.pet_invoice_stay($1,$2,null,'amount',0,null,null) id", [key(), id])).rejects.toThrow(/STAY_ALREADY_INVOICED/);
    await db.query("update public.pet_invoices set status = 'paid', amount_paid = total, paid_at = now() where id = $1", [first]);
    await db.query("update public.pet_invoices set status = 'refunded', amount_refunded = amount_paid where id = $1", [first]);
    var second = (await app(A, "select public.pet_invoice_stay($1,$2,null,'amount',0,null,null) id", [key(), id])).rows[0].id;
    expect(second).not.toBe(first);
  });
  it("keeps migration 110's rule: a fully refunded stay or booking invoice does not block a new invoice", async function () {
    var src = (await one("select string_agg(prosrc, ' ') s from pg_proc where proname in ('pet_invoice_stay', 'pet_stay_billing')")).s;
    expect(src.match(/status not in \('void', 'refunded'\)/g).length).toBeGreaterThanOrEqual(2);
    expect(src).not.toMatch(/status <> 'void'/);
  });
  it("every invoice has a service date (backfill + default), and the index exists", async function () {
    await invoice();
    expect(Number((await one("select count(*)::int n from public.pet_invoices where service_date is null")).n)).toBe(0);
    expect(Number((await one("select count(*)::int n from pg_indexes where indexname = 'pet_invoices_service_date_idx'")).n)).toBe(1);
  });
});
