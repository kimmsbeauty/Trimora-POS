// @vitest-environment node
//
// Behavioural test of migration 121 (boarding emergency contact is optional and forgiving) on a REAL Postgres
// engine (PGlite), loading the repo's real migrations 083-090, 092, 094, 095, 097, 104, 106, 107, 110 and 121.
import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";

var MIG = path.join(process.cwd(), "supabase/migrations");
function sql(file) { return fs.readFileSync(path.join(MIG, file), "utf8"); }
var A = "aaaaaaaa-0000-0000-0000-000000000001";
var CUST = "c0000000-0000-0000-0000-00000000000a";
var DOG = "e0000000-0000-0000-0000-0000000000a1";
var SVC = "f0000000-0000-0000-0000-000000000002";
var db; var K; var n = 0;
function day(off) { return new Date(Date.now() + 3 * 3600000 + off * 86400000).toISOString().slice(0, 10); }
async function app(q, p) {
  await db.exec("set role authenticated");
  try { await db.query("select set_config('app.salon_id', $1, false)", [A]); return await db.query(q, p || []); }
  finally { await db.exec("reset role"); }
}
async function create(name, phone, checkInNow) {
  n += 1;
  var r = await app("select public.pet_create_stay($1,$2,$3,$4,$5,$6,null,null,$7,$8,$9,null) as id",
    [CUST, DOG, K, day(n * 3), day(n * 3 + 2), SVC, !!checkInNow, name, phone]);
  return r.rows[0].id;
}
async function stay(id) { return (await db.query("select status, emergency_contact_name n, emergency_contact_phone p from public.pet_boarding_stays where id=$1", [id])).rows[0]; }

