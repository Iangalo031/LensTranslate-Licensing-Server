-- Verified public free-trial enrollment.
--
-- Run this AFTER 001_init.sql and 20261008_trial_budget_guard.sql, before
-- deploying the matching server code. It provides one free trial per verified
-- email and one free trial per Windows device without storing raw device IDs.

BEGIN;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;

CREATE TABLE IF NOT EXISTS trial_email_claims (
  email_hash text PRIMARY KEY,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  license_id uuid UNIQUE REFERENCES licenses(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS trial_device_claims (
  device_hash text PRIMARY KEY,
  license_id uuid NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A public request stores a hashed, one-time verification token. The email is
-- retained only until the token is consumed or naturally expires; all later
-- license records use the existing customer table.
CREATE TABLE IF NOT EXISTS trial_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  email_hash text NOT NULL,
  display_name text,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS trial_verifications_email_idx
  ON trial_verifications(email_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS trial_request_limits (
  subject_hash text NOT NULL,
  bucket_hour timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subject_hash, bucket_hour)
);

-- Backfill existing trial devices. Distinct-on makes migration safe even if
-- old testing data has reused the same Windows machine across trial keys.
INSERT INTO trial_device_claims (device_hash, license_id, created_at)
SELECT DISTINCT ON (d.device_hash)
  d.device_hash,
  d.license_id,
  d.first_activated_at
FROM devices d
JOIN licenses l ON l.id = d.license_id
WHERE l.plan_code = 'trial'
ORDER BY d.device_hash, d.first_activated_at ASC
ON CONFLICT (device_hash) DO NOTHING;

-- Atomically claim a device and activate it for a trial. A failed second-device
-- attempt releases a newly-created claim, so it cannot lock out a legitimate
-- customer later.
CREATE OR REPLACE FUNCTION lt_activate_trial_device(
  p_license_id uuid,
  p_device_hash text,
  p_device_name text,
  p_app_name text,
  p_device_limit integer
) RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_claim_license uuid;
  v_claim_created boolean := false;
  v_active_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('lens-trial-device:' || p_device_hash));

  SELECT license_id
  INTO v_claim_license
  FROM trial_device_claims
  WHERE device_hash = p_device_hash
  FOR UPDATE;

  IF FOUND AND v_claim_license <> p_license_id THEN
    RETURN 'trial_already_used';
  END IF;

  IF NOT FOUND THEN
    INSERT INTO trial_device_claims (device_hash, license_id)
    VALUES (p_device_hash, p_license_id);
    v_claim_created := true;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('lens-trial-license:' || p_license_id::text));

  IF EXISTS (
    SELECT 1
    FROM devices
    WHERE license_id = p_license_id
      AND device_hash = p_device_hash
  ) THEN
    UPDATE devices
    SET revoked_at = NULL,
        device_name = COALESCE(NULLIF(p_device_name, ''), device_name),
        app_name = COALESCE(NULLIF(p_app_name, ''), app_name),
        last_seen_at = now()
    WHERE license_id = p_license_id
      AND device_hash = p_device_hash;
    RETURN 'activated';
  END IF;

  SELECT count(*)::int
  INTO v_active_count
  FROM devices
  WHERE license_id = p_license_id
    AND revoked_at IS NULL;

  IF v_active_count >= GREATEST(1, p_device_limit) THEN
    IF v_claim_created THEN
      DELETE FROM trial_device_claims
      WHERE device_hash = p_device_hash
        AND license_id = p_license_id;
    END IF;
    RETURN 'device_limit';
  END IF;

  INSERT INTO devices (license_id, device_hash, device_name, app_name)
  VALUES (p_license_id, p_device_hash, NULLIF(p_device_name, ''), NULLIF(p_app_name, ''));

  RETURN 'activated';
END;
$$;

COMMIT;
