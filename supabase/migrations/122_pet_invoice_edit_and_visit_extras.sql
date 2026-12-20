-- 122_pet_invoice_edit_and_visit_extras.sql
--
-- Trimora Pet -- (1) correct an invoice after it has been prepared, (2) add extra services (groom, nail
-- clipping, anything from the service list) to a boarding stay or a daycare visit so they land on the bill.
-- Asked for by Pawpals: "editing an invoice when I've already prepared but realised it needs a correction" and
-- "some pets come for boarding but need extra services like groom, nail clipping ... I don't know how to include
-- that if an invoice is purely boarding ... on the daycare as well".
--
-- WHAT WAS MISSING:
--   * An invoice could only be created, paid, voided, refunded or deleted. Fixing a wrong quantity, a forgotten
--     service or a wrong discount meant voiding and starting again (impossible once a payment was taken).
--   * A stay or daycare visit could only be billed for its own booked days / hours. There was nowhere to record
--     that the pet also had a groom or a nail clip, so staff billed it separately or not at all.
--
-- WHAT THIS ADDS:
--   pet_visit_extras           extra services on a stay or visit: name and price as they were when added, quantity,
--                              the day it was done, an optional note. Billed state = linked to a live invoice line.
--   pet_add_visit_extra(...)   Grooming and Add-on services only (boarding and daycare rates are the stay itself).
--                              If the stay / visit already has an unpaid or part-paid invoice, the line is added to
--                              that invoice at once. If the invoice is fully paid it stays unbilled for pet_invoice_unbilled_extras.
--   pet_remove_visit_extra(id) unbilled: just removed. On an unpaid / part-paid invoice: the invoice line goes too and
--                              the invoice is re-totalled. On a fully paid invoice: refused (refund instead).
--   pet_invoice_unbilled_extras(...)  one separate invoice for extras added after the main invoice was paid.
--   pet_edit_invoice(...)      replaces the lines of an UNPAID or PART-PAID invoice. Existing lines keep the price they
--                              had; new lines take today's catalogue price. Quantities, removals, additions, discount,
--                              due date, notes and service date can change. A reason is required and a before / after
--                              copy is kept in pet_invoice_edits. The total can never drop below what was already paid.
--                              Product lines put stock back or take more out, one ledger row each. VAT uses the rate the
--                              invoice was made with, so switching VAT on or off later never rewrites old invoices.
--   pet_invoice_stay / pet_daycare_checkout now add any unbilled extras to the bill they create.
--
-- NOT CHANGED: payments, refunds, voiding, deleting, numbering, loyalty (points are still earned once, when an invoice
-- becomes paid, on its final total), tenant scoping. A fully paid invoice cannot be edited (refund it or bill the extra
-- separately), so points can never be earned twice.
--
-- ROLLBACK: re-run pet_invoice_stay and pet_daycare_checkout from 120, then
--   drop function public.pet_edit_invoice(uuid, jsonb, text, numeric, date, text, date, text);
--   drop function public.pet_invoice_unbilled_extras(uuid, text, uuid, text, numeric, date, text);
--   drop function public.pet_remove_visit_extra(uuid); drop function public.pet_add_visit_extra(text, uuid, uuid, integer, date, text);
--   drop function public.pet__invoice_retotal(uuid, uuid, bigint); drop function public.pet_extra_unbilled(uuid);
--   drop table public.pet_invoice_edits; drop table public.pet_visit_extras;

