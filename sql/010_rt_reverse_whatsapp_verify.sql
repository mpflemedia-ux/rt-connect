-- Reverse WhatsApp verification (free): KRT verify number, per-member verify code, phone_verified flag.
-- Additive only: rt.* columns + public.rt_* functions.

ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS verify_whatsapp text;
UPDATE rt.krts SET verify_whatsapp = '+60 12-207 3140'
 WHERE id = '5022cc75-bb39-4351-86e1-7c805f71ec3a' AND verify_whatsapp IS NULL;

ALTER TABLE rt.members ADD COLUMN IF NOT EXISTS verify_code text;
ALTER TABLE rt.members ADD COLUMN IF NOT EXISTS phone_verified boolean NOT NULL DEFAULT false;
ALTER TABLE rt.members ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;
ALTER TABLE rt.members ADD COLUMN IF NOT EXISTS phone_verified_by uuid;

CREATE OR REPLACE FUNCTION rt.gen_verify_code()
RETURNS text
LANGUAGE plpgsql
VOLATILE
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE v text;
BEGIN
  LOOP
    v := 'RT-' || lpad((floor(random() * 1000000))::int::text, 6, '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM rt.members WHERE verify_code = v);
  END LOOP;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION rt.trg_member_verify_code()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'rt', 'pg_temp'
AS $$
BEGIN
  IF NEW.verify_code IS NULL OR NEW.verify_code = '' THEN
    NEW.verify_code := rt.gen_verify_code();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS rt_trg_member_verify_code ON rt.members;
CREATE TRIGGER rt_trg_member_verify_code
BEFORE INSERT ON rt.members
FOR EACH ROW EXECUTE FUNCTION rt.trg_member_verify_code();

-- Backfill existing members
UPDATE rt.members SET verify_code = rt.gen_verify_code() WHERE verify_code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_rt_members_verify_code ON rt.members (verify_code);

-- rt_get_me: add verify fields + KRT WhatsApp number + is_phone_user
CREATE OR REPLACE FUNCTION public.rt_get_me()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'krt_id', m.krt_id,
    'krt_name', k.name,
    'krt_short_name', k.short_name,
    'krt_area', k.area,
    'krt_state', k.state,
    'krt_is_demo', k.is_demo,
    'emergency_police_name', k.emergency_police_name,
    'emergency_police_phone', k.emergency_police_phone,
    'full_name', m.full_name,
    'unit_address', m.unit_address,
    'phone', m.phone,
    'role', m.role,
    'biro', m.biro,
    'status', m.status,
    'pdpa_consent', m.pdpa_consent,
    'show_in_sos', m.show_in_sos,
    'is_srs', m.is_srs,
    'created_at', m.created_at,
    'verify_code', m.verify_code,
    'phone_verified', m.phone_verified,
    'verify_whatsapp', k.verify_whatsapp,
    'is_phone_user', (COALESCE((SELECT u.email FROM auth.users u WHERE u.id = m.user_id), '') LIKE '%@phone.rtconnect.local')
  ) ORDER BY m.created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM rt.members m
  JOIN rt.krts k ON k.id = m.krt_id
  WHERE m.user_id = v_uid;
  RETURN jsonb_build_object('user_id', v_uid, 'memberships', v_rows);
END;
$function$;

-- rt_list_members: add verify fields
CREATE OR REPLACE FUNCTION public.rt_list_members(p_krt_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'rt', 'auth', 'public', 'pg_temp'
AS $function$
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
           m.verify_code, m.phone_verified, m.phone_verified_at,
           (COALESCE(u.email, '') LIKE '%@phone.rtconnect.local') AS is_phone_user
    FROM rt.members m
    LEFT JOIN auth.users u ON u.id = m.user_id
    WHERE m.krt_id = p_krt_id
    ORDER BY CASE m.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, m.created_at DESC
    LIMIT 200
  ) t;
  RETURN v_rows;
END;
$function$;

-- rt_review_member: phone signups need phone_verified before approval unless caller is platform_admin (override flag)
CREATE OR REPLACE FUNCTION public.rt_review_member(p_member_id uuid, p_status text, p_role text DEFAULT NULL::text, p_biro text DEFAULT NULL::text, p_show_in_sos boolean DEFAULT NULL::boolean, p_override_unverified boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.members%ROWTYPE;
  v_target_role text;
  v_is_phone boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;

  v_target_role := COALESCE(p_role, v_rec.role);
  IF v_target_role = 'platform_admin' AND NOT rt.is_platform_admin(v_uid) THEN
    RAISE EXCEPTION 'Only platform admin can assign platform_admin';
  END IF;

  IF p_status = 'approved' AND v_rec.status <> 'approved' AND NOT COALESCE(v_rec.phone_verified, false) THEN
    SELECT COALESCE(u.email, '') LIKE '%@phone.rtconnect.local' INTO v_is_phone FROM auth.users u WHERE u.id = v_rec.user_id;
    IF COALESCE(v_is_phone, false) AND NOT (COALESCE(p_override_unverified, false) AND rt.is_platform_admin(v_uid)) THEN
      RAISE EXCEPTION 'PHONE_NOT_VERIFIED';
    END IF;
  END IF;

  UPDATE rt.members
  SET status = COALESCE(p_status, status),
      role = v_target_role,
      biro = COALESCE(p_biro, biro),
      show_in_sos = COALESCE(p_show_in_sos, show_in_sos),
      approved_by = CASE WHEN p_status = 'approved' THEN v_uid ELSE approved_by END,
      approved_at = CASE WHEN p_status = 'approved' THEN now() ELSE approved_at END
  WHERE id = p_member_id
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$function$;

-- Old 5-arg signature would become an ambiguous overload; drop only our own rt_ function's previous version.
DROP FUNCTION IF EXISTS public.rt_review_member(uuid, text, text, text, boolean);

REVOKE ALL ON FUNCTION public.rt_review_member(uuid, text, text, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rt_review_member(uuid, text, text, text, boolean, boolean) TO authenticated;

-- AJK marks the WhatsApp verification received from the registered number
CREATE OR REPLACE FUNCTION public.rt_set_phone_verified(p_member_id uuid, p_verified boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.members%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  UPDATE rt.members SET
    phone_verified = COALESCE(p_verified, false),
    phone_verified_at = CASE WHEN COALESCE(p_verified, false) THEN now() ELSE NULL END,
    phone_verified_by = CASE WHEN COALESCE(p_verified, false) THEN v_uid ELSE NULL END
  WHERE id = p_member_id
  RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_set_phone_verified(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rt_set_phone_verified(uuid, boolean) TO authenticated;

-- AJK sets the KRT WhatsApp number used for verification
CREATE OR REPLACE FUNCTION public.rt_set_verify_whatsapp(p_krt_id uuid, p_verify_whatsapp text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_val text := trim(COALESCE(p_verify_whatsapp, ''));
  v_digits text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF v_val <> '' THEN
    v_digits := rt.norm_my_phone(v_val);
    IF v_digits !~ '^60[1-9][0-9]{7,9}$' THEN RAISE EXCEPTION 'Invalid Malaysian phone number'; END IF;
  END IF;
  UPDATE rt.krts SET verify_whatsapp = NULLIF(v_val, '') WHERE id = p_krt_id;
  RETURN jsonb_build_object('ok', true, 'verify_whatsapp', NULLIF(v_val, ''));
END;
$$;
REVOKE ALL ON FUNCTION public.rt_set_verify_whatsapp(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rt_set_verify_whatsapp(uuid, text) TO authenticated;
