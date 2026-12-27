// @vitest-environment node
// Migrations 123 and 124 on a real Postgres engine (PGlite). Tables are minimal stand-ins, not the live schema.
import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";

var S = "aaaaaaaa-0000-0000-0000-000000000001";
var J = "c0000000-0000-0000-0000-000000000001";
var K = function (n) { return "00000000-0000-4000-8000-00000000000" + n; };
var db;
function sql(f) { return fs.readFileSync(path.join(process.cwd(), "supabase/migrations", f), "utf8"); }
async function app(q, p) {
  await db.exec("set role authenticated");
  try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); }
}
async function refund(amount, pin, key) {
  var r = await app("select public.auto_record_refund($1,$2,'x',$3,$4) r", [J, amount, pin, K(key)]);
  return r[0].r;
}

beforeAll(async function () {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create schema extensions;
    create function public.auth_salon_id() returns uuid language sql stable as $$ select '${S}'::uuid $$;
    create function public.verify_pin_for_device_login(uuid, r text, p text) returns boolean language sql as $$ select r = 'admin' and p = '9999' $$;
    create table public.auto_jobs (id uuid primary key, salon_id uuid, status text, total_price int, discount_amount int default 0, commission int, refunded_amount int not null default 0);
    create table public.auto_refunds (id uuid primary key default gen_random_uuid(), salon_id uuid, job_id uuid, amount int, reason text);
    grant usage on schema public to authenticated;
    grant select, update on public.auto_jobs to authenticated;
    grant select, insert on public.auto_refunds to authenticated;
    insert into public.auto_jobs values ('${J}','${S}','completed',1000,0,100,0);
  `);
  await db.exec(sql("123_auto_refund_admin_pin.sql"));
  await db.exec(sql("124_auto_refund_close_direct_writes.sql"));
}, 30000);

test("a wrong or staff PIN records nothing", async function () {
  expect((await refund(100, "1234", 1)).ok).toBe(false);
  expect((await app("select count(*)::int n from public.auto_refunds"))[0].n).toBe(0);
});

test("admin refund updates the job once, even if retried", async function () {
  expect(await refund(400, "9999", 2)).toEqual({ ok: true, previous_refunded: 0, refunded_amount: 400 });
  expect((await refund(400, "9999", 2)).refunded_amount).toBe(400);
  var job = (await app("select commission, refunded_amount from public.auto_jobs"))[0];
  expect(job).toEqual({ commission: 60, refunded_amount: 400 });
  expect((await refund(601, "9999", 3)).ok).toBe(false);
});

test("direct writes are refused after 124", async function () {
  await expect(app("update public.auto_jobs set refunded_amount = 1000")).rejects.toThrow(/admin PIN/);
  await expect(app("insert into public.auto_refunds (salon_id, job_id, amount) values ($1,$2,1)", [S, J])).rejects.toThrow(/permission denied/);
  await app("update public.auto_jobs set status = 'completed'");
});