create table public.pet_visit_extras (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  source_type text not null check (source_type in ('stay', 'daycare')),
  stay_id uuid references public.pet_boarding_stays(id) on delete cascade,
  daycare_visit_id uuid references public.pet_daycare_visits(id) on delete cascade,
  service_id uuid not null references public.pet_services(id) on delete restrict,
  description text not null check (btrim(description) <> ''),
  quantity integer not null check (quantity between 1 and 100),
  unit_price integer not null check (unit_price >= 0),
  performed_on date not null,
  note text check (note is null or char_length(note) <= 200),
  invoice_line_id uuid references public.pet_invoice_lines(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint pet_visit_extras_one_source check (
    (source_type = 'stay' and stay_id is not null and daycare_visit_id is null)
    or (source_type = 'daycare' and daycare_visit_id is not null and stay_id is null))
);
create index pet_visit_extras_stay_idx on public.pet_visit_extras (salon_id, stay_id) where stay_id is not null;
create index pet_visit_extras_daycare_idx on public.pet_visit_extras (salon_id, daycare_visit_id) where daycare_visit_id is not null;
create index pet_visit_extras_line_idx on public.pet_visit_extras (invoice_line_id) where invoice_line_id is not null;

create table public.pet_invoice_edits (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  invoice_id uuid not null references public.pet_invoices(id) on delete cascade,
  reason text not null check (btrim(reason) <> '' and char_length(reason) <= 200),
  before_total integer not null,
  after_total integer not null,
  before_lines jsonb not null,
  after_lines jsonb not null,
  edited_by_staff uuid references public.staff(id) on delete set null,
  edited_at timestamptz not null default now()
);
create index pet_invoice_edits_invoice_idx on public.pet_invoice_edits (salon_id, invoice_id, edited_at desc);

create trigger pet_visit_extras_audit after insert or update or delete on public.pet_visit_extras
  for each row execute function public.pet_audit_row();
create trigger pet_invoice_edits_audit after insert or update or delete on public.pet_invoice_edits
  for each row execute function public.pet_audit_row();

alter table public.pet_visit_extras enable row level security;
alter table public.pet_invoice_edits enable row level security;
create policy "pet_visit_extras_select_own_salon" on public.pet_visit_extras for select to authenticated using (salon_id = auth_salon_id());
create policy "pet_invoice_edits_select_own_salon" on public.pet_invoice_edits for select to authenticated using (salon_id = auth_salon_id());
revoke all on public.pet_visit_extras from anon, authenticated;
revoke all on public.pet_invoice_edits from anon, authenticated;
grant select on public.pet_visit_extras to authenticated;
grant select on public.pet_invoice_edits to authenticated;

-- An extra counts as unbilled when it is on no invoice line, or only on a void / refunded invoice.
create or replace function public.pet_extra_unbilled(p_line uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_line is null or not exists (
    select 1 from public.pet_invoice_lines l join public.pet_invoices i on i.id = l.invoice_id
     where l.id = p_line and i.status not in ('void', 'refunded'))
$$;

-- Internal: recompute subtotal, discount, total, VAT and status of an invoice from its lines. VAT uses the rate the
-- invoice itself carries. The discount is kept (capped at the new subtotal) unless a new one is passed.
create or replace function public.pet__invoice_retotal(p_salon uuid, p_invoice uuid, p_discount bigint default null)
returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  i public.pet_invoices%rowtype; v_sub bigint; v_disc bigint; v_total bigint; v_tax bigint := 0; v_status text;
begin
  select * into i from public.pet_invoices where id = p_invoice and salon_id = p_salon for update;
  if not found then raise exception 'INVOICE_NOT_FOUND'; end if;
  select coalesce(sum(l.line_total), 0) into v_sub from public.pet_invoice_lines l where l.invoice_id = p_invoice and l.salon_id = p_salon;
  if v_sub > 1000000000 then raise exception 'AMOUNT_TOO_LARGE'; end if;
  v_disc := least(coalesce(p_discount, i.discount_amount), v_sub);
  v_total := v_sub - v_disc;
  if v_total < i.amount_paid then raise exception 'EDIT_BELOW_PAID'; end if;
  if i.tax_enabled then v_tax := v_total - round(v_total / (1 + i.tax_rate / 100.0)); end if;
  v_status := case when v_total = i.amount_paid then 'paid' when i.amount_paid > 0 then 'partial' else 'issued' end;
  update public.pet_invoices
     set subtotal = v_sub, discount_amount = v_disc, total = v_total, tax_amount = v_tax, status = v_status,
         paid_at = case when v_status = 'paid' then coalesce(i.paid_at, now()) else null end
   where id = p_invoice and salon_id = p_salon;
end;
$$;

-- Add an extra service to a boarding stay or a daycare visit.
create or replace function public.pet_add_visit_extra(
  p_source_type text, p_source_id uuid, p_service_id uuid, p_quantity integer default 1,
  p_performed_on date default null, p_note text default null
) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_salon uuid := auth_salon_id();
  v_today date := (now() at time zone 'Africa/Nairobi')::date;
  v_on date; v_pet uuid; v_status text; v_species text; v_svc record; v_id uuid; v_inv record; v_line uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 100 then raise exception 'INVALID_LINES'; end if;
  if v_note is not null and char_length(v_note) > 200 then raise exception 'INVALID_NOTES'; end if;
  v_on := coalesce(p_performed_on, v_today);
  if v_on > v_today or v_on < v_today - 730 then raise exception 'INVALID_SERVICE_DATE'; end if;

  if p_source_type = 'stay' then
    select b.pet_id, b.status into v_pet, v_status from public.pet_boarding_stays b where b.id = p_source_id and b.salon_id = v_salon for update;
    if not found then raise exception 'STAY_NOT_FOUND'; end if;
    if v_status = 'cancelled' then raise exception 'EXTRA_SOURCE_CLOSED'; end if;
  elsif p_source_type = 'daycare' then
    select d.pet_id, d.status into v_pet, v_status from public.pet_daycare_visits d where d.id = p_source_id and d.salon_id = v_salon for update;
    if not found then raise exception 'VISIT_NOT_FOUND'; end if;
    if v_status in ('cancelled', 'no-show') then raise exception 'EXTRA_SOURCE_CLOSED'; end if;
  else
    raise exception 'INVALID_LINES';
  end if;

  select p.species into v_species from public.pet_pets p where p.id = v_pet and p.salon_id = v_salon;
  select s.name, s.price, s.species into v_svc from public.pet_services s
   where s.id = p_service_id and s.salon_id = v_salon and s.active and s.category in ('Grooming', 'Add-on');
  if not found then raise exception 'SERVICE_NOT_FOUND'; end if;
  if cardinality(v_svc.species) > 0 and not (v_species = any (v_svc.species)) then raise exception 'SERVICE_SPECIES_MISMATCH'; end if;

  insert into public.pet_visit_extras (salon_id, source_type, stay_id, daycare_visit_id, service_id, description, quantity, unit_price, performed_on, note)
  values (v_salon, p_source_type, case when p_source_type = 'stay' then p_source_id end, case when p_source_type = 'daycare' then p_source_id end,
          p_service_id, v_svc.name, p_quantity, v_svc.price, v_on, v_note)
  returning id into v_id;

  -- Already invoiced and not fully paid: put the line on that invoice now, so nothing is forgotten.
  select i.id, i.status into v_inv from public.pet_invoices i
   where i.salon_id = v_salon and i.status not in ('void', 'refunded')
     and ((p_source_type = 'stay' and i.stay_id = p_source_id) or (p_source_type = 'daycare' and i.daycare_visit_id = p_source_id))
   limit 1 for update;
  if found and v_inv.status in ('issued', 'partial') then
    insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
    values (v_salon, v_inv.id, p_service_id, v_svc.name, p_quantity, v_svc.price, p_quantity * v_svc.price)
    returning id into v_line;
    update public.pet_visit_extras set invoice_line_id = v_line where id = v_id;
    perform public.pet__invoice_retotal(v_salon, v_inv.id);
  end if;
  return v_id;
end;
$$;

create or replace function public.pet_remove_visit_extra(p_extra_id uuid) returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_salon uuid := auth_salon_id(); v_x public.pet_visit_extras%rowtype; v_inv record;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into v_x from public.pet_visit_extras where id = p_extra_id and salon_id = v_salon for update;
  if not found then raise exception 'EXTRA_NOT_FOUND'; end if;
  if v_x.invoice_line_id is not null then
    select i.id, i.status into v_inv from public.pet_invoice_lines l join public.pet_invoices i on i.id = l.invoice_id where l.id = v_x.invoice_line_id;
    if found and v_inv.status = 'paid' then raise exception 'EXTRA_BILLED_PAID'; end if;
    if found and v_inv.status in ('issued', 'partial') then
      if exists (select 1 from public.salon_mpesa_payments where pet_invoice_id = v_inv.id and salon_id = v_salon and status = 'pending') then
        raise exception 'INVOICE_HAS_PENDING_MPESA';
      end if;
      delete from public.pet_visit_extras where id = p_extra_id;
      delete from public.pet_invoice_lines where id = v_x.invoice_line_id and salon_id = v_salon;
      perform public.pet__invoice_retotal(v_salon, v_inv.id);
      return;
    end if;
  end if;
  delete from public.pet_visit_extras where id = p_extra_id and salon_id = v_salon;
end;
$$;

-- One separate invoice for the extras added after the main invoice was fully paid.
create or replace function public.pet_invoice_unbilled_extras(
  p_idempotency_key uuid, p_source_type text, p_source_id uuid,
  p_discount_type text default 'amount', p_discount_value numeric default 0, p_due_date date default null, p_notes text default null
) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_salon uuid := auth_salon_id();
  v_today date := (now() at time zone 'Africa/Nairobi')::date;
  v_existing uuid; v_cust uuid; v_pet uuid; v_inv_status text; v_sub bigint := 0; v_disc bigint := 0; v_total bigint;
  v_tax_enabled boolean := false; v_tax_rate integer := 0; v_tax bigint := 0; v_next integer; v_id uuid; v_line uuid; v_x record;
  v_last date; v_constraint text;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_idempotency_key is null then raise exception 'INVALID_KEY'; end if;
  select id into v_existing from public.pet_invoices where salon_id = v_salon and idempotency_key = p_idempotency_key;
  if found then return v_existing; end if;

  if p_source_type = 'stay' then
    select b.customer_id, b.pet_id into v_cust, v_pet from public.pet_boarding_stays b where b.id = p_source_id and b.salon_id = v_salon for update;
    if not found then raise exception 'STAY_NOT_FOUND'; end if;
  elsif p_source_type = 'daycare' then
    select d.customer_id, d.pet_id into v_cust, v_pet from public.pet_daycare_visits d where d.id = p_source_id and d.salon_id = v_salon for update;
    if not found then raise exception 'VISIT_NOT_FOUND'; end if;
  else
    raise exception 'INVALID_LINES';
  end if;

  -- Only when the main invoice is already fully paid. Otherwise the extras belong on the main bill.
  select i.status into v_inv_status from public.pet_invoices i
   where i.salon_id = v_salon and i.status not in ('void', 'refunded')
     and ((p_source_type = 'stay' and i.stay_id = p_source_id) or (p_source_type = 'daycare' and i.daycare_visit_id = p_source_id)) limit 1;
  if found and v_inv_status <> 'paid' then raise exception 'EXTRAS_BILL_WITH_MAIN'; end if;

  select coalesce(sum(x.quantity::bigint * x.unit_price), 0), max(x.performed_on) into v_sub, v_last
    from public.pet_visit_extras x
   where x.salon_id = v_salon and public.pet_extra_unbilled(x.invoice_line_id)
     and ((p_source_type = 'stay' and x.stay_id = p_source_id) or (p_source_type = 'daycare' and x.daycare_visit_id = p_source_id));
  if v_last is null then raise exception 'NOTHING_TO_BILL'; end if;
  if v_sub > 1000000000 then raise exception 'AMOUNT_TOO_LARGE'; end if;

  if p_discount_type = 'percent' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value > 100 then raise exception 'INVALID_DISCOUNT'; end if;
    v_disc := round(v_sub * p_discount_value / 100.0);
  elsif p_discount_type = 'amount' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value <> trunc(p_discount_value) or p_discount_value > v_sub then raise exception 'INVALID_DISCOUNT'; end if;
    v_disc := p_discount_value;
  else
    raise exception 'INVALID_DISCOUNT';
  end if;
  v_total := v_sub - v_disc;

  select ss.tax_enabled, ss.tax_rate, ss.next_invoice_number into v_tax_enabled, v_tax_rate, v_next
    from public.salon_settings ss where ss.salon_id = v_salon for update;
  if not found then raise exception 'SETTINGS_MISSING'; end if;
  if v_tax_enabled then v_tax := v_total - round(v_total / (1 + v_tax_rate / 100.0)); else v_tax_rate := 0; end if;
  update public.salon_settings set next_invoice_number = v_next + 1 where salon_id = v_salon;

  insert into public.pet_invoices (salon_id, customer_id, pet_id, booking_id, invoice_number, idempotency_key, status,
    subtotal, discount_amount, total, tax_enabled, tax_rate, tax_amount, amount_paid, due_date, notes, service_date)
  values (v_salon, v_cust, v_pet, null, 'INV-' || lpad(v_next::text, 4, '0'), p_idempotency_key, 'issued',
    v_sub, v_disc, v_total, v_tax_enabled, v_tax_rate, v_tax, 0, p_due_date,
    coalesce(nullif(btrim(coalesce(p_notes, '')), ''), 'Extra services'), least(v_last, v_today))
  returning id into v_id;

  for v_x in select * from public.pet_visit_extras x
              where x.salon_id = v_salon and public.pet_extra_unbilled(x.invoice_line_id)
                and ((p_source_type = 'stay' and x.stay_id = p_source_id) or (p_source_type = 'daycare' and x.daycare_visit_id = p_source_id))
              order by x.created_at, x.id loop
    insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
    values (v_salon, v_id, v_x.service_id, v_x.description, v_x.quantity, v_x.unit_price, v_x.quantity * v_x.unit_price) returning id into v_line;
    update public.pet_visit_extras set invoice_line_id = v_line where id = v_x.id;
  end loop;
  return v_id;
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  if v_constraint = 'pet_invoices_idempotency_uidx' then
    select id into v_existing from public.pet_invoices where salon_id = v_salon and idempotency_key = p_idempotency_key;
    if found then return v_existing; end if;
  end if;
  raise;
end;
$$;

-- Correct an unpaid or part-paid invoice.
--   p_lines: [{"line_id": "<existing line>", "quantity": n}, {"service_id": "...", "quantity": n}, {"item_id": "...", "quantity": n}]
--            The list is the NEW full set of lines (1 to 40). A line left out is removed.
create or replace function public.pet_edit_invoice(
  p_invoice_id uuid, p_lines jsonb, p_discount_type text default 'amount', p_discount_value numeric default 0,
  p_due_date date default null, p_notes text default null, p_service_date date default null, p_reason text default null
) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_salon uuid := auth_salon_id();
  v_today date := (now() at time zone 'Africa/Nairobi')::date;
  i public.pet_invoices%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_line jsonb; v_qty integer; v_old public.pet_invoice_lines%rowtype; v_svc record; v_itm record;
  v_seen uuid[] := '{}'; v_sub bigint := 0; v_disc bigint := 0; v_total bigint; v_n integer;
  v_before jsonb; v_after jsonb; v_delta integer; v_new_id uuid;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if v_reason is null or char_length(v_reason) > 200 then raise exception 'REASON_REQUIRED'; end if;
  select * into i from public.pet_invoices where id = p_invoice_id and salon_id = v_salon for update;
  if not found then raise exception 'INVOICE_NOT_FOUND'; end if;
  if i.status = 'paid' then raise exception 'INVOICE_PAID_NOT_EDITABLE'; end if;
  if i.status not in ('issued', 'partial') then raise exception 'INVOICE_NOT_EDITABLE'; end if;
  if exists (select 1 from public.salon_mpesa_payments where pet_invoice_id = p_invoice_id and salon_id = v_salon and status = 'pending') then
    raise exception 'INVOICE_HAS_PENDING_MPESA';
  end if;
  if p_service_date is not null and (p_service_date > v_today or p_service_date < v_today - 730) then raise exception 'INVALID_SERVICE_DATE'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'INVALID_LINES'; end if;
  v_n := jsonb_array_length(p_lines);
  if v_n < 1 or v_n > 40 then raise exception 'INVALID_LINES'; end if;

  v_before := coalesce((select jsonb_agg(jsonb_build_object('description', l.description, 'quantity', l.quantity, 'unit_price', l.unit_price, 'line_total', l.line_total) order by l.created_at, l.id)
                          from public.pet_invoice_lines l where l.invoice_id = p_invoice_id and l.salon_id = v_salon), '[]'::jsonb);

  -- Pass 1: validate every line and total it. Kept lines keep their price; new lines use the catalogue price now.
  for v_line in select * from jsonb_array_elements(p_lines) loop
    begin v_qty := (v_line ->> 'quantity')::integer; exception when others then raise exception 'INVALID_LINES'; end;
    if v_qty is null or v_qty < 1 or v_qty > 100 then raise exception 'INVALID_LINES'; end if;
    if ((v_line ->> 'line_id') is not null)::int + ((v_line ->> 'service_id') is not null)::int + ((v_line ->> 'item_id') is not null)::int <> 1 then
      raise exception 'INVALID_LINES';
    end if;
    if (v_line ->> 'line_id') is not null then
      begin
        select * into v_old from public.pet_invoice_lines l where l.id = (v_line ->> 'line_id')::uuid and l.invoice_id = p_invoice_id and l.salon_id = v_salon;
      exception when others then raise exception 'INVALID_LINES';
      end;
      if not found or v_old.id = any (v_seen) then raise exception 'INVALID_LINES'; end if;
      v_seen := v_seen || v_old.id;
      v_sub := v_sub + v_qty::bigint * v_old.unit_price;
    elsif (v_line ->> 'item_id') is not null then
      begin
        select i2.price into v_itm from public.pet_items i2 where i2.id = (v_line ->> 'item_id')::uuid and i2.salon_id = v_salon and i2.active and i2.kind = 'retail';
      exception when others then raise exception 'INVALID_LINES';
      end;
      if not found then raise exception 'ITEM_NOT_FOUND'; end if;
      v_sub := v_sub + v_qty::bigint * v_itm.price;
    else
      begin
        select s.price into v_svc from public.pet_services s where s.id = (v_line ->> 'service_id')::uuid and s.salon_id = v_salon and s.active;
      exception when others then raise exception 'INVALID_LINES';
      end;
      if not found then raise exception 'SERVICE_NOT_FOUND'; end if;
      v_sub := v_sub + v_qty::bigint * v_svc.price;
    end if;
  end loop;
  if v_sub > 1000000000 then raise exception 'AMOUNT_TOO_LARGE'; end if;

  if p_discount_type = 'percent' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value > 100 then raise exception 'INVALID_DISCOUNT'; end if;
    v_disc := round(v_sub * p_discount_value / 100.0);
  elsif p_discount_type = 'amount' then
    if p_discount_value is null or p_discount_value < 0 or p_discount_value <> trunc(p_discount_value) or p_discount_value > v_sub then raise exception 'INVALID_DISCOUNT'; end if;
    v_disc := p_discount_value;
  else
    raise exception 'INVALID_DISCOUNT';
  end if;
  v_total := v_sub - v_disc;
  if v_total < i.amount_paid then raise exception 'EDIT_BELOW_PAID'; end if;

  -- Pass 2a: lines taken off. Product lines go back into stock; an extra service linked to the line is dropped with it.
  for v_old in select * from public.pet_invoice_lines l where l.invoice_id = p_invoice_id and l.salon_id = v_salon and not (l.id = any (v_seen)) loop
    if v_old.item_id is not null then
      perform public.pet_apply_stock(v_salon, v_old.item_id, v_old.quantity, 'sale_void', 'Invoice edited', 'invoice', p_invoice_id);
    end if;
    delete from public.pet_visit_extras where invoice_line_id = v_old.id and salon_id = v_salon;
    delete from public.pet_invoice_lines where id = v_old.id and salon_id = v_salon;
  end loop;

  -- Pass 2b: kept lines with a new quantity, and brand new lines.
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'quantity')::integer;
    if (v_line ->> 'line_id') is not null then
      select * into v_old from public.pet_invoice_lines l where l.id = (v_line ->> 'line_id')::uuid and l.salon_id = v_salon;
      if v_old.quantity <> v_qty then
        if v_old.item_id is not null then
          v_delta := v_qty - v_old.quantity;
          if v_delta > 0 then perform public.pet_apply_stock(v_salon, v_old.item_id, -v_delta, 'sale', 'Invoice edited', 'invoice', p_invoice_id);
          else perform public.pet_apply_stock(v_salon, v_old.item_id, -v_delta, 'sale_void', 'Invoice edited', 'invoice', p_invoice_id); end if;
        end if;
        update public.pet_invoice_lines set quantity = v_qty, line_total = v_qty * unit_price where id = v_old.id and salon_id = v_salon;
        update public.pet_visit_extras set quantity = v_qty where invoice_line_id = v_old.id and salon_id = v_salon;
      end if;
    elsif (v_line ->> 'item_id') is not null then
      insert into public.pet_invoice_lines (salon_id, invoice_id, item_id, description, quantity, unit_price, line_total)
      select v_salon, p_invoice_id, i2.id, i2.name, v_qty, i2.price, v_qty * i2.price from public.pet_items i2 where i2.id = (v_line ->> 'item_id')::uuid and i2.salon_id = v_salon;
      perform public.pet_apply_stock(v_salon, (v_line ->> 'item_id')::uuid, -v_qty, 'sale', 'Invoice edited', 'invoice', p_invoice_id);
    else
      insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
      select v_salon, p_invoice_id, s.id, s.name, v_qty, s.price, v_qty * s.price from public.pet_services s where s.id = (v_line ->> 'service_id')::uuid and s.salon_id = v_salon;
    end if;
  end loop;

  update public.pet_invoices
     set due_date = p_due_date, notes = nullif(btrim(coalesce(p_notes, '')), ''), service_date = coalesce(p_service_date, service_date)
   where id = p_invoice_id and salon_id = v_salon;
  perform public.pet__invoice_retotal(v_salon, p_invoice_id, v_disc);

  v_after := coalesce((select jsonb_agg(jsonb_build_object('description', l.description, 'quantity', l.quantity, 'unit_price', l.unit_price, 'line_total', l.line_total) order by l.created_at, l.id)
                         from public.pet_invoice_lines l where l.invoice_id = p_invoice_id and l.salon_id = v_salon), '[]'::jsonb);
  insert into public.pet_invoice_edits (salon_id, invoice_id, reason, before_total, after_total, before_lines, after_lines, edited_by_staff)
  values (v_salon, p_invoice_id, v_reason, i.total, (select total from public.pet_invoices where id = p_invoice_id), v_before, v_after, public.pet_daycare_actor(v_salon));
  return p_invoice_id;
end;
$$;

-- Existing functions, rebuilt from their live bodies (120) to include unbilled extras.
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
  v_extras bigint := 0;
  v_x record;
  v_xline uuid;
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

  -- Extra services added to this stay (groom, nail clipping...) that are not on a live invoice yet.
  select coalesce(sum(x.quantity::bigint * x.unit_price), 0) into v_extras
    from public.pet_visit_extras x
   where x.salon_id = v_salon and x.stay_id = p_stay_id and public.pet_extra_unbilled(x.invoice_line_id);
  v_subtotal := (v_n + v_late)::bigint * v_s.nightly_rate + v_extras;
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

  for v_x in select * from public.pet_visit_extras x
              where x.salon_id = v_salon and x.stay_id = p_stay_id and public.pet_extra_unbilled(x.invoice_line_id)
              order by x.created_at, x.id loop
    insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
    values (v_salon, v_id, v_x.service_id, v_x.description, v_x.quantity, v_x.unit_price, v_x.quantity * v_x.unit_price)
    returning id into v_xline;
    update public.pet_visit_extras set invoice_line_id = v_xline where id = v_x.id;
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
  v_extras bigint := 0; v_x record; v_xline uuid;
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

  -- Extra services added to this visit (groom, nail clipping...) that are not on a live invoice yet.
  select coalesce(sum(x.quantity::bigint * x.unit_price), 0) into v_extras
    from public.pet_visit_extras x
   where x.salon_id = v_salon and x.daycare_visit_id = p_visit_id and public.pet_extra_unbilled(x.invoice_line_id);
  v_subtotal := v.units::bigint * v.unit_price + v_late::bigint * v_lp + v_extras;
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
  for v_x in select * from public.pet_visit_extras x
              where x.salon_id = v_salon and x.daycare_visit_id = p_visit_id and public.pet_extra_unbilled(x.invoice_line_id)
              order by x.created_at, x.id loop
    insert into public.pet_invoice_lines (salon_id, invoice_id, service_id, description, quantity, unit_price, line_total)
    values (v_salon, v_id, v_x.service_id, v_x.description, v_x.quantity, v_x.unit_price, v_x.quantity * v_x.unit_price)
    returning id into v_xline;
    update public.pet_visit_extras set invoice_line_id = v_xline where id = v_x.id;
  end loop;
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


-- Grants: callable by signed-in staff only; the two helpers are internal.
revoke execute on function public.pet_extra_unbilled(uuid), public.pet__invoice_retotal(uuid, uuid, bigint) from public, anon, authenticated;
revoke execute on function public.pet_add_visit_extra(text, uuid, uuid, integer, date, text) from public, anon;
revoke execute on function public.pet_remove_visit_extra(uuid) from public, anon;
revoke execute on function public.pet_invoice_unbilled_extras(uuid, text, uuid, text, numeric, date, text) from public, anon;
revoke execute on function public.pet_edit_invoice(uuid, jsonb, text, numeric, date, text, date, text) from public, anon;
grant execute on function public.pet_add_visit_extra(text, uuid, uuid, integer, date, text) to authenticated;
grant execute on function public.pet_remove_visit_extra(uuid) to authenticated;
grant execute on function public.pet_invoice_unbilled_extras(uuid, text, uuid, text, numeric, date, text) to authenticated;
grant execute on function public.pet_edit_invoice(uuid, jsonb, text, numeric, date, text, date, text) to authenticated;
