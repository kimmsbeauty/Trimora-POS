-- 124_auto_refund_close_direct_writes.sql
-- Run ONLY after the app that calls auto_record_refund (migration 123) is deployed:
-- older open tabs will no longer be able to record refunds.

DROP POLICY IF EXISTS auto_refunds_insert_own_salon ON public.auto_refunds;
REVOKE INSERT, UPDATE, DELETE ON public.auto_refunds FROM authenticated, anon;

-- refunded_amount may only change inside auto_record_refund (which runs as its owner).
CREATE OR REPLACE FUNCTION public.auto_guard_refunded_amount()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND (
       (TG_OP = 'UPDATE' AND NEW.refunded_amount IS DISTINCT FROM OLD.refunded_amount)
    OR (TG_OP = 'INSERT' AND COALESCE(NEW.refunded_amount, 0) <> 0)) THEN
    RAISE EXCEPTION 'Refunds must be recorded with the admin PIN';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS auto_jobs_guard_refunded ON public.auto_jobs;
CREATE TRIGGER auto_jobs_guard_refunded BEFORE INSERT OR UPDATE ON public.auto_jobs
  FOR EACH ROW EXECUTE FUNCTION public.auto_guard_refunded_amount();
