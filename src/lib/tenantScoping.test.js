// src/lib/tenantScoping.test.js
//
// db.js scopes every read/write to a tenant-scoped table by salon_id,
// but which tables count as "tenant-scoped" is a hand-maintained Set
// (TENANT_TABLES) with nothing enforcing that it stays accurate. A
// table added to the live schema with a salon_id column, but never
// added to this Set, would be queried through dbDirect() with NO
// salon_id filter applied on GET and NO salon_id stamped on POST/PATCH
// -- a silent cross-tenant data leak, not a crash, so nothing would
// visibly break until a customer noticed another salon's data.
//
// This test can't safely query the live database from CI (no network
// egress to Supabase from most CI environments, and doing so would
// require live credentials in test config) -- so instead it pins a
// snapshot of every table confirmed, live, on 2026-07-07, to have a
// salon_id column (see supabase/schema_baseline/2026-07-07_baseline.md
// for how this was captured: `list_tables` verbose against the real
// project, cross-checked against db.js).
//
// WHAT THIS TEST ACTUALLY ENFORCES: if TENANT_TABLES stops containing
// every table in KNOWN_SALON_SCOPED_TABLES, this fails. It does NOT
// automatically catch a brand-new table added to the live schema after
// this snapshot was taken -- that still requires a human to re-run the
// live check (Supabase MCP `list_tables`, or `information_schema.columns
// WHERE column_name = 'salon_id'`) and update KNOWN_SALON_SCOPED_TABLES
// below whenever a schema change adds a salon_id column. Treat "does
// this table have salon_id" as a required checklist item on every
// schema-changing PR, and update this file as part of that PR.

import { TENANT_TABLES } from "./db";

