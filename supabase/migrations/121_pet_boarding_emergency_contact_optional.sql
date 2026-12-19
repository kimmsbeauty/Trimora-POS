-- 121_pet_boarding_emergency_contact_optional.sql
--
-- Trimora Pet -- boarding check-in no longer refuses on the emergency contact.
--
-- WHAT WAS WRONG (reported by Pawpals: "refuses to check in"):
--   1. The number had to match ^[0-9+() -]{6,30}$. A number copied from WhatsApp or a contact card usually
--      carries an invisible character (a no-break space, a left-to-right mark, a zero-width space). It LOOKS
--      like "+254722526897" but fails the test, with a message that lists the allowed characters.
--   2. Name and number had to be given together. Only a name, or only a number, blocked the stay.
--   Both rules were enforced in the screen, in a column CHECK, and in pet_create_stay / pet_update_stay.
--
-- WHAT CHANGES:
--   * public.pet_clean_text(text): trims, turns invisible and control characters into spaces, collapses runs of
--     whitespace, and returns NULL for empty. The stay functions run the contact name and number through it, so a
--     pasted number is simply stored clean instead of being refused.
--   * The emergency contact is fully optional and its two parts are independent (either, both or neither).
--   * The number is free text. INVALID_CONTACT now only means an absurd length (name over 80, number over 40).
--   * The strict column CHECK on pet_boarding_stays.emergency_contact_phone is replaced by a length-only check.
--
-- NOT CHANGED: dates, kennel/house, species guard, rate, medication limit, tenant scoping, anything about billing.
-- Existing stays are untouched (their stored contacts already satisfied the stricter rule).
--
-- ROLLBACK: re-run pet_create_stay from 106 and pet_update_stay from 104, drop function public.pet_clean_text(text),
-- then drop constraint pet_boarding_stays_emergency_phone_len and re-add the old check
--   check (emergency_contact_phone is null or emergency_contact_phone ~ '^[0-9+() -]{6,30}$').

