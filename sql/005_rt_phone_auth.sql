-- Part A: Phone-number signup rate limiting, conflict check, and is_phone_user flag in rt_list_members
CREATE TABLE IF NOT EXISTS rt.rate_limits (
  id bigserial PRIMARY KEY,
  bucket text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_rate_limits_bucket_created ON rt.rate_limits (bucket, created_at DESC);
ALTER TABLE rt.rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rt.rate_limits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION rt.check_rate_limit(p_bucket text, p_window_seconds int, p_max_hits int)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  v_count int;
BEGIN
  DELETE FROM rt.rate_limits WHERE created_at < now() - interval '2 hours';
  SELECT count(*) INTO v_count
  FROM rt.rate_limits
  WHERE bucket = p_bucket
    AND created_at >= now() - make_interval(secs => p_window_seconds);
  IF v_count >= p_max_hits THEN
    RETURN false;
  END IF;
  INSERT INTO rt.rate_limits (bucket) VALUES (p_bucket);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION rt.check_rate_limit(text, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rt.check_rate_limit(text, int, int) TO service_role;

CREATE OR REPLACE FUNCTION rt.norm_my_phone(p_phone text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  d text := regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
BEGIN
  IF d = '' THEN RETURN ''; END IF;
  IF left(d, 2) = '60' THEN RETURN d; END IF;
  IF left(d, 1) = '0' THEN RETURN '60' || substr(d, 2); END IF;
  RETURN d;
END;
$$;

CREATE OR REPLACE FUNCTION rt.check_phone_signup_conflict(p_phone_digits text, p_synth_email text)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'auth', 'pg_temp'
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth.users
    WHERE lower(COALESCE(email, '')) = lower(p_synth_email)
       OR rt.norm_my_phone(phone) = p_phone_digits
  ) THEN
    RETURN true;
  END IF;
  IF EXISTS (
    SELECT 1 FROM rt.members
    WHERE rt.norm_my_phone(phone) = p_phone_digits
      AND status <> 'rejected'
  ) THEN
    RETURN true;
  END IF;
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION rt.check_phone_signup_conflict(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rt.check_phone_signup_conflict(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.rt_list_members(p_krt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'auth', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT m.id, m.krt_id, m.user_id, m.full_name, m.unit_address, m.phone, m.role, m.biro, m.status,
           m.show_in_sos, m.is_srs, m.pdpa_consent, m.created_at,
           (COALESCE(u.email, '') LIKE '%@phone.rtconnect.local') AS is_phone_user
    FROM rt.members m
    LEFT JOIN auth.users u ON u.id = m.user_id
    WHERE m.krt_id = p_krt_id
    ORDER BY CASE m.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, m.created_at DESC
    LIMIT 200
  ) t;
  RETURN v_rows;
END;
$$;
