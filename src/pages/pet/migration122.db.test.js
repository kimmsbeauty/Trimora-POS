// @vitest-environment node
//
// Behavioural test of migration 122 (invoice editing and extra services on stays / daycare visits) against a REAL
// Postgres engine (PGlite), loading the repo's real migrations 083-090, 092, 094, 095, 097, 101, 104-107, 110, 114, 120
// and then 122. Platform tables are minimal stand-ins (NOT the live schema).
import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";

var MIG = path.join(process.cwd(), "supabase/migrations");
function sql(file) { return fs.readFileSync(path.join(MIG, file), "utf8"); }
var A = "aaaaaaaa-0000-0000-0000-000000000001";
var B = "bbbbbbbb-0000-0000-0000-000000000002";
var CUST = "c0000000-0000-0000-0000-00000000000a";
var CUST_B = "c0000000-0000-0000-0000-00000000000b";
var DOG = "e0000000-0000-0000-0000-0000000000a1";
var CAT = "e0000000-0000-0000-0000-0000000000a2";
var DOG_B = "e0000000-0000-0000-0000-0000000000b1";
var S_GROOM = "f0000000-0000-0000-0000-000000000001"; // Grooming 1500
var S_NAIL = "f0000000-0000-0000-0000-000000000003"; // Add-on 300
var S_DOGONLY = "f0000000-0000-0000-0000-000000000004"; // Grooming 800, dogs only
var S_BOARD = "f0000000-0000-0000-0000-000000000002"; // Boarding 1500
var S_FULL = "f0000000-0000-0000-0000-0000000000d1"; // Daycare full day 2000
var S_HR = "f0000000-0000-0000-0000-0000000000d2"; // Daycare hourly 300
var S_OFF = "f0000000-0000-0000-0000-0000000000f0"; // inactive add-on
var S_B = "f0000000-0000-0000-0000-0000000000b0"; // other business's add-on
var ITEM = "10000000-0000-0000-0000-000000000001"; // retail 500, stock 10
var db; var K; var n = 0;
function key() { n += 1; return "00000000-0000-4000-8000-" + String(n).padStart(12, "0"); }
function day(off) { return new Date(Date.now() + 3 * 3600000 + off * 86400000).toISOString().slice(0, 10); }
async function app(salon, q, p) {
  await db.exec("set role authenticated");
  try { await db.query("select set_config('app.salon_id', $1, false)", [salon || ""]); await db.query("select set_config('request.headers', '{}', false)"); return await db.query(q, p || []); }
  finally { await db.exec("reset role"); await db.query("select set_config('app.salon_id', $1, false)", [A]); }
}
async function one(q, p) { return (await db.query(q, p || [])).rows[0]; }
async function inv(id) { return one("select * from public.pet_invoices where id=$1", [id]); }
async function lines(id) { return (await db.query("select * from public.pet_invoice_lines where invoice_id=$1 order by created_at, id", [id])).rows; }
async function stock() { return Number((await one("select quantity_on_hand q from public.pet_items where id=$1", [ITEM])).q); }

async function newStay(from, to, status) {
  var id = (await db.query("select public.pet_create_stay($1,$2,$3,$4,$5,$6,null,null,false) as id", [CUST, DOG, K, from || day(-2), to || day(0), S_BOARD])).rows[0].id;
  await db.query("select set_config('app.salon_id', $1, false)", [A]);
  if (status === "occupied" || status === "out") await db.query("select public.pet_set_stay_status($1,'occupied')", [id]);
  if (status === "out") await db.query("select public.pet_set_stay_status($1,'checked-out')", [id]);
  return id;
}
function extra(type, id, svc, qty, on, note) { return app(A, "select public.pet_add_visit_extra($1,$2,$3,$4,$5,$6) id", [type, id, svc, qty === undefined ? 1 : qty, on || null, note || null]).then(function (r) { return r.rows[0].id; }); }
function invoiceStay(id, disc) { return app(A, "select public.pet_invoice_stay($1,$2,null,'amount',$3,null,null) id", [key(), id, disc || 0]).then(function (r) { return r.rows[0].id; }); }
function walkIn(lineList, pay) {
  return app(A, "select public.pet_create_invoice($1,$2,$3,null,$4::jsonb,'amount',0,null,null,$5::jsonb) id", [key(), CUST, DOG, JSON.stringify(lineList), JSON.stringify(pay || [])]).then(function (r) { return r.rows[0].id; });
}
function edit(id, lineList, o) {
  o = o || {};
  return app(o.salon || A, "select public.pet_edit_invoice($1,$2::jsonb,$3,$4,$5,$6,$7,$8) id",
    [id, JSON.stringify(lineList), o.dtype || "amount", o.dval === undefined ? 0 : o.dval, o.due || null, o.notes || null, o.sdate || null, o.reason === undefined ? "Correction" : o.reason]).then(function (r) { return r.rows[0].id; });
}
async function markPaid(id) { await db.query("update public.pet_invoices set status='paid', amount_paid=total, paid_at=now() where id=$1", [id]); }

