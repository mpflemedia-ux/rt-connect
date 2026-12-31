-- Protect platform administrator accounts. Only the owner of a platform_admin
-- membership may change that membership; only a platform_admin may grant the role.
-- Trusted direct database maintenance remains possible.

CREATE OR REPLACE FUNCTION rt.platform_admin_internal_context()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NULL
    AND COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'role' IS NULL
    AND COALESCE(NULLIF(current_setting('role', true), ''), 'none') IN ('none', 'postgres', 'supabase_admin', 'supabase_auth_admin')
    AND session_user::text IN ('postgres', 'supabase_admin', 'supabase_auth_admin');
$function$;

CREATE OR REPLACE FUNCTION rt.guard_platform_admin_members()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_is_admin boolean := COALESCE(rt.is_platform_admin(auth.uid()), false);
  v_link_check boolean;
  v_protected text := 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.';
BEGIN
  IF rt.platform_admin_internal_context() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    IF OLD.role = 'platform_admin' THEN
      IF NOT COALESCE(v_is_admin AND v_uid = OLD.user_id, false) THEN
        RAISE EXCEPTION '%', v_protected USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;

  IF NEW.role = 'platform_admin' THEN
    IF TG_OP = 'INSERT' OR OLD.role IS DISTINCT FROM 'platform_admin' THEN
      IF NOT v_is_admin THEN
        RAISE EXCEPTION 'Only platform admin can assign platform_admin' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  -- Prevent another member row from being linked to a protected administrator's login.
  IF TG_OP = 'UPDATE' THEN
    v_link_check := NEW.user_id IS DISTINCT FROM OLD.user_id;
  ELSE
    v_link_check := true;
  END IF;
  IF v_link_check THEN
    IF EXISTS (SELECT 1 FROM rt.members m WHERE m.user_id = NEW.user_id AND m.role = 'platform_admin')
       AND NOT COALESCE(v_is_admin AND v_uid = NEW.user_id, false) THEN
      RAISE EXCEPTION '%', v_protected USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Committee members cannot reassign a membership to a different login.
  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id AND NOT v_is_admin THEN
    RAISE EXCEPTION 'Only platform admin can reassign a membership' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION rt.guard_platform_admin_truncate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $function$
BEGIN
  IF NOT rt.platform_admin_internal_context()
     AND EXISTS (SELECT 1 FROM rt.members WHERE role = 'platform_admin') THEN
    RAISE EXCEPTION 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION rt.guard_platform_admin_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $function$
DECLARE
  v_role text := COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'role';
BEGIN
  IF rt.platform_admin_internal_context() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  -- The push service legitimately prunes expired endpoints.
  IF TG_OP = 'DELETE' AND v_role = 'service_role' AND auth.uid() IS NULL THEN
    RETURN OLD;
  END IF;
  IF EXISTS (SELECT 1 FROM rt.members m WHERE m.user_id = OLD.user_id AND m.role = 'platform_admin')
     AND NOT COALESCE(auth.uid() = OLD.user_id AND rt.is_platform_admin(auth.uid()), false) THEN
    RAISE EXCEPTION 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION rt.platform_admin_internal_context() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION rt.guard_platform_admin_members() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION rt.guard_platform_admin_truncate() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION rt.guard_platform_admin_push() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER rt_trg_00_guard_platform_admin_members
BEFORE INSERT OR UPDATE OR DELETE ON rt.members
FOR EACH ROW EXECUTE FUNCTION rt.guard_platform_admin_members();

CREATE TRIGGER rt_trg_guard_platform_admin_truncate
BEFORE TRUNCATE ON rt.members
FOR EACH STATEMENT EXECUTE FUNCTION rt.guard_platform_admin_truncate();

CREATE TRIGGER rt_trg_guard_platform_admin_push
BEFORE UPDATE OR DELETE ON rt.push_subscriptions
FOR EACH ROW EXECUTE FUNCTION rt.guard_platform_admin_push();

CREATE POLICY rt_members_platform_admin_protect_update ON rt.members
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  role <> 'platform_admin'
  OR (user_id = (SELECT auth.uid()) AND rt.is_platform_admin((SELECT auth.uid())))
)
WITH CHECK (
  role <> 'platform_admin'
  OR rt.is_platform_admin((SELECT auth.uid()))
);

