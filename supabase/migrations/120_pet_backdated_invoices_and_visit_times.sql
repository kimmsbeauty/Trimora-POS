-- 120_pet_backdated_invoices_and_visit_times.sql
--
-- Trimora Pet -- invoices that can be raised any time, and drop-off / pick-up times that can be recorded
-- as they really happened.
--
-- WHAT WAS WRONG (found by reading 090, 095, 107 and 114):
--   1. Invoices were tied to a checkout step. Daycare could only be billed from 'ready-for-pickup'
--      (VISIT_NOT_READY), boarding only from 'checked-out' (STAY_NOT_CHECKED_OUT), and a grooming booking
--      only once checked in (BOOKING_NOT_READY). A business that bills the next day, or before the pet is
--      collected, was told the invoice could only be made at checkout.
--   2. An invoice had no service date at all. issued_at is the moment the row is created, so an invoice made
--      today for yesterday's visit looked like it was for today.
--   3. Daycare refused any visit whose pick-up time was in the past ("INVALID_TIMES", one message for three
--      different rules: pickup after drop-off, at most 24 hours, and not in the past). That blocked recording
--      a finished visit, and the wording made staff think drop-off before pick-up was the problem.
--
-- WHAT CHANGES:
--   * pet_invoices.service_date (date, East Africa Time). Backfilled from issued_at. issued_at stays the true
--     creation time (it is the audit trail and the invoice number order); service_date is when the care was given.
--   * pet_create_invoice(... , p_service_date): optional. Defaults to the booking's day, else today. Past dates are
--     allowed (up to two years back), future dates are not (INVALID_SERVICE_DATE). Any booking except cancelled /
--     no-show can be invoiced, whatever its stage. The old 10-argument form is dropped; callers that omit the new
--     argument keep working because it has a default.
--   * pet_daycare_checkout(..., p_dropoff_at, p_pickup_at, p_complete): bills a visit in any live status, completes it, and
--     records the REAL drop-off and pick-up (default: what is on record / the booking, or now). Drop-off must be
--     before pick-up and neither may be in the future. Late-pickup charges are worked out from the pick-up time given.
--     p_complete = false bills the visit now WITHOUT collecting the pet (no late charge yet); collecting later through
--     the same function records the pick-up on the existing invoice and never bills twice.
--   * pet_daycare_billing(visit, p_pickup_at): same preview for a chosen pick-up time.
--   * pet_daycare_create_visit / update_visit: past times are allowed. INVALID_TIMES now means only "pick-up is not
--     after drop-off"; a visit over 24 hours is VISIT_TOO_LONG.
--   * pet_invoice_stay: a stay can be invoiced while reserved / occupied (late days are 0 until collected) as well as
--     after check-out; a null checked-out date no longer turns the invoice note into NULL. pet_stay_billing previews
--     late days only after collection, so the preview matches the invoice.
--
-- NOT CHANGED: tenant scoping (every function still reads auth_salon_id()), numbering, tax, discounts, payments,
-- idempotency, one live invoice per booking / visit / stay, refunds, loyalty. The Auto (car-wash) invoices are a
-- separate module and untouched.
--
-- ROLLBACK: re-run the function definitions from 095 (pet_create_invoice, after dropping the 11-argument form),
-- 110 (pet_invoice_stay, pet_stay_billing) and 114 (pet_daycare_create_visit, pet_daycare_update_visit,
-- pet_daycare_billing, pet_daycare_checkout, after dropping the new forms), then:
--   drop index if exists public.pet_invoices_service_date_idx;
--   alter table public.pet_invoices drop column if exists service_date;

alter table public.pet_invoices add column if not exists service_date date;
update public.pet_invoices set service_date = (issued_at at time zone 'Africa/Nairobi')::date where service_date is null;
alter table public.pet_invoices alter column service_date set default ((now() at time zone 'Africa/Nairobi')::date);
alter table public.pet_invoices alter column service_date set not null;
create index if not exists pet_invoices_service_date_idx on public.pet_invoices (salon_id, service_date desc);

-- Replaced signatures: drop the old forms so PostgREST never sees two overloads.
drop function if exists public.pet_create_invoice(uuid, uuid, uuid, uuid, jsonb, text, numeric, date, text, jsonb);
drop function if exists public.pet_daycare_checkout(uuid, uuid, integer, text, numeric, date, text);
drop function if exists public.pet_daycare_billing(uuid);

