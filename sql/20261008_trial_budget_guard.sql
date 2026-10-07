-- LensTranslate commercial free-trial guard.
--
-- Run this once in the Neon SQL editor BEFORE deploying the matching
-- app/v1/translate/route.ts file. It makes trial usage lifetime-based, caps
-- the shared monthly free-trial budget atomically, and gives every new
-- standard trial a seven-day expiry.

BEGIN;

ALTER TABLE licenses
  ADD COLUMN IF NOT EXISTS trial_expires_at timestamptz;

-- Existing pre-launch trials get one final seven-day window from the migration
-- date only when no explicit expiry has already been set. New trials are set
-- by the trigger below.
UPDATE licenses
SET trial_expires_at = now() + interval '7 days'
WHERE plan_code = 'trial'
  AND trial_expires_at IS NULL;

CREATE TABLE IF NOT EXISTS trial_usage (
  license_id uuid PRIMARY KEY REFERENCES licenses(id) ON DELETE CASCADE,
  characters_used bigint NOT NULL DEFAULT 0 CHECK (characters_used >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS trial_pool_months (
  period_month text PRIMARY KEY,
  characters_reserved bigint NOT NULL DEFAULT 0 CHECK (characters_reserved >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION lens_set_trial_expiry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.plan_code = 'trial' THEN
    IF TG_OP = 'INSERT' AND NEW.trial_expires_at IS NULL THEN
      NEW.trial_expires_at := now() + interval '7 days';
    ELSIF TG_OP = 'UPDATE'
      AND OLD.plan_code IS DISTINCT FROM 'trial'
      AND NEW.trial_expires_at IS NULL THEN
      NEW.trial_expires_at := now() + interval '7 days';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_lens_trial_expiry ON licenses;
CREATE TRIGGER set_lens_trial_expiry
BEFORE INSERT OR UPDATE OF plan_code ON licenses
FOR EACH ROW
EXECUTE FUNCTION lens_set_trial_expiry();

-- One transaction-scoped function reserves both a person's lifetime trial
-- allowance and the business-wide monthly free-trial pool. It locks in a
-- consistent order and never logs translated text.
CREATE OR REPLACE FUNCTION reserve_lens_trial_quota(
  p_reservation_allowed boolean,
  p_license_id uuid,
  p_period_month text,
  p_amount bigint,
  p_user_limit bigint,
  p_pool_limit bigint
)
RETURNS TABLE (
  reserved boolean,
  reason text,
  user_characters_used bigint,
  pool_characters_reserved bigint
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_used bigint;
  v_pool_used bigint;
BEGIN
  -- Keep the function harmless even if a future query plan evaluates the
  -- lateral function before filtering out paid, expired, or rate-limited rows.
  IF NOT p_reservation_allowed THEN
    RETURN QUERY SELECT false, 'not_eligible'::text, 0::bigint, 0::bigint;
    RETURN;
  END IF;

  IF p_amount <= 0 OR p_user_limit <= 0 OR p_pool_limit <= 0 THEN
    RAISE EXCEPTION 'LensTranslate trial quota arguments must be positive';
  END IF;

  INSERT INTO trial_usage (license_id, characters_used)
  VALUES (p_license_id, 0)
  ON CONFLICT (license_id) DO NOTHING;

  SELECT characters_used
  INTO v_user_used
  FROM trial_usage
  WHERE license_id = p_license_id
  FOR UPDATE;

  INSERT INTO trial_pool_months (period_month, characters_reserved)
  VALUES (p_period_month, 0)
  ON CONFLICT (period_month) DO NOTHING;

  SELECT characters_reserved
  INTO v_pool_used
  FROM trial_pool_months
  WHERE period_month = p_period_month
  FOR UPDATE;

  IF v_user_used + p_amount > p_user_limit THEN
    RETURN QUERY SELECT false, 'trial_quota_exhausted'::text, v_user_used, v_pool_used;
    RETURN;
  END IF;

  IF v_pool_used + p_amount > p_pool_limit THEN
    RETURN QUERY SELECT false, 'trial_pool_exhausted'::text, v_user_used, v_pool_used;
    RETURN;
  END IF;

  UPDATE trial_usage
  SET characters_used = characters_used + p_amount,
      updated_at = now()
  WHERE license_id = p_license_id
  RETURNING characters_used INTO v_user_used;

  UPDATE trial_pool_months
  SET characters_reserved = characters_reserved + p_amount,
      updated_at = now()
  WHERE period_month = p_period_month
  RETURNING characters_reserved INTO v_pool_used;

  RETURN QUERY SELECT true, 'ok'::text, v_user_used, v_pool_used;
END;
$$;

CREATE OR REPLACE FUNCTION refund_lens_trial_quota(
  p_license_id uuid,
  p_period_month text,
  p_amount bigint
)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_amount <= 0 THEN
    RETURN;
  END IF;

  -- Match reserve_lens_trial_quota's lock order to avoid deadlocks.
  PERFORM 1
  FROM trial_usage
  WHERE license_id = p_license_id
  FOR UPDATE;

  PERFORM 1
  FROM trial_pool_months
  WHERE period_month = p_period_month
  FOR UPDATE;

  UPDATE trial_usage
  SET characters_used = GREATEST(characters_used - p_amount, 0),
      updated_at = now()
  WHERE license_id = p_license_id;

  UPDATE trial_pool_months
  SET characters_reserved = GREATEST(characters_reserved - p_amount, 0),
      updated_at = now()
  WHERE period_month = p_period_month;
END;
$$;

COMMIT;