// Tables confirmed live (2026-07-07) to have a salon_id column AND to
// be queried through db()/dbDirect() from the client -- i.e. they need
// TENANT_TABLES scoping to avoid a leak.
var KNOWN_CLIENT_QUERIED_SALON_SCOPED_TABLES = [
  "bookings",
  "customers",
  "expenses",
  "feedback",
  "sales",
  "services",
  "staff",
  "stock",
  "salon_pins",
  "salon_settings",
  "marketing_campaigns",
  "salon_marketing_config",
  "salon_mpesa_config",
  "marketing_messages",
  "pin_login_attempts",
  "salon_service_categories", // added 2026-07-08: was queried via db() in
                              // POSApp.jsx/BookingPage.jsx since migration 018
                              // but never registered here -- anon SELECT RLS
                              // on this table is permissive (qual: true), so
                              // this was an unfiltered cross-tenant read on
                              // the public booking page until this fix.
  "salon_enabled_modules", // added 2026-07-08 alongside migration
                           // 019_auto_module_foundation.sql -- registered
                           // in the same commit as table creation this
                           // time, not after.
  "auto_vehicles", // added 2026-07-08 alongside migration
                   // 020_auto_vehicle_management.sql
  "vehicle_photos", // ditto -- salon_id denormalized directly on the
                    // row rather than joined through auto_vehicles, same
                    // convention as every other tenant table
  "auto_services", // added 2026-07-08 alongside migration
                   // 021_auto_catalog_inventory.sql
  "auto_service_required_stock", // ditto
  "auto_stock_movements", // ditto -- append-only ledger (select/insert
                          // policies only), but still salon_id-scoped
                          // and queried through db(), so still belongs
                          // in TENANT_TABLES
  "auto_bays", // added 2026-07-08 alongside migration
              // 022_auto_job_queue_bay.sql
  "auto_jobs", // ditto
  "auto_job_services", // ditto -- price snapshotted at add-time, not a
                       // live FK-only reference to auto_services.price
  "auto_job_events", // ditto -- append-only (select/insert only), the
                     // data-logging hook for future AI/TIP work
  "auto_membership_plans", // added 2026-07-14 alongside the Membership
                          // Plans feature -- salon_id column, standard
                          // select/insert/update/delete policies via
                          // auth_salon_id(), queried through db() from
                          // CustomersPage.jsx.
  "customer_memberships", // ditto -- a customer's purchased membership
                          // instance, same table shape/policies.
  "customer_wallet_transactions", // added 2026-07-15 alongside Customer
                          // Wallet -- salon_id column, but SELECT-only
                          // policy for clients (all writes go through
                          // the apply_wallet_transaction() RPC, not
                          // direct POST, to keep the ledger and
                          // customers.wallet_balance from drifting
                          // apart). Still needs TENANT_TABLES' GET-side
                          // salon_id filter for the transaction-history
                          // list on the Customer detail page.
  "auto_referrals", // added 2026-07-15 alongside Referral Tracking --
                    // salon_id column, standard select/insert/update/
                    // delete policies via auth_salon_id(). Queried from
                    // CheckInPage.jsx (create) and BoardPage.jsx (the
                    // pending-reward OR-filter lookup at checkout).
  "auto_refunds", // added 2026-07-15 alongside Refunds -- salon_id
                  // column, SELECT+INSERT only (no update/delete
                  // policy: an append-only ledger, same convention as
                  // customer_wallet_transactions). Queried/written from
                  // ReportsPage.jsx.
  "auto_coupons", // added 2026-07-15 alongside Coupons -- salon_id
                  // column, standard select/insert/update/delete
                  // policies via auth_salon_id(). Managed from
                  // AutoSettingsPage.jsx (create/deactivate), looked
                  // up from BoardPage.jsx at checkout.
  "auto_invoices", // added 2026-07-15 alongside Draft Invoices --
                   // salon_id column, standard select/insert/update/
                   // delete policies via auth_salon_id(). Its join
                   // table auto_invoice_jobs deliberately has NO
                   // salon_id column (scoped via the parent invoice's
                   // salon_id instead through its own RLS policies),
                   // so it does NOT belong in TENANT_TABLES or this
                   // list -- injecting a client-side salon_id filter
                   // on a table without that column would just error.
  "auto_vehicle_inspections", // added 2026-07-15 alongside Damage
                              // Inspection -- salon_id column, standard
                              // select/insert/update/delete policies via
                              // auth_salon_id(). Queried/written from
                              // CheckInPage.jsx (check_in stage) and
                              // BoardPage.jsx (pickup stage + fetching
                              // check_in markers as reference).
  "pet_pets", // added 2026-10-24 alongside migration 083 -- Trimora Pet.
              // salon_id column, standard select/insert/update/delete
              // policies via auth_salon_id(); queried from PetsPage.jsx.
  "pet_vaccinations", // ditto -- salon_id denormalized on the row.
  "pet_photos", // added alongside migration 111 -- pet photo records; salon_id +
                // standard select/insert/delete policies; PetPhotos.jsx.
  "pet_customer_profiles", // added 2026-10-24 alongside migration 084 -- owner
                           // contact details; salon_id + standard policies.
  "pet_services", // added 2026-10-24 alongside migration 085 -- service
                  // catalogue; salon_id + standard policies; GroomingPage.jsx.
  "pet_roles", // added 2026-10-24 alongside migration 086 -- admin-defined
               // staff roles; salon_id + standard policies; StaffPage.jsx.
  "pet_staff_roles", // ditto -- one role per staff member; salon_id on the row;
                     // insert/update policies also check staff and role belong
                     // to the caller's salon.
  "pet_bookings", // added 2026-10-24 alongside migration 088 -- appointments;
                  // salon_id on the row; READ-ONLY for the client (writes go
                  // through the pet_* database functions); CalendarPage.jsx.
  "pet_booking_services", // ditto -- service lines snapshotted at booking time.
  "pet_invoices", // added 2026-10-24 alongside migration 090 -- invoices; READ-ONLY
                  // for the client (writes via pet_* functions); InvoicesPage.jsx.
  "pet_invoice_lines", // ditto -- lines copied from the catalogue at issue time.
  "pet_payments", // ditto -- append-only payment records.
  "pet_reminder_settings", // added with migration 098 -- per-business "due soon" windows by care-record type; ReminderSettings.jsx.
  "pet_suppliers", // added 2026-10-25 alongside migration 094 -- suppliers; SuppliesPage.jsx.
  "pet_items", // ditto -- products and consumables; quantity changes only via pet_* functions.
  "pet_stock_movements", // ditto -- append-only stock ledger, read-only for the client.
  "pet_purchases", // ditto -- stock receipts, read-only for the client.
  "pet_purchase_lines", // ditto -- receipt lines, read-only for the client.
  "pet_loyalty_settings", // added alongside migration 101 -- loyalty rules; salon_id on the
                          // row; READ-ONLY for the client (saved through a database function).
  "pet_loyalty_rewards", // ditto -- the app may add and edit rewards (never delete).
  "pet_loyalty_accounts", // ditto -- points balances; changed only by database functions.
  "pet_loyalty_ledger", // ditto -- append-only points history; read-only for the client.
  "pet_loyalty_redemptions", // ditto -- reward vouchers; read-only for the client.
  "pet_kennels", // added 2026-10-24 alongside migration 089 -- houses; salon_id on
                 // the row; READ-ONLY for the client (writes go through the pet_*
                 // database functions); BoardingPage.jsx.
  "pet_boarding_stays", // ditto -- boarding stays; same read-only rule.
  "pet_daycare_settings", // added with migration 114 -- daycare capacity/rates mapping; READ-ONLY for the client (database function).
  "pet_daycare_visits", // ditto -- daycare visits; read-only, written only by pet_daycare_* functions.
  "pet_daycare_care_logs", // ditto -- append-only care log; read-only for the client.
  "pet_visit_extras", // added with migration 122 -- extra services (groom, nail clipping) on a stay or daycare visit; salon_id on the
                      // row; READ-ONLY for the client (written by pet_add_visit_extra / pet_remove_visit_extra).
  "pet_invoice_edits", // ditto -- before/after history of invoice corrections; append-only, read-only for the client.
  "salon_phone_numbers", // added with migration 117 -- business phone numbers shown on invoices;
                         // salon_id + select-only policy; written only by salon_save_phone_numbers().
];