-- 1. Invoices for any live booking, with a service date.
create or replace function public.pet_create_invoice(
  p_idempotency_key uuid,
  p_customer_id uuid,
  p_pet_id uuid,
  p_booking_id uuid,
  p_lines jsonb,
  p_discount_type text default 'amount',
  p_discount_value numeric default 0,
  p_due_date date default null,
  p_notes text default null,
  p_payments jsonb default '[]'::jsonb,
  p_service_date date default null
) returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_salon uuid := auth_salon_id();
  v_id uuid;
  v_existing uuid;
  v_pet uuid := p_pet_id;
  v_booking record;
  v_line jsonb;
  v_pay jsonb;
  v_svc record;
  v_item record;
  v_is_item boolean;
  v_qty integer;
  v_subtotal bigint := 0;
  v_discount bigint := 0;
  v_total bigint;
  v_tax_enabled boolean := false;
  v_tax_rate integer := 0;
  v_tax_amount bigint := 0;
  v_next integer;
  v_number text;
  v_paid bigint := 0;
  v_amount bigint;
  v_method text;
  v_ref text;
  v_status text;
  v_constraint text;
  v_nlines integer;
  v_today date := (now() at time zone 'Africa/Nairobi')::date;
  v_service_date date;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_idempotency_key is null then raise exception 'INVALID_KEY'; end if;

  select id into v_existing from public.pet_invoices where salon_id = v_salon and idempotency_key = p_idempotency_key;
  if found then return v_existing; end if;

  if not exists (select 1 from public.customers c where c.id = p_customer_id and c.salon_id = v_salon) then
    raise exception 'CUSTOMER_NOT_FOUND';
  end if;
  if p_booking_id is not null then
    select b.id, b.customer_id, b.pet_id, b.status, b.starts_at into v_booking
      from public.pet_bookings b where b.id = p_booking_id and b.salon_id = v_salon;
    if not found or v_booking.customer_id <> p_customer_id then raise exception 'BOOKING_NOT_FOUND'; end if;
    -- Any live booking can be invoiced, before, during or after the visit. Only a cancelled or no-show booking cannot.
    if v_booking.status in ('cancelled', 'no-show') then raise exception 'BOOKING_NOT_READY'; end if;
    v_pet := v_booking.pet_id;
  end if;
  if v_pet is not null and not exists (
       select 1 from public.pet_pets p where p.id = v_pet and p.salon_id = v_salon and p.customer_id = p_customer_id) then
    raise exception 'PET_NOT_FOUND';
  end if;

  -- Service date: when the service was actually given. Defaults to the booking's day, else today. It may be in
  -- the past (an invoice raised a day or two late) but never in the future.
  v_service_date := p_service_date;
  if v_service_date is null then
    if p_booking_id is not null then v_service_date := least((v_booking.starts_at at time zone 'Africa/Nairobi')::date, v_today);
    else v_service_date := v_today; end if;
  end if;
  if v_service_date > v_today or v_service_date < v_today - 730 then raise exception 'INVALID_SERVICE_DATE'; end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'INVALID_LINES'; end if;
  v_nlines := jsonb_array_length(p_lines);
  if v_nlines < 1 or v_nlines > 40 then raise exception 'INVALID_LINES'; end if;

  -- First pass: validate every line and total it from CATALOGUE prices.
  -- A line is either a service {"service_id", "quantity"} or a retail product
  -- {"item_id", "quantity"}; never both, never neither.
  for v_line in select * from jsonb_array_elements(p_lines) loop
    begin
      v_qty := (v_line ->> 'quantity')::integer;
    exception when others then raise exception 'INVALID_LINES';
    end;
    if v_qty is null or v_qty < 1 or v_qty > 100 then raise exception 'INVALID_LINES'; end if;
    v_is_item := (v_line ->> 'item_id') is not null;
    if v_is_item = ((v_line ->> 'service_id') is not null) then raise exception 'INVALID_LINES'; end if;
    if v_is_item then
      begin
        select i.price into v_item from public.pet_items i
         where i.id = (v_line ->> 'item_id')::uuid and i.salon_id = v_salon and i.active and i.kind = 'retail';
      exception when others then raise exception 'INVALID_LINES';
      end;
      if not found then raise exception 'ITEM_NOT_FOUND'; end if;
      v_subtotal := v_subtotal + v_qty::bigint * v_item.price;
    else
      begin
        select s.price into v_svc from public.pet_services s
         where s.id = (v_line ->> 'service_id')::uuid and s.salon_id = v_salon and s.active;
      exception when others then raise exception 'INVALID_LINES';
      end;
      if not found then raise exception 'SERVICE_NOT_FOUND'; end if;
      v_subtotal := v_subtotal + v_qty::bigint * v_svc.price;
    end if;
  end loop;
  if v_subtotal > 1000000000 then raise exception 'AMOUNT_TOO_LARGE'; end if;

  if p_discount_type = 'percent' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value > 100 then raise exception 'INVALID_DISCOUNT'; end if;
    v_discount := round(v_subtotal * p_discount_value / 100.0);
  elsif p_discount_type = 'amount' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value <> trunc(p_discount_value) or p_discount_value > v_subtotal then
      raise exception 'INVALID_DISCOUNT';
    end if;
    v_discount := p_discount_value;
  else
    raise exception 'INVALID_DISCOUNT';
  end if;
  v_total := v_subtotal - v_discount;

  select ss.tax_enabled, ss.tax_rate, ss.next_invoice_number into v_tax_enabled, v_tax_rate, v_next
    from public.salon_settings ss where ss.salon_id = v_salon for update;
  if not found then raise exception 'SETTINGS_MISSING'; end if;
  if v_tax_enabled then
    v_tax_amount := v_total - round(v_total / (1 + v_tax_rate / 100.0));
  else
    v_tax_rate := 0;
  end if;

  v_number := 'INV-' || lpad(v_next::text, 4, '0');
  update public.salon_settings set next_invoice_number = v_next + 1 where salon_id = v_salon;

  insert into public.pet_invoices (salon_id, customer_id, pet_id, booking_id, invoice_number, idempotency_key, status,
    subtotal, discount_amount, total, tax_enabled, tax_rate, tax_amount, amount_paid, due_date, notes, service_date)
  values (v_salon, p_customer_id, v_pet, p_booking_id, v_number, p_idempotency_key, 'issued',
    v_subtotal, v_discount, v_total, v_tax_enabled, v_tax_rate, v_tax_amount, 0, p_due_date,
    nullif(btrim(coalesce(p_notes, '')), ''), v_service_date)
  returning id into v_id;

  -- Second pass: store the lines with the name and price as they are NOW, and
  -- take product stock out under a row lock (INSUFFICIENT_STOCK undoes everything).
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'quantity')::integer;
    if (v_line ->> 'item_id') is not null then
      insert into public.pet_invoice_lines (salon_id, invoice_id, item_id, description, quantity, unit_price, line_total)
      select v_salon, v_id, i.id, i.name, v_qty, i.price, v_qty * i.price
        from public.pet_items i where i.id = (v_line ->> 'item_id')::uuid and i.salon_id = v_salon;
      perform public.pet_apply_stock(v_salon, (v_line ->> 'item_id')::uuid, -v_qty, 'sale', null, 'invoice', v_id);
    else
      insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
      select v_salon, v_id, s.id, s.name, v_qty, s.price, v_qty * s.price
        from public.pet_services s where s.id = (v_line ->> 'service_id')::uuid and s.salon_id = v_salon;
    end if;
  end loop;

  if p_payments is not null and jsonb_typeof(p_payments) = 'array' then
    for v_pay in select * from jsonb_array_elements(p_payments) loop
      v_method := v_pay ->> 'method';
      v_ref := nullif(btrim(coalesce(v_pay ->> 'reference', '')), '');
      begin
        v_amount := (v_pay ->> 'amount')::bigint;
      exception when others then raise exception 'INVALID_PAYMENT';
      end;
      if v_method is null or v_method not in ('cash', 'card', 'mpesa', 'other') or v_amount is null or v_amount <= 0 then
        raise exception 'INVALID_PAYMENT';
      end if;
      if v_paid + v_amount > v_total then raise exception 'OVERPAYMENT'; end if;
      insert into public.pet_payments (salon_id, invoice_id, method, amount, reference)
      values (v_salon, v_id, v_method, v_amount, v_ref);
      v_paid := v_paid + v_amount;
    end loop;
  end if;

  v_status := case when v_paid = v_total then 'paid' when v_paid > 0 then 'partial' else 'issued' end;
  if v_status <> 'issued' then
    update public.pet_invoices
       set status = v_status, amount_paid = v_paid, paid_at = case when v_status = 'paid' then now() else null end
     where id = v_id;
  end if;
  return v_id;