create or replace function public.pet_clean_text(p text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select nullif(btrim(regexp_replace(regexp_replace(coalesce(p, ''),
           E'[\u00A0\u1680\u180E\u2000-\u200F\u2028-\u202F\u205F-\u2064\u3000\uFEFF[:cntrl:]]', ' ', 'g'),
           E'\\s+', ' ', 'g')), '')
$$;
revoke execute on function public.pet_clean_text(text) from public, anon;
grant execute on function public.pet_clean_text(text) to authenticated;

do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.pet_boarding_stays'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%emergency_contact_phone%' loop
    execute format('alter table public.pet_boarding_stays drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.pet_boarding_stays
  add constraint pet_boarding_stays_emergency_phone_len check (emergency_contact_phone is null or char_length(emergency_contact_phone) <= 40);

create or replace function public.pet_create_stay(
  p_customer_id uuid,
  p_pet_id uuid,
  p_kennel_id uuid,
  p_check_in date,
  p_check_out date,
  p_service_id uuid default null,
  p_feeding text default null,
  p_notes text default null,
  p_check_in_now boolean default false,
  p_emergency_name text default null,
  p_emergency_phone text default null,
  p_medication text default null
) returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_salon uuid := auth_salon_id();
  v_id uuid;
  v_name text;
  v_rate integer;
  v_maint boolean;
  v_constraint text;
  v_ename text := public.pet_clean_text(p_emergency_name);
  v_ephone text := public.pet_clean_text(p_emergency_phone);
  v_med text := nullif(btrim(coalesce(p_medication, '')), '');
  v_species text;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_check_in is null or p_check_out is null or p_check_out < p_check_in or p_check_out - p_check_in > 365 then
    raise exception 'INVALID_DATES';
  end if;
  -- The emergency contact is optional, and name and number are independent: either, both or neither.
  -- Only absurd lengths are refused. The number is free text (extensions, notes like "vet" are fine).
  if char_length(coalesce(v_ename, '')) > 80 or char_length(coalesce(v_ephone, '')) > 40 then
    raise exception 'INVALID_CONTACT';
  end if;
  if v_med is not null and char_length(v_med) > 500 then raise exception 'INVALID_NOTES'; end if;
  if not exists (select 1 from public.customers c where c.id = p_customer_id and c.salon_id = v_salon) then
    raise exception 'CUSTOMER_NOT_FOUND';
  end if;
  select p.species into v_species from public.pet_pets p
   where p.id = p_pet_id and p.salon_id = v_salon and p.customer_id = p_customer_id;
  if not found then
    raise exception 'PET_NOT_FOUND';
  end if;
  select k.maintenance into v_maint from public.pet_kennels k where k.id = p_kennel_id and k.salon_id = v_salon;
  if not found then raise exception 'KENNEL_NOT_FOUND'; end if;
  if v_maint then raise exception 'KENNEL_MAINTENANCE'; end if;
  if p_service_id is not null then
    select s.name, s.price into v_name, v_rate
      from public.pet_services s
     where s.id = p_service_id and s.salon_id = v_salon and s.active and s.category = 'Boarding';
    if not found then raise exception 'SERVICE_NOT_FOUND'; end if;
    -- NEW in 106: a service with a species list is only for those species (empty list = all species).
    if exists (select 1 from public.pet_services s
                where s.id = p_service_id and cardinality(s.species) > 0 and not (v_species = any (s.species))) then
      raise exception 'SERVICE_SPECIES_MISMATCH';
    end if;
  end if;

  insert into public.pet_boarding_stays
    (salon_id, customer_id, pet_id, kennel_id, check_in_on, check_out_on, status,
     service_id, service_name, nightly_rate, feeding_notes, care_notes, checked_in_at,
     emergency_contact_name, emergency_contact_phone, medication_notes)
  values
    (v_salon, p_customer_id, p_pet_id, p_kennel_id, p_check_in, p_check_out,
     case when coalesce(p_check_in_now, false) then 'occupied' else 'reserved' end,
     p_service_id, v_name, v_rate,
     nullif(btrim(coalesce(p_feeding, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''),
     case when coalesce(p_check_in_now, false) then now() else null end,
     v_ename, v_ephone, v_med)
  returning id into v_id;
  return v_id;
exception
  when exclusion_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'pet_stays_no_kennel_overlap' then
      raise exception 'STAY_CONFLICT_KENNEL';
    end if;
    raise exception 'STAY_CONFLICT_PET';
end;
$$;

create or replace function public.pet_update_stay(
  p_id uuid,
  p_kennel_id uuid,
  p_check_in date,
  p_check_out date,
  p_feeding text default null,
  p_notes text default null,
  p_emergency_name text default null,
  p_emergency_phone text default null,
  p_medication text default null
) returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_salon uuid := auth_salon_id();
  v_s public.pet_boarding_stays%rowtype;
  v_maint boolean;
  v_constraint text;
  v_ename text;
  v_ephone text;
  v_med text;
begin
  if v_salon is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into v_s from public.pet_boarding_stays where id = p_id and salon_id = v_salon for update;
  if not found then raise exception 'STAY_NOT_FOUND'; end if;
  if v_s.status not in ('reserved', 'occupied') then raise exception 'STAY_NOT_EDITABLE'; end if;
  if p_check_in is null or p_check_out is null or p_check_out < p_check_in or p_check_out - p_check_in > 365 then
    raise exception 'INVALID_DATES';
  end if;
  if v_s.status = 'occupied' and p_check_in <> v_s.check_in_on then
    raise exception 'STAY_CHECKIN_LOCKED';
  end if;
  -- NULL = leave unchanged (so an old screen that doesn't send these can never wipe them);
  -- an empty string clears the value.
  v_ename := case when p_emergency_name is null then v_s.emergency_contact_name else public.pet_clean_text(p_emergency_name) end;
  v_ephone := case when p_emergency_phone is null then v_s.emergency_contact_phone else public.pet_clean_text(p_emergency_phone) end;
  v_med := case when p_medication is null then v_s.medication_notes else nullif(btrim(p_medication), '') end;
  -- The emergency contact is optional, and name and number are independent: either, both or neither.
  -- Only absurd lengths are refused. The number is free text (extensions, notes like "vet" are fine).
  if char_length(coalesce(v_ename, '')) > 80 or char_length(coalesce(v_ephone, '')) > 40 then
    raise exception 'INVALID_CONTACT';
  end if;
  if v_med is not null and char_length(v_med) > 500 then raise exception 'INVALID_NOTES'; end if;
  select k.maintenance into v_maint from public.pet_kennels k where k.id = p_kennel_id and k.salon_id = v_salon;
  if not found then raise exception 'KENNEL_NOT_FOUND'; end if;
  if v_maint and p_kennel_id <> v_s.kennel_id then raise exception 'KENNEL_MAINTENANCE'; end if;

  update public.pet_boarding_stays
     set kennel_id = p_kennel_id,
         check_in_on = p_check_in,
         check_out_on = p_check_out,
         feeding_notes = nullif(btrim(coalesce(p_feeding, '')), ''),
         care_notes = nullif(btrim(coalesce(p_notes, '')), ''),
         emergency_contact_name = v_ename,
         emergency_contact_phone = v_ephone,
         medication_notes = v_med
   where id = p_id and salon_id = v_salon;
exception
  when exclusion_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'pet_stays_no_kennel_overlap' then
      raise exception 'STAY_CONFLICT_KENNEL';
    end if;
    raise exception 'STAY_CONFLICT_PET';
end;
$$;