CREATE POLICY rt_members_platform_admin_protect_insert ON rt.members
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  role <> 'platform_admin'
  OR rt.is_platform_admin((SELECT auth.uid()))
);

CREATE POLICY rt_members_platform_admin_protect_delete ON rt.members
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  role <> 'platform_admin'
  OR (user_id = (SELECT auth.uid()) AND rt.is_platform_admin((SELECT auth.uid())))
);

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

  IF v_rec.role = 'platform_admin' AND NOT COALESCE(v_uid = v_rec.user_id AND rt.is_platform_admin(v_uid), false) THEN
    RAISE EXCEPTION 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.' USING ERRCODE = '42501';
  END IF;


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

CREATE OR REPLACE FUNCTION public.rt_set_member_srs(p_member_id uuid, p_is_srs boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.members%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;

  IF v_rec.role = 'platform_admin' AND NOT COALESCE(v_uid = v_rec.user_id AND rt.is_platform_admin(v_uid), false) THEN
    RAISE EXCEPTION 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.' USING ERRCODE = '42501';
  END IF;

  UPDATE rt.members SET is_srs = COALESCE(p_is_srs, false) WHERE id = p_member_id RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_set_phone_verified(p_member_id uuid, p_verified boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.members%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;

  IF v_rec.role = 'platform_admin' AND NOT COALESCE(v_uid = v_rec.user_id AND rt.is_platform_admin(v_uid), false) THEN
    RAISE EXCEPTION 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.' USING ERRCODE = '42501';
  END IF;

  UPDATE rt.members SET
    phone_verified = COALESCE(p_verified, false),
    phone_verified_at = CASE WHEN COALESCE(p_verified, false) THEN now() ELSE NULL END,
    phone_verified_by = CASE WHEN COALESCE(p_verified, false) THEN v_uid ELSE NULL END
  WHERE id = p_member_id
  RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_svc_verify_reset_target(p_caller_uid uuid, p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'rt', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_m rt.members%ROWTYPE;
  v_email text;
BEGIN
  SELECT * INTO v_m FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Member not found'); END IF;
  IF NOT rt.is_committee(p_caller_uid, v_m.krt_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Committee role required');
  END IF;
  IF EXISTS (SELECT 1 FROM rt.members pm WHERE pm.user_id = v_m.user_id AND pm.role = 'platform_admin')
     AND NOT COALESCE(p_caller_uid = v_m.user_id AND rt.is_platform_admin(p_caller_uid), false) THEN
    RETURN jsonb_build_object('ok', false, 'protected', true, 'error', 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.');
  END IF;
  SELECT email INTO v_email FROM auth.users WHERE id = v_m.user_id;
  IF COALESCE(v_email, '') NOT LIKE '%@phone.rtconnect.local' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only phone-login accounts can be reset by AJK');
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'user_id', v_m.user_id,
    'full_name', v_m.full_name,
    'phone', v_m.phone,
    'krt_id', v_m.krt_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_svc_insert_pending_member(p_krt_id uuid, p_user_id uuid, p_full_name text, p_unit_address text, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'rt', 'pg_temp'
AS $function$
DECLARE v_rec rt.members%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM rt.members pm WHERE pm.user_id = p_user_id AND pm.role = 'platform_admin') THEN
    RAISE EXCEPTION 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO rt.members (krt_id, user_id, full_name, unit_address, phone, role, status, pdpa_consent, pdpa_consented_at)
  VALUES (p_krt_id, p_user_id, trim(p_full_name), trim(p_unit_address), trim(p_phone), 'resident', 'pending', true, now())
  ON CONFLICT (krt_id, user_id) DO UPDATE
    SET full_name = EXCLUDED.full_name, unit_address = EXCLUDED.unit_address, phone = EXCLUDED.phone
  RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_svc_platform_admin_reset_allowed(p_caller_uid uuid, p_target_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $function$
  SELECT NOT EXISTS (
    SELECT 1 FROM rt.members m WHERE m.user_id = p_target_uid AND m.role = 'platform_admin'
  ) OR COALESCE(p_caller_uid = p_target_uid AND rt.is_platform_admin(p_caller_uid), false);
$function$;

REVOKE ALL ON FUNCTION public.rt_svc_platform_admin_reset_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rt_svc_platform_admin_reset_allowed(uuid, uuid) TO service_role;