beforeAll(async function () {
  db = new PGlite({ extensions: { btree_gist: btree_gist } });
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create schema extensions; create schema auth;
    create table public.salons (id uuid primary key, name text);
    create table public.customers (id uuid primary key, salon_id uuid not null, name text);
    create table public.staff (id uuid primary key, salon_id uuid not null, name text, active boolean default true);
    create table public.salon_settings (salon_id uuid primary key, tax_enabled boolean not null default false, tax_rate integer not null default 16, next_invoice_number integer not null default 1);
    create function public.auth_salon_id() returns uuid language sql stable as $$ select nullif(current_setting('app.salon_id', true), '')::uuid $$;
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function public.verify_staff_pin(r text, p text) returns boolean language sql as $$ select p = '1234' $$;
    grant usage on schema public to anon, authenticated;
  `);
  for (var f of ["083_pet_pets_vaccinations.sql", "084_pet_customer_profiles.sql", "085_pet_services.sql", "086_pet_roles.sql", "087_pet_audit_log.sql",
    "088_pet_bookings.sql", "089_pet_boarding.sql", "092_pet_booking_statuses.sql", "090_pet_invoices.sql", "094_pet_supplies.sql", "095_pet_invoice_products.sql",
    "097_pet_archiving.sql", "104_pet_boarding_care_details.sql", "106_pet_species_guard.sql", "107_pet_boarding_billing.sql", "101_pet_loyalty.sql", "105_pet_refunds.sql",
    "110_pet_refund_followups.sql", "121_pet_boarding_emergency_contact_optional.sql"]) await db.exec(sql(f));
  await db.exec(`
    insert into public.salons values ('${A}','A'); insert into public.salon_settings (salon_id) values ('${A}');
    insert into public.customers values ('${CUST}','${A}','Ann');
    insert into public.pet_pets (id, salon_id, customer_id, name, species) values ('${DOG}','${A}','${CUST}','Oreo','Dog');
    insert into public.pet_services (id, salon_id, name, category, price, species, active) values ('${SVC}','${A}','Full Board','Boarding',1500,'{}',true);
  `);
  await db.query("select set_config('app.salon_id', $1, false)", [A]);
  K = (await db.query("select public.pet_save_kennel(null,'House 1','Standard',null) as id")).rows[0].id;
}, 120000);

describe("boarding check-in with an emergency contact (the Pawpals bug)", function () {
  it("accepts the exact number from the screenshot, name and number together, checking in now", async function () {
    var s = await stay(await create("Mwikali Vet", "+254722526897", true));
    expect(s).toEqual({ status: "occupied", n: "Mwikali Vet", p: "+254722526897" });
  });

  it("a number pasted with invisible characters is stored CLEAN instead of being refused", async function () {
    var dirty = ["\u202D+254722526897\u202C", "+254\u00A0722\u00A0526\u00A0897", "\u200E+254722526897\u200F", "+254722\u200B526897", "\uFEFF+254722526897\t", "  +254   722 526 897 \n"];
    for (var d of dirty) {
      var s = await stay(await create("Vet", d, true));
      expect(s.status).toBe("occupied");
      expect(s.p.replace(/ /g, "")).toBe("+254722526897");
      expect(s.p).not.toMatch(/[\u00A0\u200B-\u200F\u202A-\u202E\uFEFF\t\n]/);
    }
  });

  it("name only, number only, and neither are all fine (no pairing rule)", async function () {
    expect(await stay(await create("Mwikali Vet", null, true))).toMatchObject({ status: "occupied", n: "Mwikali Vet", p: null });
    expect(await stay(await create(null, "0722 526 897", true))).toMatchObject({ status: "occupied", n: null, p: "0722 526 897" });
    expect(await stay(await create(null, null, true))).toMatchObject({ status: "occupied", n: null, p: null });
    expect(await stay(await create("", "   ", false))).toMatchObject({ status: "reserved", n: null, p: null });
  });

  it("the number is free text: extensions, short numbers and words are accepted", async function () {
    expect((await stay(await create("Vet", "0722526897 ext 2", true))).p).toBe("0722526897 ext 2");
    expect((await stay(await create("Vet", "999", true))).p).toBe("999");
    expect((await stay(await create("Vet", "Call Mary 0712 345678", true))).p).toBe("Call Mary 0712 345678");
  });

  it("still refuses an absurd length, with the same code the screen already explains", async function () {
    await expect(create("x".repeat(81), "0712345678", true)).rejects.toThrow(/INVALID_CONTACT/);
    await expect(create("Mary", "1".repeat(41), true)).rejects.toThrow(/INVALID_CONTACT/);
  });

  it("editing a stay: no pairing rule, null leaves it alone, empty clears, dirty input is cleaned", async function () {
    var id = await create("Mary", "0712345678", false);
    var upd = function (name, phone) { return app("select public.pet_update_stay($1,$2,$3,$4,null,null,$5,$6,null)", [id, K, day(60), day(62), name, phone]); };
    await upd("Mary", null);                                   // number untouched
    expect(await stay(id)).toMatchObject({ n: "Mary", p: "0712345678" });
    await upd(null, "\u202D+254 722 526 897\u202C");           // only the number, dirty
    expect((await stay(id)).p).toBe("+254 722 526 897");
    await upd("", null);                                       // clear just the name; number stays: no longer an error
    expect(await stay(id)).toMatchObject({ n: null, p: "+254 722 526 897" });
    await upd("", "");                                         // clear both
    expect(await stay(id)).toMatchObject({ n: null, p: null });
  });

  it("pet_clean_text itself", async function () {
    var r = (await db.query("select public.pet_clean_text(E'  a\\u00A0\\u200Bb \\t c ') a, public.pet_clean_text('   ') b, public.pet_clean_text(null) c")).rows[0];
    expect(r).toEqual({ a: "a b c", b: null, c: null });
  });

  it("the strict column check is gone and only a length check remains", async function () {
    var defs = (await db.query("select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.pet_boarding_stays'::regclass and contype='c' and pg_get_constraintdef(oid) ilike '%emergency_contact_phone%'")).rows.map(function (r) { return r.d; });
    expect(defs.length).toBe(1);
    expect(defs[0]).toMatch(/<= 40/);
    expect(defs[0]).not.toMatch(/\[0-9\+\(\) -\]/);
  });

  it("keeps the other safeguards on stay creation (dates, tenant, species) untouched", async function () {
    await expect(app("select public.pet_create_stay($1,$2,$3,$4,$5,$6,null,null,false,null,null,null)", [CUST, DOG, K, day(10), day(5), SVC])).rejects.toThrow(/INVALID_DATES/);
    await expect(app("select public.pet_create_stay($1,$2,$3,$4,$5,$6,null,null,false,null,null,null)", [CUST, DOG, "00000000-0000-0000-0000-000000000099", day(10), day(12), SVC])).rejects.toThrow(/KENNEL_NOT_FOUND/);
  });
});