exception
  when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'pet_invoices_idempotency_uidx' then
      select id into v_existing from public.pet_invoices where salon_id = v_salon and idempotency_key = p_idempotency_key;
      if found then return v_existing; end if;
    end if;
    if v_constraint = 'pet_invoices_booking_live_uidx' then raise exception 'BOOKING_ALREADY_INVOICED'; end if;
    if v_constraint = 'pet_payments_reference_uidx' then raise exception 'DUPLICATE_PAYMENT_REFERENCE'; end if;
    raise;
end;
$$;

-- 2. Daycare visits can be recorded with past times.
create or replace function public.pet_daycare_create_visit(
  p_customer_id uuid, p_pet_id uuid, p_plan text, p_start timestamptz, p_end timestamptz,
  p_staff_id uuid default null, p_instructions text default null, p_notes text default null, p_check_in_now boolean default false
) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_salon uuid := auth_salon_id(); v_id uuid; v_actor uuid; v_cfg public.pet_daycare_settings%rowtype;
  v_svc uuid; v_name text; v_price integer; v_now boolean := coalesce(p_check_in_now, false);
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_plan is null or p_plan not in ('full_day', 'half_day', 'hourly') then raise exception 'INVALID_PLAN'; end if;
  -- Drop-off (start) must come BEFORE pick-up (end). Past times are fine: a visit can be recorded after the fact.
  if p_start is null or p_end is null or p_end <= p_start then raise exception 'INVALID_TIMES'; end if;
  if p_end - p_start > interval '24 hours' then raise exception 'VISIT_TOO_LONG'; end if;
  if not exists (select 1 from public.customers c where c.id = p_customer_id and c.salon_id = v_salon) then raise exception 'CUSTOMER_NOT_FOUND'; end if;
  if not exists (select 1 from public.pet_pets p where p.id = p_pet_id and p.salon_id = v_salon and p.customer_id = p_customer_id) then raise exception 'PET_NOT_FOUND'; end if;
  if p_staff_id is not null and not exists (select 1 from public.staff s where s.id = p_staff_id and s.salon_id = v_salon) then raise exception 'STAFF_NOT_FOUND'; end if;
  select * into v_cfg from public.pet_daycare_settings where salon_id = v_salon;
  if not found or v_cfg.capacity is null then raise exception 'DAYCARE_NOT_CONFIGURED'; end if;
  v_svc := case p_plan when 'full_day' then v_cfg.full_day_service_id when 'half_day' then v_cfg.half_day_service_id else v_cfg.hourly_service_id end;
  if v_svc is null then raise exception 'PLAN_NOT_CONFIGURED'; end if;
  select s.name, s.price into v_name, v_price from public.pet_services s where s.id = v_svc and s.salon_id = v_salon and s.category = 'Daycare' and s.active;
  if not found then raise exception 'SERVICE_NOT_FOUND'; end if;
  perform public.pet_daycare_check_slot(v_salon, p_pet_id, p_start, p_end, null);
  v_actor := public.pet_daycare_actor(v_salon);
  insert into public.pet_daycare_visits (salon_id, customer_id, pet_id, plan, service_id, service_name, unit_price, units, scheduled_start, scheduled_end,
      status, assigned_staff_id, customer_instructions, notes, checked_in_at, checked_in_by, created_by)
  values (v_salon, p_customer_id, p_pet_id, p_plan, v_svc, v_name, v_price, public.pet_daycare_units(p_plan, p_start, p_end), p_start, p_end,
      case when v_now then 'checked-in' else 'booked' end, p_staff_id,
      nullif(btrim(coalesce(p_instructions, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''),
      case when v_now then now() end, case when v_now then v_actor end, v_actor)
  returning id into v_id;
  return v_id;
exception when exclusion_violation then raise exception 'VISIT_CONFLICT_PET';
end;
$$;

create or replace function public.pet_daycare_update_visit(
  p_id uuid, p_start timestamptz, p_end timestamptz, p_staff_id uuid, p_instructions text default null, p_notes text default null
) returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_salon uuid := auth_salon_id(); v public.pet_daycare_visits%rowtype;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into v from public.pet_daycare_visits where id = p_id and salon_id = v_salon for update;
  if not found then raise exception 'VISIT_NOT_FOUND'; end if;
  if v.status not in ('booked', 'checked-in', 'in-daycare', 'ready-for-pickup') then raise exception 'VISIT_NOT_EDITABLE'; end if;
  if p_start is null or p_end is null or p_end <= p_start then raise exception 'INVALID_TIMES'; end if;
  if p_end - p_start > interval '24 hours' then raise exception 'VISIT_TOO_LONG'; end if;
  if v.status <> 'booked' and p_start <> v.scheduled_start then raise exception 'VISIT_NOT_EDITABLE'; end if;
  if p_staff_id is not null and not exists (select 1 from public.staff s where s.id = p_staff_id and s.salon_id = v_salon) then raise exception 'STAFF_NOT_FOUND'; end if;
  if p_start <> v.scheduled_start or p_end <> v.scheduled_end then
    perform public.pet_daycare_check_slot(v_salon, v.pet_id, p_start, p_end, v.id);
  end if;
  update public.pet_daycare_visits
     set scheduled_start = p_start, scheduled_end = p_end, units = public.pet_daycare_units(v.plan, p_start, p_end),
         assigned_staff_id = p_staff_id, customer_instructions = nullif(btrim(coalesce(p_instructions, '')), ''),
         notes = nullif(btrim(coalesce(p_notes, '')), '')
   where id = p_id and salon_id = v_salon;
exception when exclusion_violation then raise exception 'VISIT_CONFLICT_PET';
end;
$$;

-- 3. Daycare billing preview for a chosen pick-up time.
create or replace function public.pet_daycare_billing(p_visit_id uuid, p_pickup_at timestamptz default null)
returns table (
  status text, plan text, service_name text, unit_price integer, units integer, base_total bigint,
  late_fee_enabled boolean, late_hours integer, late_unit_price integer, late_total bigint, total bigint,
  scheduled_end timestamptz, collected_at timestamptz, grace_minutes integer, minutes_overdue integer,
  invoice_id uuid, invoice_number text
)
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare
  v_salon uuid := auth_salon_id(); v public.pet_daycare_visits%rowtype; c public.pet_daycare_settings%rowtype;
  v_ref timestamptz; v_over integer; v_late integer := 0; v_lp integer := 0;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into v from public.pet_daycare_visits where id = p_visit_id and salon_id = v_salon;
  if not found then raise exception 'VISIT_NOT_FOUND'; end if;
  select * into c from public.pet_daycare_settings where salon_id = v_salon;
  v_ref := coalesce(v.collected_at, p_pickup_at, now());
  v_over := greatest(0, floor(extract(epoch from (v_ref - v.scheduled_end)) / 60)::int);
  if coalesce(c.late_fee_enabled, false) and c.hourly_service_id is not null then
    select s.price into v_lp from public.pet_services s where s.id = c.hourly_service_id and s.salon_id = v_salon;
    v_lp := coalesce(v_lp, 0);
    v_late := least(24, ceil(greatest(0, v_over - c.overdue_grace_minutes) / 60.0)::int);
  end if;
  return query
    select v.status::text, v.plan::text, v.service_name::text, v.unit_price, v.units, v.units::bigint * v.unit_price,
           coalesce(c.late_fee_enabled, false), v_late, v_lp, v_late::bigint * v_lp,
           v.units::bigint * v.unit_price + v_late::bigint * v_lp,
           v.scheduled_end, v.collected_at, coalesce(c.overdue_grace_minutes, 0), v_over, i.id, i.invoice_number::text
      from (select 1) x
      left join public.pet_invoices i on i.salon_id = v_salon and i.daycare_visit_id = p_visit_id and i.status <> 'void';
end;
$$;

-- 4. Daycare: bill at any stage, with the real drop-off and pick-up.
create or replace function public.pet_daycare_checkout(
  p_idempotency_key uuid, p_visit_id uuid, p_late_hours integer default null, p_discount_type text default 'amount',
  p_discount_value numeric default 0, p_due_date date default null, p_notes text default null,
  p_dropoff_at timestamptz default null, p_pickup_at timestamptz default null, p_complete boolean default true
) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_salon uuid := auth_salon_id(); v public.pet_daycare_visits%rowtype; c public.pet_daycare_settings%rowtype;
  v_existing uuid; v_id uuid; v_ref timestamptz := now(); v_over integer; v_max integer := 0; v_late integer; v_lp integer := 0;
  v_late_svc uuid; v_subtotal bigint; v_discount bigint := 0; v_total bigint; v_tax_enabled boolean := false;
  v_tax_rate integer := 0; v_tax_amount bigint := 0; v_next integer; v_number text; v_note text; v_constraint text;
  v_drop timestamptz; v_pick timestamptz; v_actor uuid; v_inv uuid; v_done boolean := coalesce(p_complete, true);
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_idempotency_key is null then raise exception 'INVALID_KEY'; end if;
  select id into v_existing from public.pet_invoices where salon_id = v_salon and idempotency_key = p_idempotency_key;
  if found then return v_existing; end if;

  select * into v from public.pet_daycare_visits where id = p_visit_id and salon_id = v_salon for update;
  if not found then raise exception 'VISIT_NOT_FOUND'; end if;
  -- A visit can be billed at any point: booked, on site, ready, or already collected. Only cancelled / no-show cannot.
  if v.status not in ('booked', 'checked-in', 'in-daycare', 'ready-for-pickup', 'completed') then raise exception 'VISIT_NOT_READY'; end if;

  -- Real arrival and departure (only when this call collects the pet). They default to what is on record, or the
  -- booking, or now; they may be entered after the fact but never in the future, and drop-off must be before pick-up.
  if v.status <> 'completed' and v_done then
    v_pick := coalesce(p_pickup_at, now());
    v_drop := coalesce(p_dropoff_at, v.checked_in_at, least(v.scheduled_start, v_pick));
    if v_pick > now() + interval '5 minutes' or v_drop > now() + interval '5 minutes' or v_drop > v_pick
       or (p_dropoff_at is not null and p_pickup_at is not null and p_dropoff_at >= p_pickup_at) then
      raise exception 'INVALID_TIMES';
    end if;
  end if;

  select i.id into v_inv from public.pet_invoices i where i.salon_id = v_salon and i.daycare_visit_id = p_visit_id and i.status <> 'void' limit 1;
  if found then
    -- Billed earlier (before pick-up). Collecting the pet now only records the pick-up; it never bills twice.
    if v.status = 'completed' or not v_done then raise exception 'VISIT_ALREADY_INVOICED'; end if;
    v_actor := public.pet_daycare_actor(v_salon);
    update public.pet_daycare_visits
       set status = 'completed', checked_in_at = coalesce(p_dropoff_at, checked_in_at, v_drop), checked_in_by = coalesce(checked_in_by, v_actor),
           ready_at = coalesce(ready_at, v_pick), collected_at = v_pick, collected_by = v_actor
     where id = p_visit_id and salon_id = v_salon;
    return v_inv;
  end if;

  if v.status = 'completed' then v_ref := v.collected_at;
  elsif v_done then v_ref := v_pick;
  else v_ref := v.scheduled_end; end if; -- billed before pick-up: the booked visit only, no late charge yet
  if v.service_id is null then raise exception 'VISIT_SERVICE_MISSING'; end if;

  select * into c from public.pet_daycare_settings where salon_id = v_salon;
  v_over := greatest(0, floor(extract(epoch from (v_ref - v.scheduled_end)) / 60)::int);
  if coalesce(c.late_fee_enabled, false) and c.hourly_service_id is not null then
    select s.price into v_lp from public.pet_services s where s.id = c.hourly_service_id and s.salon_id = v_salon;
    v_lp := coalesce(v_lp, 0); v_late_svc := c.hourly_service_id;
    v_max := least(24, ceil(greatest(0, v_over - c.overdue_grace_minutes) / 60.0)::int);
  end if;
  v_late := coalesce(p_late_hours, v_max);
  if v_late < 0 or v_late > v_max then raise exception 'INVALID_LATE_HOURS'; end if;
  if v_lp = 0 then v_late := 0; end if;

  v_subtotal := v.units::bigint * v.unit_price + v_late::bigint * v_lp;
  if p_discount_type = 'percent' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value > 100 then raise exception 'INVALID_DISCOUNT'; end if;
    v_discount := round(v_subtotal * p_discount_value / 100.0);
  elsif p_discount_type = 'amount' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value <> trunc(p_discount_value) or p_discount_value > v_subtotal then raise exception 'INVALID_DISCOUNT'; end if;
    v_discount := p_discount_value;
  else raise exception 'INVALID_DISCOUNT';
  end if;
  v_total := v_subtotal - v_discount;

  if v.status <> 'completed' and v_done then
    v_actor := public.pet_daycare_actor(v_salon);
    update public.pet_daycare_visits
       set status = 'completed', checked_in_at = coalesce(p_dropoff_at, checked_in_at, v_drop), checked_in_by = coalesce(checked_in_by, v_actor),
           ready_at = coalesce(ready_at, v_pick), collected_at = v_pick, collected_by = v_actor
     where id = p_visit_id and salon_id = v_salon;
  end if;
  if v_total = 0 then return null; end if;

  select ss.tax_enabled, ss.tax_rate, ss.next_invoice_number into v_tax_enabled, v_tax_rate, v_next
    from public.salon_settings ss where ss.salon_id = v_salon for update;
  if not found then raise exception 'SETTINGS_MISSING'; end if;
  if v_tax_enabled then v_tax_amount := v_total - round(v_total / (1 + v_tax_rate / 100.0)); else v_tax_rate := 0; end if;
  v_number := 'INV-' || lpad(v_next::text, 4, '0');
  update public.salon_settings set next_invoice_number = v_next + 1 where salon_id = v_salon;

  v_note := 'Daycare ' || to_char(v.scheduled_start at time zone 'Africa/Nairobi', 'YYYY-MM-DD HH24:MI') || ' to '
            || to_char(v.scheduled_end at time zone 'Africa/Nairobi', 'HH24:MI')
            || case when v_late > 0 then ', ' || v_late || ' late hour(s)' else '' end
            || case when v_late < v_max then ' (late charge reduced from ' || v_max || ' hour(s))' else '' end
            || coalesce(E'\n' || nullif(btrim(coalesce(p_notes, '')), ''), '');

  insert into public.pet_invoices (salon_id, customer_id, pet_id, booking_id, daycare_visit_id, invoice_number, idempotency_key, status,
      subtotal, discount_amount, total, tax_enabled, tax_rate, tax_amount, amount_paid, due_date, notes, service_date)
  values (v_salon, v.customer_id, v.pet_id, null, p_visit_id, v_number, p_idempotency_key, 'issued',
      v_subtotal, v_discount, v_total, v_tax_enabled, v_tax_rate, v_tax_amount, 0, p_due_date, v_note,
      (v.scheduled_start at time zone 'Africa/Nairobi')::date)
  returning id into v_id;
  if v.units * v.unit_price > 0 then
    insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
    values (v_salon, v_id, v.service_id, v.service_name, v.units, v.unit_price, v.units * v.unit_price);
  end if;
  if v_late > 0 then
    insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
    values (v_salon, v_id, v_late_svc, 'Daycare - late pickup (per hour)', v_late, v_lp, v_late * v_lp);
  end if;
  return v_id;
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  if v_constraint = 'pet_invoices_idempotency_uidx' then
    select id into v_existing from public.pet_invoices where salon_id = v_salon and idempotency_key = p_idempotency_key;
    if found then return v_existing; end if;
  end if;
  if v_constraint = 'pet_invoices_daycare_live_uidx' then raise exception 'VISIT_ALREADY_INVOICED'; end if;
  raise;
end;
$$;

-- 5. Boarding: invoice before check-out.
create or replace function public.pet_invoice_stay(
  p_idempotency_key uuid,
  p_stay_id uuid,
  p_late_days integer default null,
  p_discount_type text default 'amount',
  p_discount_value numeric default 0,
  p_due_date date default null,
  p_notes text default null
) returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_salon uuid := auth_salon_id();
  v_id uuid;
  v_existing uuid;
  v_s public.pet_boarding_stays%rowtype;
  v_n integer;
  v_late_max integer;
  v_late integer;
  v_subtotal bigint;
  v_discount bigint := 0;
  v_total bigint;
  v_tax_enabled boolean := false;
  v_tax_rate integer := 0;
  v_tax_amount bigint := 0;
  v_next integer;
  v_number text;
  v_left integer;
  v_chunk integer;
  v_constraint text;
  v_note text;
  v_out_date date;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_idempotency_key is null then raise exception 'INVALID_KEY'; end if;

  select id into v_existing from public.pet_invoices where salon_id = v_salon and idempotency_key = p_idempotency_key;
  if found then return v_existing; end if;

  select * into v_s from public.pet_boarding_stays where id = p_stay_id and salon_id = v_salon for update;
  if not found then raise exception 'STAY_NOT_FOUND'; end if;
  -- A stay can be invoiced while it is reserved, occupied or after check-out. Only a cancelled stay cannot.
  if v_s.status = 'cancelled' then raise exception 'STAY_NOT_CHECKED_OUT'; end if;
  if v_s.service_id is null then raise exception 'STAY_SERVICE_MISSING'; end if;
  if coalesce(v_s.nightly_rate, 0) <= 0 then raise exception 'STAY_NO_RATE'; end if;
  if exists (select 1 from public.pet_invoices where salon_id = v_salon and stay_id = p_stay_id and status not in ('void', 'refunded')) then
    raise exception 'STAY_ALREADY_INVOICED';
  end if;

  v_n := greatest(1, v_s.check_out_on - v_s.check_in_on);
  v_late_max := public.pet_stay_late_days(v_s.checked_out_at, v_s.check_out_on);
  v_late := coalesce(p_late_days, v_late_max);
  if v_late < 0 or v_late > v_late_max then raise exception 'INVALID_LATE_DAYS'; end if;

  v_subtotal := (v_n + v_late)::bigint * v_s.nightly_rate;
  if v_subtotal > 1000000000 then raise exception 'AMOUNT_TOO_LARGE'; end if;

  if p_discount_type = 'percent' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value > 100 then raise exception 'INVALID_DISCOUNT'; end if;
    v_discount := round(v_subtotal * p_discount_value / 100.0);
  elsif p_discount_type = 'amount' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value <> trunc(p_discount_value) or p_discount_value > v_subtotal then
      raise exception 'INVALID_DISCOUNT';
    end if;
    v_discount := p_discount_value;
  else
    raise exception 'INVALID_DISCOUNT';
  end if;
  v_total := v_subtotal - v_discount;

  select ss.tax_enabled, ss.tax_rate, ss.next_invoice_number into v_tax_enabled, v_tax_rate, v_next
    from public.salon_settings ss where ss.salon_id = v_salon for update;
  if not found then raise exception 'SETTINGS_MISSING'; end if;
  if v_tax_enabled then
    v_tax_amount := v_total - round(v_total / (1 + v_tax_rate / 100.0));
  else
    v_tax_rate := 0;
  end if;

  v_number := 'INV-' || lpad(v_next::text, 4, '0');
  update public.salon_settings set next_invoice_number = v_next + 1 where salon_id = v_salon;

  v_out_date := (v_s.checked_out_at at time zone 'Africa/Nairobi')::date;
  v_note := 'Boarding ' || v_s.check_in_on || ' to ' || v_s.check_out_on || ' (' || v_n || case when v_n = 1 then ' night' else ' nights' end
            || case when v_out_date is not null then '), collected ' || v_out_date else '), not yet collected' end
            || case when v_late > 0 then ', ' || v_late || case when v_late = 1 then ' day' else ' days' end || ' late' else '' end
            || case when v_late < v_late_max then ' (late charge reduced from ' || v_late_max || ' day(s))' else '' end;
  v_note := v_note || coalesce(E'\n' || nullif(btrim(coalesce(p_notes, '')), ''), '');

  insert into public.pet_invoices (salon_id, customer_id, pet_id, booking_id, stay_id, invoice_number, idempotency_key, status,
    subtotal, discount_amount, total, tax_enabled, tax_rate, tax_amount, amount_paid, due_date, notes, service_date)
  values (v_salon, v_s.customer_id, v_s.pet_id, null, p_stay_id, v_number, p_idempotency_key, 'issued',
    v_subtotal, v_discount, v_total, v_tax_enabled, v_tax_rate, v_tax_amount, 0, p_due_date, v_note,
    least(coalesce(v_out_date, v_s.check_out_on), (now() at time zone 'Africa/Nairobi')::date))
  returning id into v_id;

  -- Booked nights (a line holds at most 100, so a long stay is split), then late nights.
  v_left := v_n;
  while v_left > 0 loop
    v_chunk := least(100, v_left);
    insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
    values (v_salon, v_id, v_s.service_id, v_s.service_name, v_chunk, v_s.nightly_rate, v_chunk * v_s.nightly_rate);
    v_left := v_left - v_chunk;
  end loop;
  v_left := v_late;
  while v_left > 0 loop
    v_chunk := least(100, v_left);
    insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
    values (v_salon, v_id, v_s.service_id, v_s.service_name || ' - late collection', v_chunk, v_s.nightly_rate, v_chunk * v_s.nightly_rate);
    v_left := v_left - v_chunk;
  end loop;

  return v_id;
exception
  when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'pet_invoices_idempotency_uidx' then
      select id into v_existing from public.pet_invoices where salon_id = v_salon and idempotency_key = p_idempotency_key;
      if found then return v_existing; end if;
    end if;
    if v_constraint = 'pet_invoices_stay_live_uidx' then raise exception 'STAY_ALREADY_INVOICED'; end if;
    raise;
end;
$$;

create or replace function public.pet_stay_billing(p_stay_id uuid)
returns table (
  status text, nights integer, late_days integer, nightly_rate integer,
  service_name text, nights_total bigint, late_total bigint, total bigint,
  checked_out_on date, invoice_id uuid, invoice_number text
)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_salon uuid := auth_salon_id();
  v_s public.pet_boarding_stays%rowtype;
  v_n integer;
  v_late integer;
  v_rate integer;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into v_s from public.pet_boarding_stays where id = p_stay_id and salon_id = v_salon;
  if not found then raise exception 'STAY_NOT_FOUND'; end if;
  v_n := greatest(1, v_s.check_out_on - v_s.check_in_on);
  v_late := public.pet_stay_late_days(v_s.checked_out_at, v_s.check_out_on); -- late days only exist once the pet has been collected
  v_rate := coalesce(v_s.nightly_rate, 0);
  return query
    select v_s.status::text, v_n, v_late, v_rate, v_s.service_name::text,
           v_n::bigint * v_rate, v_late::bigint * v_rate, (v_n + v_late)::bigint * v_rate,
           ((coalesce(v_s.checked_out_at, now())) at time zone 'Africa/Nairobi')::date,
           i.id, i.invoice_number::text
      from (select 1) x
      left join public.pet_invoices i
        on i.salon_id = v_salon and i.stay_id = p_stay_id and i.status not in ('void', 'refunded');
end;
$$;

-- Grants: default privileges expose new functions to anon, so revoke then grant narrowly (see migrations/README).
revoke execute on function public.pet_create_invoice(uuid, uuid, uuid, uuid, jsonb, text, numeric, date, text, jsonb, date) from public, anon;
revoke execute on function public.pet_daycare_checkout(uuid, uuid, integer, text, numeric, date, text, timestamptz, timestamptz, boolean) from public, anon;
revoke execute on function public.pet_daycare_billing(uuid, timestamptz) from public, anon;
grant execute on function public.pet_create_invoice(uuid, uuid, uuid, uuid, jsonb, text, numeric, date, text, jsonb, date) to authenticated;
grant execute on function public.pet_daycare_checkout(uuid, uuid, integer, text, numeric, date, text, timestamptz, timestamptz, boolean) to authenticated;
grant execute on function public.pet_daycare_billing(uuid, timestamptz) to authenticated;
