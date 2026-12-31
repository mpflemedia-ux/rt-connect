-- KP-11: AJK member tools — search/filter support, push to AJK on new registration,
-- member audit log, and server-side member deletion (Padam Ahli).
-- Additive only, rt schema + public.rt_* functions. Does not touch the platform_admin protection.

-- ---------------------------------------------------------------------------
-- 1. Audit log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rt.member_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  actor_member_id uuid,
  actor_user_id uuid,
  actor_name text,
  target_member_id uuid,
  target_user_id uuid,
  target_name text,
  action text NOT NULL CHECK (action IN (
    'approve','reject','status_change','role_change','srs_on','srs_off',
    'phone_verified','phone_unverified','password_reset','whatsapp_notify','delete'
  )),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_member_audit_krt_time ON rt.member_audit_log (krt_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rt_member_audit_target_user ON rt.member_audit_log (target_user_id);
CREATE INDEX IF NOT EXISTS idx_rt_member_audit_actor_user ON rt.member_audit_log (actor_user_id);

ALTER TABLE rt.member_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rt.member_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE rt.member_audit_log TO authenticated;

DROP POLICY IF EXISTS rt_member_audit_select ON rt.member_audit_log;
CREATE POLICY rt_member_audit_select ON rt.member_audit_log
  FOR SELECT TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id));
-- No INSERT/UPDATE/DELETE policies: rows are written only by SECURITY DEFINER functions/triggers,
-- and nobody can change or remove them through the API.

-- Append-only guard (also blocks table owner through the API paths; internal maintenance allowed)
CREATE OR REPLACE FUNCTION rt.guard_member_audit_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
BEGIN
  IF rt.platform_admin_internal_context() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Log aktiviti tidak boleh diubah atau dipadam.' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION rt.guard_member_audit_immutable() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS rt_trg_member_audit_immutable ON rt.member_audit_log;
CREATE TRIGGER rt_trg_member_audit_immutable
BEFORE UPDATE OR DELETE ON rt.member_audit_log
FOR EACH ROW EXECUTE FUNCTION rt.guard_member_audit_immutable();

