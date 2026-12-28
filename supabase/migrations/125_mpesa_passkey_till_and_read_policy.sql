-- M-Pesa STK Push: passkey + till number, and let a signed-in salon read its own payment status.
alter table public.salon_mpesa_config
  add column if not exists passkey text,
  add column if not exists till_number text;

drop policy if exists salon_mpesa_payments_select_own_salon on public.salon_mpesa_payments;
create policy salon_mpesa_payments_select_own_salon
  on public.salon_mpesa_payments for select
  to authenticated
  using (salon_id = auth_salon_id());