// Tables confirmed live (2026-07-07) to have a salon_id column, but
// intentionally NOT in TENANT_TABLES because they are never queried
// through the client db() helper -- either an Edge Function writes
// them (service-role, bypasses RLS/db.js entirely), or they're
// admin-only reads gated some other way. Listed explicitly so a
// reviewer can tell "deliberately excluded" apart from "forgotten".
var KNOWN_SALON_SCOPED_BUT_NOT_CLIENT_QUERIED = [
  "salon_auth_users",       // device-auth internals, never via db()
  "salon_mpesa_payments",   // written only by mpesa-callback Edge Function
  "salon_subscriptions",    // super-admin-only, different access path
  "salon_subscription_payments",
  "pin_reset_tokens",       // admin-only, different access path
  "salon_device_secrets",   // device-auth internals, never via db()
];

// Not base tables at all -- these are views, queried through the same
// dbDirect() GET path and filtered by salon_id the same way PostgREST
// lets you filter any view. Confirmed live (2026-07-07): SECURITY
// DEFINER views exist for public_staff_directory, public_salon_directory,
// public_rating_lookup, platform_stats, salon_directory, plus
// public_auto_job_rating_lookup and auto_platform_jobs (not present at
// the 2026-07-07 baseline, added since).
//
// As of migration 050 (2026-07-16), public_staff_directory moved off
// this path entirely -- the bare view had no per-salon scoping built
// in (anon SELECT + no filtering meant any caller could omit salon_id
// and enumerate every tenant's staff), so it's now fetched via the
// staff_directory_lookup RPC, which takes p_salon_id as a required
// argument instead of an optional client-supplied query-string filter.
//
// As of migration 053 (2026-07-17), public_rating_lookup and
// public_auto_job_rating_lookup moved off this path too, for the exact
// same reason -- this comment previously (incorrectly) claimed neither
// was queried via dbDirect GETs, but RatingPage.jsx and
// AutoRatingPage.jsx both were doing exactly that
// (?feedback_token=eq.<token>&limit=1 as a client-side-only filter on
// an anon-SELECT-granted view with zero server-side row restriction).
// Both now use rating_lookup_by_token(p_token) /
// auto_job_rating_lookup_by_token(p_token) RPCs instead, and anon/
// authenticated SELECT was revoked from both underlying views.
//
// platform_stats, salon_directory, and auto_platform_jobs are not
// queried via dbDirect GETs (super-admin dashboard only, via a
// different path) and each already has an internal
// `is_super_admin` check in its own WHERE clause -- confirmed safe,
// left as-is. public_salon_directory remains queried via dbDirect
// GETs and is intentionally, safely public (booking-page directory
// lookup by slug; every column it exposes is meant to be public, e.g.
// till/paybill numbers customers need to pay).
//
// This list is intentionally empty -- kept as a named list rather than
// deleted, so the next view added here is a deliberate choice, not an
// oversight.
var KNOWN_VIEWS_QUERIED_LIKE_TABLES = [];

describe("TENANT_TABLES stays in sync with the known tenant-scoped schema", () => {
  test("every table known to be salon_id-scoped AND client-queried is registered", () => {
    var missing = KNOWN_CLIENT_QUERIED_SALON_SCOPED_TABLES.filter(
      function (t) { return !TENANT_TABLES.has(t); }
    );
    expect(missing).toEqual([]);
  });

  test("TENANT_TABLES contains no unexpected entries not accounted for in either list", () => {
    var allKnown = KNOWN_CLIENT_QUERIED_SALON_SCOPED_TABLES.concat(
      KNOWN_SALON_SCOPED_BUT_NOT_CLIENT_QUERIED,
      KNOWN_VIEWS_QUERIED_LIKE_TABLES
    );
    var unexpected = Array.from(TENANT_TABLES).filter(
      function (t) { return allKnown.indexOf(t) === -1; }
    );
    // If this fails, someone added a table to TENANT_TABLES that isn't
    // in this file's snapshot -- update the snapshot (and re-verify
    // live) rather than just deleting this assertion.
    expect(unexpected).toEqual([]);
  });

  test("sanity: TENANT_TABLES is non-empty (catches an accidental wipe)", () => {
    expect(TENANT_TABLES.size).toBeGreaterThan(0);
  });
});