beforeAll(async function () {
  db = new PGlite({ extensions: { btree_gist: btree_gist } });
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create schema extensions; create schema auth;
    create table public.salons (id uuid primary key, name text);
    create table public.customers (id uuid primary key, salon_id uuid not null, name text);
    create table public.staff (id uuid primary key, salon_id uuid not null, name text, active boolean default true);
    create table public.salon_settings (salon_id uuid primary key, tax_enabled boolean not null default false, tax_rate integer not null default 16, next_invoice_number integer not null default 1 check (next_invoice_number > 0));
    create table public.salon_mpesa_payments (id uuid primary key default gen_random_uuid(), salon_id uuid, pet_invoice_id uuid, status text);
    create function public.auth_salon_id() returns uuid language sql stable as $$ select nullif(current_setting('app.salon_id', true), '')::uuid $$;
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function public.verify_staff_pin(r text, p text) returns boolean language sql as $$ select p = '1234' $$;
    grant usage on schema public to anon, authenticated;
  `);
  for (var f of ["083_pet_pets_vaccinations.sql", "084_pet_customer_profiles.sql", "085_pet_services.sql", "086_pet_roles.sql", "087_pet_audit_log.sql",
    "088_pet_bookings.sql", "089_pet_boarding.sql", "092_pet_booking_statuses.sql", "090_pet_invoices.sql", "094_pet_supplies.sql", "095_pet_invoice_products.sql",
    "097_pet_archiving.sql", "104_pet_boarding_care_details.sql", "106_pet_species_guard.sql", "107_pet_boarding_billing.sql", "101_pet_loyalty.sql", "105_pet_refunds.sql",
    "110_pet_refund_followups.sql", "114_pet_daycare.sql", "120_pet_backdated_invoices_and_visit_times.sql", "122_pet_invoice_edit_and_visit_extras.sql"]) await db.exec(sql(f));
  await db.exec(`
    insert into public.salons values ('${A}','A'),('${B}','B');
    insert into public.salon_settings (salon_id) values ('${A}'),('${B}');
    insert into public.customers values ('${CUST}','${A}','Ann'),('${CUST_B}','${B}','Bob');
    insert into public.pet_pets (id, salon_id, customer_id, name, species) values ('${DOG}','${A}','${CUST}','Rex','Dog'),('${CAT}','${A}','${CUST}','Tom','Cat'),('${DOG_B}','${B}','${CUST_B}','Bo','Dog');
    insert into public.pet_services (id, salon_id, name, category, duration_minutes, price, species, active) values
      ('${S_GROOM}','${A}','Full groom','Grooming',60,1500,'{}',true),
      ('${S_NAIL}','${A}','Nail clipping','Add-on',15,300,'{}',true),
      ('${S_DOGONLY}','${A}','Dog spa','Grooming',30,800,'{Dog}',true),
      ('${S_OFF}','${A}','Old add-on','Add-on',15,100,'{}',false),
      ('${S_B}','${B}','Their add-on','Add-on',15,100,'{}',true);
    insert into public.pet_services (id, salon_id, name, category, price, species, active) values
      ('${S_BOARD}','${A}','Full Board','Boarding',1500,'{}',true),
      ('${S_FULL}','${A}','Daycare full day','Daycare',2000,'{}',true),
      ('${S_HR}','${A}','Daycare hourly','Daycare',300,'{}',true);
    insert into public.pet_items (id, salon_id, kind, name, price, quantity_on_hand, active) values ('${ITEM}','${A}','retail','Shampoo',500,10,true);
  `);
  await db.query("select set_config('app.salon_id', $1, false)", [A]);
  K = (await db.query("select public.pet_save_kennel(null,'House 1','Standard',null) as id")).rows[0].id;
  await app(A, "select public.pet_daycare_save_settings('1234', 5, $1, null, $2, 0, true) ok", [S_FULL, S_HR]);
}, 120000);

beforeEach(async function () {
  await db.exec("delete from public.pet_invoice_edits; delete from public.pet_visit_extras; delete from public.pet_payments; delete from public.pet_invoice_lines; delete from public.pet_invoices; delete from public.pet_boarding_stays; delete from public.pet_daycare_visits");
  await db.exec(`update public.salon_settings set next_invoice_number = 1, tax_enabled = false; update public.pet_items set quantity_on_hand = 10`);
  await db.query("select set_config('app.salon_id', $1, false)", [A]);
});

// Fails with a readable label when something that should be refused is accepted.
async function refused(label, promise, re) {
  try { await promise; } catch (e) { expect(String(e && e.message)).toMatch(re); return; }
  throw new Error("NOT REFUSED: " + label);
}

describe("extra services on a boarding stay", function () {
  it("an extra added before invoicing is billed with the stay, at the price it had, and linked to its line", async function () {
    var s = await newStay(day(-2), day(0), "out");               // 2 nights x 1500 = 3000
    await extra("stay", s, S_GROOM, 1);                              // 1500
    await extra("stay", s, S_NAIL, 2);                               // 600
    var i = await inv(await invoiceStay(s));
    expect(Number(i.total)).toBe(3000 + 1500 + 600);
    var ls = await lines(i.id);
    expect(ls.map(function (l) { return l.description; }).sort()).toEqual(["Full Board", "Full groom", "Nail clipping"]);
    expect(Number((await one("select count(*)::int c from public.pet_visit_extras where invoice_line_id is not null")).c)).toBe(2);
    // a later price change does not touch the bill
    await db.query("update public.pet_services set price = 9999 where id = $1", [S_GROOM]);
    expect(Number((await inv(i.id)).total)).toBe(5100);
    await db.query("update public.pet_services set price = 1500 where id = $1", [S_GROOM]);
  });

  it("the discount applies to the whole bill including extras", async function () {
    var s = await newStay(day(-2), day(0), "out");
    await extra("stay", s, S_GROOM, 1);
    var i = await inv(await invoiceStay(s, 500));
    expect([Number(i.subtotal), Number(i.discount_amount), Number(i.total)]).toEqual([4500, 500, 4000]);
  });

  it("an extra added AFTER the stay was invoiced lands on that invoice at once (issued and part-paid)", async function () {
    var s = await newStay(day(-2), day(0), "out");
    var id = await invoiceStay(s);
    await extra("stay", s, S_NAIL, 1);
    var i = await inv(id);
    expect([i.status, Number(i.total), (await lines(id)).length]).toEqual(["issued", 3300, 2]);
    await db.query("insert into public.pet_payments (salon_id, invoice_id, method, amount) values ($1,$2,'cash',1000)", [A, id]);
    await db.query("update public.pet_invoices set status='partial', amount_paid=1000 where id=$1", [id]);
    await extra("stay", s, S_GROOM, 1);
    var p = await inv(id);
    expect([p.status, Number(p.total), Number(p.amount_paid)]).toEqual(["partial", 4800, 1000]);
  });

  it("an extra added after the invoice was fully PAID stays unbilled, and can be billed on its own, once", async function () {
    var s = await newStay(day(-2), day(0), "out");
    var main = await invoiceStay(s); await markPaid(main);
    await extra("stay", s, S_GROOM, 1);
    expect(Number((await inv(main)).total)).toBe(3000);                    // main invoice untouched
    expect(Number((await one("select count(*)::int c from public.pet_visit_extras where invoice_line_id is null")).c)).toBe(1);
    var k = key();
    var extraInv = (await app(A, "select public.pet_invoice_unbilled_extras($1,'stay',$2) id", [k, s])).rows[0].id;
    var again = (await app(A, "select public.pet_invoice_unbilled_extras($1,'stay',$2) id", [k, s])).rows[0].id;
    expect(again).toBe(extraInv);
    var e = await inv(extraInv);
    expect([Number(e.total), e.stay_id, e.notes]).toEqual([1500, null, "Extra services"]);
    await expect(app(A, "select public.pet_invoice_unbilled_extras($1,'stay',$2)", [key(), s])).rejects.toThrow(/NOTHING_TO_BILL/);
  });

  it("refuses to bill extras separately while the main invoice is still open (they belong on it)", async function () {
    var s = await newStay(day(-2), day(0), "out");
    await extra("stay", s, S_GROOM, 1);
    await invoiceStay(s);
    await db.query("update public.pet_visit_extras set invoice_line_id = null");   // force an unbilled extra next to an open invoice
    await expect(app(A, "select public.pet_invoice_unbilled_extras($1,'stay',$2)", [key(), s])).rejects.toThrow(/EXTRAS_BILL_WITH_MAIN/);
  });

  it("removing an extra: unbilled is simply removed; on an open invoice the line goes and the invoice is re-totalled; on a paid one it is refused", async function () {
    var s = await newStay(day(-2), day(0), "out");
    var x1 = await extra("stay", s, S_GROOM, 1);
    await app(A, "select public.pet_remove_visit_extra($1)", [x1]);
    expect(Number((await one("select count(*)::int c from public.pet_visit_extras")).c)).toBe(0);

    var x2 = await extra("stay", s, S_NAIL, 1);
    var id = await invoiceStay(s);
    expect(Number((await inv(id)).total)).toBe(3300);
    await app(A, "select public.pet_remove_visit_extra($1)", [x2]);
    expect([Number((await inv(id)).total), (await lines(id)).length]).toEqual([3000, 1]);

    var x3 = await extra("stay", s, S_NAIL, 1);
    await markPaid(id);                                                    // (test shortcut: the extra above was added while open)
    await db.query("update public.pet_invoices set total = 3300, subtotal = 3300 where id = $1", [id]);
    await expect(app(A, "select public.pet_remove_visit_extra($1)", [x3])).rejects.toThrow(/EXTRA_BILLED_PAID/);
  });

  it("a voided invoice frees its extras, so they are billed again on the replacement invoice", async function () {
    var s = await newStay(day(-2), day(0), "out");
    await extra("stay", s, S_GROOM, 1);
    var first = await invoiceStay(s);
    await app(A, "select public.pet_void_invoice($1,'wrong rate')", [first]);
    var second = await inv(await invoiceStay(s));
    expect(Number(second.total)).toBe(4500);
    expect((await lines(second.id)).map(function (l) { return l.description; })).toContain("Full groom");
  });

  it("only Grooming and Add-on services can be added, and only active ones for this business that suit the pet", async function () {
    var s = await newStay(day(-2), day(0), "out");
    await expect(extra("stay", s, S_BOARD, 1)).rejects.toThrow(/SERVICE_NOT_FOUND/);     // boarding rate is the stay itself
    await expect(extra("stay", s, S_FULL, 1)).rejects.toThrow(/SERVICE_NOT_FOUND/);      // daycare rate likewise
    await expect(extra("stay", s, S_OFF, 1)).rejects.toThrow(/SERVICE_NOT_FOUND/);       // inactive
    await expect(extra("stay", s, S_B, 1)).rejects.toThrow(/SERVICE_NOT_FOUND/);         // another business's
    var catStay = (await db.query("select public.pet_create_stay($1,$2,$3,$4,$5,$6,null,null,false) as id", [CUST, CAT, K, day(10), day(12), S_BOARD])).rows[0].id;
    await expect(extra("stay", catStay, S_DOGONLY, 1)).rejects.toThrow(/SERVICE_SPECIES_MISMATCH/);
    expect(await extra("stay", s, S_DOGONLY, 1)).toBeTruthy();                            // a dog can have it
  });

  it("checks quantity, date, note, source and tenant", async function () {
    var s = await newStay(day(-2), day(0), "out");
    await refused("case 6", extra("stay", s, S_NAIL, 0), /INVALID_LINES/);
    await refused("case 7", extra("stay", s, S_NAIL, 101), /INVALID_LINES/);
    await refused("case 8", extra("stay", s, S_NAIL, 1, day(2)), /INVALID_SERVICE_DATE/);
    await refused("case 9", extra("stay", s, S_NAIL, 1, null, "x".repeat(201)), /INVALID_NOTES/);
    await refused("case 10", extra("stay", "00000000-0000-0000-0000-000000000099", S_NAIL, 1), /STAY_NOT_FOUND/);
    await refused("case 11", app(A, "select public.pet_add_visit_extra('nope',$1,$2,1,null,null)", [s, S_NAIL]), /INVALID_LINES/);
    await refused("case 12", app(B, "select public.pet_add_visit_extra('stay',$1,$2,1,null,null)", [s, S_B]), /STAY_NOT_FOUND/);
    var cancelled = (await db.query("select public.pet_create_stay($1,$2,$3,$4,$5,$6,null,null,false) as id", [CUST, DOG, K, day(20), day(22), S_BOARD])).rows[0].id;
    await db.query("select public.pet_set_stay_status($1,'cancelled')", [cancelled]);
    await refused("case 13", extra("stay", cancelled, S_NAIL, 1), /EXTRA_SOURCE_CLOSED/);
    var past = await extra("stay", s, S_NAIL, 1, day(-2), "Done at the front desk");
    expect((await one("select performed_on::text d, note from public.pet_visit_extras where id=$1", [past]))).toEqual({ d: day(-2), note: "Done at the front desk" });
  });
});

describe("extra services on a daycare visit", function () {
  async function visit() {
    var r = await app(A, "select public.pet_daycare_create_visit($1,$2,'full_day', now() - interval '30 hours', now() - interval '21 hours', null, null, null, false) id", [CUST, DOG]);
    return r.rows[0].id;
  }
  it("extras are billed with the visit at checkout, and then it is complete", async function () {
    var v = await visit();
    await extra("daycare", v, S_GROOM, 1); await extra("daycare", v, S_NAIL, 1);
    var id = (await app(A, "select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null, now() - interval '30 hours', now() - interval '21 hours') id", [key(), v])).rows[0].id;
    var i = await inv(id);
    expect([Number(i.total), i.daycare_visit_id]).toEqual([2000 + 1500 + 300, v]);
    expect((await lines(id)).map(function (l) { return l.description; }).sort()).toEqual(["Daycare full day", "Full groom", "Nail clipping"]);
    expect((await one("select status from public.pet_daycare_visits where id=$1", [v])).status).toBe("completed");
  });
  it("an extra added to a visit that is already invoiced (pet still on site) is added to that invoice", async function () {
    var v = (await app(A, "select public.pet_daycare_create_visit($1,$2,'full_day', now() - interval '2 hours', now() + interval '6 hours', null, null, null, true) id", [CUST, DOG])).rows[0].id;
    var id = (await app(A, "select public.pet_daycare_checkout($1,$2,null,'amount',0,null,null,null,null,false) id", [key(), v])).rows[0].id;
    expect(Number((await inv(id)).total)).toBe(2000);
    await extra("daycare", v, S_NAIL, 1);
    expect(Number((await inv(id)).total)).toBe(2300);
    // collecting the pet later records the pick-up and does not bill again
    var later = (await app(A, "select public.pet_daycare_checkout($1,$2) id", [key(), v])).rows[0].id;
    expect(later).toBe(id);
    expect(Number((await one("select count(*)::int c from public.pet_invoices")).c)).toBe(1);
  });
  it("a cancelled or no-show visit takes no extras; another business cannot touch a visit", async function () {
    var v = await visit();
    await app(A, "select public.pet_daycare_set_status($1,'cancelled')", [v]);
    await expect(extra("daycare", v, S_NAIL, 1)).rejects.toThrow(/EXTRA_SOURCE_CLOSED/);
    var v2 = await visit();
    await expect(app(B, "select public.pet_add_visit_extra('daycare',$1,$2,1,null,null)", [v2, S_B])).rejects.toThrow(/VISIT_NOT_FOUND/);
  });
});

describe("editing an invoice", function () {
  it("changes a quantity, adds a service and removes another; kept lines keep their price, new lines use today's price", async function () {
    var id = await walkIn([{ service_id: S_GROOM, quantity: 1 }, { service_id: S_NAIL, quantity: 1 }]);   // 1800
    await db.query("update public.pet_services set price = 400 where id = $1", [S_NAIL]);               // price rises later
    var ls = await lines(id);
    var groom = ls.filter(function (l) { return l.description === "Full groom"; })[0];
    var nailLine = ls.filter(function (l) { return l.description === "Nail clipping"; })[0];
    await edit(id, [{ line_id: groom.id, quantity: 2 }, { service_id: S_DOGONLY, quantity: 1 }]);          // nail removed
    var i = await inv(id);
    expect(Number(i.total)).toBe(3000 + 800);
    var after = await lines(id);
    expect(after.map(function (l) { return l.description + ":" + l.quantity + "@" + l.unit_price; }).sort()).toEqual(["Dog spa:1@800", "Full groom:2@1500"]);
    expect(after.some(function (l) { return l.id === nailLine.id; })).toBe(false);
    await db.query("update public.pet_services set price = 300 where id = $1", [S_NAIL]);
  });

  it("keeps an old line's price even when the catalogue price changed", async function () {
    var id = await walkIn([{ service_id: S_GROOM, quantity: 1 }]);
    await db.query("update public.pet_services set price = 2500 where id = $1", [S_GROOM]);
    var l = (await lines(id))[0];
    await edit(id, [{ line_id: l.id, quantity: 3 }]);
    expect(Number((await inv(id)).total)).toBe(4500);        // 3 x the original 1500, not 3 x 2500
    await db.query("update public.pet_services set price = 1500 where id = $1", [S_GROOM]);
  });

  it("recalculates a percent or amount discount, due date, notes and service date", async function () {
    var id = await walkIn([{ service_id: S_GROOM, quantity: 2 }]);                                       // 3000
    var l = (await lines(id))[0];
    await edit(id, [{ line_id: l.id, quantity: 2 }], { dtype: "percent", dval: 10, due: day(7), notes: "  Corrected  ", sdate: day(-1) });
    var i = await one("select discount_amount, total, due_date::text due, notes, service_date::text sd from public.pet_invoices where id=$1", [id]);
    expect([Number(i.discount_amount), Number(i.total), i.due, i.notes, i.sd]).toEqual([300, 2700, day(7), "Corrected", day(-1)]);
    await expect(edit(id, [{ line_id: l.id, quantity: 2 }], { dtype: "amount", dval: 99999 })).rejects.toThrow(/INVALID_DISCOUNT/);
    await expect(edit(id, [{ line_id: l.id, quantity: 2 }], { sdate: day(3) })).rejects.toThrow(/INVALID_SERVICE_DATE/);
  });

  it("a part-paid invoice can grow, can shrink to what was paid (then it is paid), but never below", async function () {
    var id = await walkIn([{ service_id: S_GROOM, quantity: 2 }], [{ method: "cash", amount: 1000 }]);     // 3000, 1000 paid
    expect((await inv(id)).status).toBe("partial");
    var l = (await lines(id))[0];
    await edit(id, [{ line_id: l.id, quantity: 3 }]);
    expect([(await inv(id)).status, Number((await inv(id)).total)]).toEqual(["partial", 4500]);
    await edit(id, [{ service_id: S_NAIL, quantity: 1 }, { line_id: l.id, quantity: 1 }], { dval: 800 });  // 1800 - 800 = 1000 = paid
    var p = await inv(id);
    expect([p.status, Number(p.total), Number(p.amount_paid)]).toEqual(["paid", 1000, 1000]);
    expect(p.paid_at).not.toBeNull();
  });

  it("refuses a total below what was already paid", async function () {
    var id = await walkIn([{ service_id: S_GROOM, quantity: 2 }], [{ method: "cash", amount: 2000 }]);
    var l = (await lines(id))[0];
    await expect(edit(id, [{ line_id: l.id, quantity: 1 }])).rejects.toThrow(/EDIT_BELOW_PAID/);
    expect(Number((await inv(id)).total)).toBe(3000);                                                     // nothing half-applied
    expect((await lines(id)).length).toBe(1);
  });

  it("will not edit a fully paid, void or refunded invoice", async function () {
    var paid = await walkIn([{ service_id: S_GROOM, quantity: 1 }], [{ method: "cash", amount: 1500 }]);
    var l = (await lines(paid))[0];
    await expect(edit(paid, [{ line_id: l.id, quantity: 2 }])).rejects.toThrow(/INVOICE_PAID_NOT_EDITABLE/);
    var open = await walkIn([{ service_id: S_GROOM, quantity: 1 }]);
    await app(A, "select public.pet_void_invoice($1,'oops')", [open]);
    var l2 = (await lines(open))[0];
    await expect(edit(open, [{ line_id: l2.id, quantity: 2 }])).rejects.toThrow(/INVOICE_NOT_EDITABLE/);
  });

  it("product lines move stock: more takes more out, fewer and removal put it back, one ledger row each", async function () {
    var id = await walkIn([{ item_id: ITEM, quantity: 2 }, { service_id: S_GROOM, quantity: 1 }]);       // stock 10 -> 8
    expect(await stock()).toBe(8);
    var ls = await lines(id); var shampoo = ls.filter(function (l) { return l.item_id; })[0]; var groom = ls.filter(function (l) { return !l.item_id; })[0];
    await edit(id, [{ line_id: shampoo.id, quantity: 5 }, { line_id: groom.id, quantity: 1 }]);          // +3 out
    expect(await stock()).toBe(5);
    await edit(id, [{ line_id: shampoo.id, quantity: 1 }, { line_id: groom.id, quantity: 1 }]);          // 4 back
    expect(await stock()).toBe(9);
    await edit(id, [{ line_id: groom.id, quantity: 1 }]);                                                  // shampoo removed: 1 back
    expect(await stock()).toBe(10);
    await edit(id, [{ line_id: groom.id, quantity: 1 }, { item_id: ITEM, quantity: 4 }]);                  // new product line
    expect(await stock()).toBe(6);
    var reasons = (await db.query("select reason, change_qty from public.pet_stock_movements where item_id=$1 and reference_id=$2 order by created_at, id", [ITEM, id])).rows.map(function (r) { return r.reason + ":" + r.change_qty; });
    expect(reasons).toEqual(["sale:-2", "sale:-3", "sale_void:4", "sale_void:1", "sale:-4"]);
  });

  it("refuses to take more stock than there is, and then changes nothing", async function () {
    var id = await walkIn([{ item_id: ITEM, quantity: 2 }]);
    var l = (await lines(id))[0];
    await expect(edit(id, [{ line_id: l.id, quantity: 50 }])).rejects.toThrow(/INSUFFICIENT_STOCK/);
    expect(await stock()).toBe(8);
    expect(Number((await lines(id))[0].quantity)).toBe(2);
  });

  it("VAT uses the rate the invoice was made with, even if VAT is later switched on or off", async function () {
    await db.query("update public.salon_settings set tax_enabled = true, tax_rate = 16 where salon_id = $1", [A]);
    var taxed = await walkIn([{ service_id: S_GROOM, quantity: 1 }]);
    await db.query("update public.salon_settings set tax_enabled = false where salon_id = $1", [A]);
    var plain = await walkIn([{ service_id: S_GROOM, quantity: 1 }]);
    await db.query("update public.salon_settings set tax_enabled = true, tax_rate = 5 where salon_id = $1", [A]);
    var l1 = (await lines(taxed))[0]; var l2 = (await lines(plain))[0];
    await edit(taxed, [{ line_id: l1.id, quantity: 2 }]);
    await edit(plain, [{ line_id: l2.id, quantity: 2 }]);
    var t = await inv(taxed); var p = await inv(plain);
    expect([Number(t.total), Number(t.tax_amount), t.tax_enabled]).toEqual([3000, 3000 - Math.round(3000 / 1.16), true]);
    expect([Number(p.total), Number(p.tax_amount), p.tax_enabled]).toEqual([3000, 0, false]);
  });

  it("needs a reason and writes a before / after history row", async function () {
    var id = await walkIn([{ service_id: S_GROOM, quantity: 1 }]);
    var l = (await lines(id))[0];
    await expect(edit(id, [{ line_id: l.id, quantity: 2 }], { reason: "  " })).rejects.toThrow(/REASON_REQUIRED/);
    await expect(edit(id, [{ line_id: l.id, quantity: 2 }], { reason: null })).rejects.toThrow(/REASON_REQUIRED/);
    await edit(id, [{ line_id: l.id, quantity: 2 }, { service_id: S_NAIL, quantity: 1 }], { reason: "Forgot the nail clip" });
    var h = await one("select reason, before_total, after_total, jsonb_array_length(before_lines) b, jsonb_array_length(after_lines) a from public.pet_invoice_edits where invoice_id=$1", [id]);
    expect(h).toEqual({ reason: "Forgot the nail clip", before_total: 1500, after_total: 3300, b: 1, a: 2 });
  });

  it("rejects malformed edits and refuses another business's lines or invoice", async function () {
    var id = await walkIn([{ service_id: S_GROOM, quantity: 1 }]);
    var l = (await lines(id))[0];
    await expect(edit(id, [])).rejects.toThrow(/INVALID_LINES/);
    await expect(edit(id, [{ line_id: l.id, quantity: 0 }])).rejects.toThrow(/INVALID_LINES/);
    await expect(edit(id, [{ line_id: l.id, quantity: 1 }, { line_id: l.id, quantity: 1 }])).rejects.toThrow(/INVALID_LINES/);
    await expect(edit(id, [{ line_id: l.id, service_id: S_NAIL, quantity: 1 }])).rejects.toThrow(/INVALID_LINES/);
    await expect(edit(id, [{ line_id: "00000000-0000-0000-0000-000000000099", quantity: 1 }])).rejects.toThrow(/INVALID_LINES/);
    await expect(edit(id, [{ service_id: S_B, quantity: 1 }])).rejects.toThrow(/SERVICE_NOT_FOUND/);
    await expect(edit(id, [{ service_id: S_OFF, quantity: 1 }])).rejects.toThrow(/SERVICE_NOT_FOUND/);
    await expect(edit(id, [{ line_id: l.id, quantity: 1 }], { salon: B })).rejects.toThrow(/INVOICE_NOT_FOUND/);
    expect(Number((await inv(id)).total)).toBe(1500);
  });

  it("refuses while an M-Pesa push for the invoice is still waiting", async function () {
    var id = await walkIn([{ service_id: S_GROOM, quantity: 1 }]);
    var l = (await lines(id))[0];
    await db.query("insert into public.salon_mpesa_payments (salon_id, pet_invoice_id, status) values ($1,$2,'pending')", [A, id]);
    await expect(edit(id, [{ line_id: l.id, quantity: 2 }])).rejects.toThrow(/INVOICE_HAS_PENDING_MPESA/);
    await db.query("delete from public.salon_mpesa_payments");
  });

  it("editing a line that came from an extra keeps the extra in step; removing the line drops the extra", async function () {
    var s = await newStay(day(-2), day(0), "out");
    await extra("stay", s, S_NAIL, 1);
    var id = await invoiceStay(s);
    var nail = (await lines(id)).filter(function (l) { return l.description === "Nail clipping"; })[0];
    var board = (await lines(id)).filter(function (l) { return l.description === "Full Board"; })[0];
    await edit(id, [{ line_id: board.id, quantity: 2 }, { line_id: nail.id, quantity: 3 }]);
    expect(Number((await one("select quantity q from public.pet_visit_extras")).q)).toBe(3);
    await edit(id, [{ line_id: board.id, quantity: 2 }]);
    expect(Number((await one("select count(*)::int c from public.pet_visit_extras")).c)).toBe(0);
  });

  it("an edited invoice keeps its number, link to the stay, and customer", async function () {
    var s = await newStay(day(-2), day(0), "out");
    var id = await invoiceStay(s);
    var before = await inv(id);
    var l = (await lines(id))[0];
    await edit(id, [{ line_id: l.id, quantity: 3 }]);
    var after = await inv(id);
    expect([after.invoice_number, after.stay_id, after.customer_id, after.idempotency_key]).toEqual([before.invoice_number, s, CUST, before.idempotency_key]);
  });
});

describe("access", function () {
  it("signed-in staff can call the new functions, anonymous visitors cannot, and the internal helpers are closed to everyone", async function () {
    for (var fn of ["pet_add_visit_extra", "pet_remove_visit_extra", "pet_invoice_unbilled_extras", "pet_edit_invoice"]) {
      var r = await one("select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, count(*) over () c from pg_proc p where proname = $1", [fn]);
      expect([r.a, r.u, Number(r.c)]).toEqual([false, true, 1]);
    }
    for (var h of ["pet_extra_unbilled", "pet__invoice_retotal"]) {
      var q = await one("select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u from pg_proc p where proname = $1", [h]);
      expect(q).toEqual({ a: false, u: false });
    }
  });
  it("the new tables are read-only for the app, and each business only reads its own", async function () {
    await expect(app(A, "insert into public.pet_visit_extras (salon_id, source_type, stay_id, service_id, description, quantity, unit_price, performed_on) values ($1,'stay',gen_random_uuid(),$2,'x',1,1,current_date)", [A, S_NAIL])).rejects.toThrow();
    await expect(app(A, "delete from public.pet_invoice_edits")).rejects.toThrow();
    var s = await newStay(day(-2), day(0), "out"); await extra("stay", s, S_NAIL, 1);
    expect(Number((await app(A, "select count(*)::int c from public.pet_visit_extras")).rows[0].c)).toBe(1);
    expect(Number((await app(B, "select count(*)::int c from public.pet_visit_extras")).rows[0].c)).toBe(0);
  });
});
