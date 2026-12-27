-- 123_auto_refund_admin_pin.sql
-- Carwash refunds: admin PIN required, recorded in one locked transaction.
-- ADDITIVE and safe to run while the old app is live. Run 124 only after the new app is deployed.
--
-- Staff and admin share one database login per business, so RLS cannot tell them
-- apart. The admin PIN is therefore checked here, with the same lockout as sign-in.

ALTER TABLE public.auto_refunds ADD COLUMN IF NOT EXISTS request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS auto_refunds_request_id_key ON public.auto_refunds (salon_id, request_id);

CREATE OR REPLACE FUNCTION public.auto_record_refund(p_job_id uuid, p_amount integer, p_reason text, p_pin text, p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $$
DECLARE
  v_salon uuid := public.auth_salon_id();
  v_job public.auto_jobs%ROWTYPE;
  v_payable integer;
  v_done public.auto_refunds%ROWTYPE;
BEGIN
  IF v_salon IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Please sign in again.'); END IF;

  -- Return, don't raise: raising would roll back the failed-attempt record.
  IF p_pin IS NULL OR NOT COALESCE(public.verify_pin_for_device_login(v_salon, 'admin', p_pin), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Admin PIN not accepted. Too many wrong tries lock it for a while.');
  END IF;

  -- The row lock makes two devices take turns.
  SELECT * INTO v_job FROM public.auto_jobs WHERE id = p_job_id AND salon_id = v_salon FOR UPDATE;
  IF NOT FOUND OR v_job.status <> 'completed' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a completed job of this business can be refunded.');
  END IF;

  SELECT * INTO v_done FROM public.auto_refunds WHERE salon_id = v_salon AND request_id = p_request_id;
  IF FOUND THEN
    IF v_done.job_id <> p_job_id OR v_done.amount <> p_amount THEN
      RETURN jsonb_build_object('ok', false, 'error', 'This refund was already recorded. Close and reopen the refund to check it.');
    END IF;
    RETURN jsonb_build_object('ok', true, 'previous_refunded', v_job.refunded_amount - p_amount, 'refunded_amount', v_job.refunded_amount);
  END IF;

  v_payable := COALESCE(v_job.total_price, 0) - COALESCE(v_job.discount_amount, 0);
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > v_payable - v_job.refunded_amount THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That is more than can still be refunded on this job.');
  END IF;

  INSERT INTO public.auto_refunds (salon_id, job_id, amount, reason, request_id)
  VALUES (v_salon, p_job_id, p_amount, NULLIF(btrim(p_reason), ''), p_request_id);

  -- Commission shrinks in proportion, as the app did before.
  UPDATE public.auto_jobs SET
    refunded_amount = v_job.refunded_amount + p_amount,
    commission = CASE WHEN commission IS NULL THEN NULL
      ELSE round(commission::numeric * (v_payable - v_job.refunded_amount - p_amount) / (v_payable - v_job.refunded_amount)) END
  WHERE id = p_job_id;

  RETURN jsonb_build_object('ok', true, 'previous_refunded', v_job.refunded_amount, 'refunded_amount', v_job.refunded_amount + p_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.auto_record_refund(uuid, integer, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auto_record_refund(uuid, integer, text, text, uuid) TO authenticated;