CREATE OR REPLACE FUNCTION rt.audit_member(
  p_krt_id uuid, p_actor_uid uuid, p_target rt.members, p_action text, p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  v_actor rt.members%ROWTYPE;
BEGIN
  IF p_actor_uid IS NOT NULL THEN
    SELECT * INTO v_actor FROM rt.members
    WHERE user_id = p_actor_uid
    ORDER BY (krt_id = p_krt_id) DESC, (role = 'platform_admin') DESC, created_at
    LIMIT 1;
  END IF;
  INSERT INTO rt.member_audit_log (krt_id, actor_member_id, actor_user_id, actor_name, target_member_id, target_user_id, target_name, action, details)
  VALUES (p_krt_id, v_actor.id, p_actor_uid, COALESCE(v_actor.full_name, CASE WHEN p_actor_uid IS NULL THEN 'Sistem' END),
          p_target.id, p_target.user_id, p_target.full_name, p_action, COALESCE(p_details, '{}'::jsonb));
EXCEPTION WHEN OTHERS THEN
  -- Auditing must never break the member action itself.
  RAISE WARNING 'rt.audit_member failed: %', SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION rt.audit_member(uuid, uuid, rt.members, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION rt.trg_audit_member_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM rt.audit_member(NEW.krt_id, v_uid, NEW,
      CASE NEW.status WHEN 'approved' THEN 'approve' WHEN 'rejected' THEN 'reject' ELSE 'status_change' END,
      jsonb_build_object('from', OLD.status, 'to', NEW.status));
  END IF;
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    PERFORM rt.audit_member(NEW.krt_id, v_uid, NEW, 'role_change',
      jsonb_build_object('from', OLD.role, 'to', NEW.role));
  END IF;
  IF NEW.is_srs IS DISTINCT FROM OLD.is_srs THEN
    PERFORM rt.audit_member(NEW.krt_id, v_uid, NEW, CASE WHEN NEW.is_srs THEN 'srs_on' ELSE 'srs_off' END, '{}'::jsonb);
  END IF;
  IF NEW.phone_verified IS DISTINCT FROM OLD.phone_verified THEN
    PERFORM rt.audit_member(NEW.krt_id, v_uid, NEW, CASE WHEN NEW.phone_verified THEN 'phone_verified' ELSE 'phone_unverified' END, '{}'::jsonb);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION rt.trg_audit_member_changes() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS rt_trg_audit_member_changes ON rt.members;
CREATE TRIGGER rt_trg_audit_member_changes
AFTER UPDATE OF status, role, is_srs, phone_verified ON rt.members
FOR EACH ROW EXECUTE FUNCTION rt.trg_audit_member_changes();

-- Password reset is done by the rt-reset-phone-password edge function (service role).
CREATE OR REPLACE FUNCTION public.rt_svc_log_password_reset(p_caller_uid uuid, p_member_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE v_rec rt.members%ROWTYPE;
BEGIN
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM rt.audit_member(v_rec.krt_id, p_caller_uid, v_rec, 'password_reset', '{}'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_svc_log_password_reset(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rt_svc_log_password_reset(uuid, uuid) TO service_role;

-- Optional: AJK tapped "Maklum melalui WhatsApp" for a member.
CREATE OR REPLACE FUNCTION public.rt_log_member_notify(p_member_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.members%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  PERFORM rt.audit_member(v_rec.krt_id, v_uid, v_rec, 'whatsapp_notify', jsonb_build_object('status', v_rec.status));
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_log_member_notify(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rt_log_member_notify(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.rt_list_member_audit(p_krt_id uuid, p_action text DEFAULT NULL, p_limit int DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT l.id, l.action, l.actor_name, l.target_name, l.target_member_id, l.details, l.created_at
    FROM rt.member_audit_log l
    WHERE l.krt_id = p_krt_id
      AND (p_action IS NULL OR p_action = '' OR p_action = 'all'
           OR (p_action = 'srs' AND l.action IN ('srs_on','srs_off'))
           OR (p_action = 'phone' AND l.action IN ('phone_verified','phone_unverified'))
           OR l.action = p_action)
    ORDER BY l.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 300)
  ) t;
  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.rt_list_member_audit(uuid, text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rt_list_member_audit(uuid, text, int) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Push to AJK when a new member registers (pending)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rt.push_dispatch_log (
  id bigserial PRIMARY KEY,
  krt_id uuid,
  event text NOT NULL,
  member_id uuid,
  target_user_ids uuid[] NOT NULL DEFAULT '{}',
  target_names text[] NOT NULL DEFAULT '{}',
  target_subscriptions int NOT NULL DEFAULT 0,
  request_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE rt.push_dispatch_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rt.push_dispatch_log FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION rt.trg_push_new_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'net', 'pg_temp'
AS $$
DECLARE
  v_ids uuid[];
  v_names text[];
  v_subs int;
  v_secret text;
  v_req bigint;
BEGIN
  IF NEW.status <> 'pending' THEN RETURN NEW; END IF;

  SELECT array_agg(DISTINCT m.user_id), array_agg(DISTINCT m.full_name)
    INTO v_ids, v_names
  FROM rt.members m
  WHERE m.status = 'approved'
    AND m.role IN ('ajk','bendahari','setiausaha','pengerusi','platform_admin')
    AND (m.krt_id = NEW.krt_id OR m.role = 'platform_admin')
    AND m.user_id <> NEW.user_id;
  v_ids := COALESCE(v_ids, '{}');

  SELECT count(*) INTO v_subs
  FROM rt.push_subscriptions s
  WHERE s.krt_id = NEW.krt_id AND s.user_id = ANY(v_ids);

  IF cardinality(v_ids) > 0 THEN
    SELECT value INTO v_secret FROM rt.push_config WHERE key = 'internal_secret';
    IF v_secret IS NOT NULL THEN
      -- Same internal secret header the existing rt.notify_push uses; secret stays inside the DB.
      SELECT net.http_post(
        url := 'https://wjqhhnjlgoigoagsnsen.supabase.co/functions/v1/rt-push-send',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-rt-push-secret', v_secret),
        body := jsonb_build_object(
          'krt_id', NEW.krt_id,
          'user_ids', to_jsonb(v_ids),
          'title', 'Pendaftaran baru',
          'body', 'Pendaftaran baru: ' || left(NEW.full_name, 80) || ' — sila semak & sahkan.',
          'url', './#ajk-members'
        ),
        timeout_milliseconds := 4000
      ) INTO v_req;
    END IF;
  END IF;

  INSERT INTO rt.push_dispatch_log (krt_id, event, member_id, target_user_ids, target_names, target_subscriptions, request_id)
  VALUES (NEW.krt_id, 'new_registration', NEW.id, v_ids, COALESCE(v_names, '{}'), COALESCE(v_subs, 0), v_req);

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never block a registration because push dispatch failed.
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION rt.trg_push_new_member() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS rt_trg_push_new_member ON rt.members;
CREATE TRIGGER rt_trg_push_new_member
AFTER INSERT ON rt.members
FOR EACH ROW EXECUTE FUNCTION rt.trg_push_new_member();

-- ---------------------------------------------------------------------------
-- 3. Padam Ahli (delete member) — pengerusi of the same KRT or platform_admin only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION rt.user_has_mcore_footprint(p_uid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  r record;
  v_found boolean;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'f'
      AND c.confrelid = 'auth.users'::regclass
      AND c.connamespace NOT IN ('rt'::regnamespace, 'auth'::regnamespace)
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1)', r.tbl, r.col) INTO v_found USING p_uid;
    IF v_found THEN RETURN true; END IF;
  END LOOP;
  -- Other RT memberships (another KRT) also mean the login must stay.
  IF EXISTS (SELECT 1 FROM rt.members WHERE user_id = p_uid) THEN RETURN true; END IF;
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION rt.user_has_mcore_footprint(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rt_svc_delete_member(p_caller_uid uuid, p_member_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  v_rec rt.members%ROWTYPE;
  v_actor rt.members%ROWTYPE;
  v_allowed boolean;
  v_counts jsonb := '{}'::jsonb;
  v_n int;
  v_keep_auth boolean;
BEGIN
  IF p_caller_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', 'Not authenticated'); END IF;
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Ahli tidak dijumpai.'); END IF;

  SELECT EXISTS (
    SELECT 1 FROM rt.members c
    WHERE c.user_id = p_caller_uid AND c.status = 'approved'
      AND (c.role = 'platform_admin' OR (c.krt_id = v_rec.krt_id AND c.role = 'pengerusi'))
  ) INTO v_allowed;
  IF NOT v_allowed THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'Hanya Pengerusi atau Admin Platform boleh memadam ahli.');
  END IF;

  IF v_rec.role = 'platform_admin' OR EXISTS (SELECT 1 FROM rt.members p WHERE p.user_id = v_rec.user_id AND p.role = 'platform_admin') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'protected', true, 'error', 'Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya.');
  END IF;
  IF v_rec.user_id = p_caller_uid THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Anda tidak boleh memadam akaun sendiri.');
  END IF;

  SELECT * INTO v_actor FROM rt.members WHERE user_id = p_caller_uid
    ORDER BY (krt_id = v_rec.krt_id) DESC, (role = 'platform_admin') DESC LIMIT 1;

  INSERT INTO rt.member_audit_log (krt_id, actor_member_id, actor_user_id, actor_name, target_member_id, target_user_id, target_name, action, details)
  VALUES (v_rec.krt_id, v_actor.id, p_caller_uid, v_actor.full_name, v_rec.id, v_rec.user_id, v_rec.full_name, 'delete',
          jsonb_build_object('full_name', v_rec.full_name, 'phone', v_rec.phone, 'unit_address', v_rec.unit_address,
                             'role', v_rec.role, 'status', v_rec.status, 'verify_code', v_rec.verify_code));

  DELETE FROM rt.complaints WHERE reporter_id = v_rec.user_id AND krt_id = v_rec.krt_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('complaints', v_n);
  DELETE FROM rt.event_rsvps WHERE user_id = v_rec.user_id AND krt_id = v_rec.krt_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('rsvps', v_n);
  DELETE FROM rt.poll_votes WHERE user_id = v_rec.user_id AND krt_id = v_rec.krt_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('votes', v_n);
  DELETE FROM rt.facility_bookings WHERE user_id = v_rec.user_id AND krt_id = v_rec.krt_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('bookings', v_n);
  DELETE FROM rt.srs_signups WHERE (member_id = v_rec.id OR user_id = v_rec.user_id) AND krt_id = v_rec.krt_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('srs_signups', v_n);
  DELETE FROM rt.push_subscriptions WHERE user_id = v_rec.user_id AND krt_id = v_rec.krt_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('push_subscriptions', v_n);
  DELETE FROM rt.garden_requests WHERE user_id = v_rec.user_id AND krt_id = v_rec.krt_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('garden_requests', v_n);
  DELETE FROM rt.businesses WHERE owner_id = v_rec.user_id AND krt_id = v_rec.krt_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('businesses', v_n);

  DELETE FROM rt.members WHERE id = v_rec.id;

  -- Keep the login if it has any M-CORE footprint, other RT memberships, or RT records
  -- that reference it as an actor (those FKs would block the auth delete anyway).
  v_keep_auth := rt.user_has_mcore_footprint(v_rec.user_id);
  IF NOT v_keep_auth THEN
    SELECT EXISTS (SELECT 1 FROM rt.members WHERE approved_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.complaint_history WHERE changed_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.notices WHERE created_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.businesses WHERE approved_by = v_rec.user_id OR owner_id = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.srs_shifts WHERE created_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.gallery WHERE created_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.garden_posts WHERE created_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.polls WHERE created_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.facility_bookings WHERE reviewed_by = v_rec.user_id OR user_id = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.welfare_households WHERE created_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.welfare_assistance_log WHERE recorded_by = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.complaints WHERE reporter_id = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.event_rsvps WHERE user_id = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.poll_votes WHERE user_id = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.srs_signups WHERE user_id = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.push_subscriptions WHERE user_id = v_rec.user_id)
        OR EXISTS (SELECT 1 FROM rt.garden_requests WHERE user_id = v_rec.user_id)
      INTO v_keep_auth;
  END IF;

  RETURN jsonb_build_object('ok', true, 'user_id', v_rec.user_id, 'full_name', v_rec.full_name,
                            'delete_auth_user', NOT v_keep_auth, 'removed', v_counts);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_svc_delete_member(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rt_svc_delete_member(uuid, uuid) TO service_role;
