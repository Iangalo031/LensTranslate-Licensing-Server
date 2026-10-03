CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  display_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS licenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  license_key_hash text NOT NULL UNIQUE,
  license_key_last4 text NOT NULL,
  license_key_ciphertext text,
  plan_code text NOT NULL DEFAULT 'power_monthly',
  billing_status text NOT NULL DEFAULT 'inactive',
  billing_access_until timestamptz,
  blocked boolean NOT NULL DEFAULT false,
  lifetime_access boolean NOT NULL DEFAULT false,
  manual_access_until timestamptz,
  manual_access_reason text,
  character_limit_override bigint,
  device_limit_override integer,
  lemon_subscription_id text UNIQUE,
  lemon_customer_id text,
  lemon_variant_id text,
  internal_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS licenses_customer_idx ON licenses(customer_id);
CREATE INDEX IF NOT EXISTS licenses_status_idx ON licenses(billing_status, blocked);

CREATE TABLE IF NOT EXISTS devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  license_id uuid NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  device_hash text NOT NULL,
  device_name text,
  app_name text,
  first_activated_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (license_id, device_hash)
);

CREATE INDEX IF NOT EXISTS devices_license_active_idx ON devices(license_id, revoked_at);

CREATE TABLE IF NOT EXISTS usage_months (
  license_id uuid NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  period_month text NOT NULL,
  characters_used bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (license_id, period_month)
);

CREATE TABLE IF NOT EXISTS request_rate_limits (
  device_hash text NOT NULL,
  bucket_minute timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_hash, bucket_minute)
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id bigserial PRIMARY KEY,
  license_id uuid REFERENCES licenses(id) ON DELETE SET NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  external_event_id text NOT NULL,
  event_name text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider, external_event_id)
);

-- Clean old rate-limit buckets opportunistically with this query from a scheduled job if desired:
-- DELETE FROM request_rate_limits WHERE bucket_minute < now() - interval '1 day';

CREATE OR REPLACE FUNCTION lt_activate_device(
  p_license_id uuid,
  p_device_hash text,
  p_device_name text,
  p_app_name text,
  p_device_limit integer
) RETURNS boolean
LANGUAGE plpgsql
AS $$
DECLARE
  active_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_license_id::text));

  IF EXISTS (SELECT 1 FROM devices WHERE license_id = p_license_id AND device_hash = p_device_hash) THEN
    UPDATE devices
      SET revoked_at = NULL,
          device_name = COALESCE(NULLIF(p_device_name, ''), device_name),
          app_name = COALESCE(NULLIF(p_app_name, ''), app_name),
          last_seen_at = now()
      WHERE license_id = p_license_id AND device_hash = p_device_hash;
    RETURN true;
  END IF;

  SELECT count(*)::int INTO active_count
  FROM devices
  WHERE license_id = p_license_id AND revoked_at IS NULL;

  IF active_count >= GREATEST(1, p_device_limit) THEN
    RETURN false;
  END IF;

  INSERT INTO devices (license_id, device_hash, device_name, app_name)
  VALUES (p_license_id, p_device_hash, NULLIF(p_device_name, ''), NULLIF(p_app_name, ''));
  RETURN true;
END;
$$;

CREATE TABLE IF NOT EXISTS admin_login_rate_limits (
  ip_hash text NOT NULL,
  bucket_start timestamptz NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ip_hash, bucket_start)
);
