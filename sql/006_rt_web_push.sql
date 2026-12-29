-- Part B: Web Push Notifications (rt.push_config, rt.push_subscriptions, RPCs, pg_net triggers)
CREATE TABLE IF NOT EXISTS rt.push_config (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE rt.push_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rt.push_config FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS rt.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_push_subs_krt ON rt.push_subscriptions (krt_id);
CREATE INDEX IF NOT EXISTS idx_rt_push_subs_user ON rt.push_subscriptions (user_id);
ALTER TABLE rt.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "push_subs_own_select" ON rt.push_subscriptions;
DROP POLICY IF EXISTS "push_subs_own_insert" ON rt.push_subscriptions;
DROP POLICY IF EXISTS "push_subs_own_update" ON rt.push_subscriptions;
DROP POLICY IF EXISTS "push_subs_own_delete" ON rt.push_subscriptions;

CREATE POLICY "push_subs_own_select" ON rt.push_subscriptions FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "push_subs_own_insert" ON rt.push_subscriptions FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "push_subs_own_update" ON rt.push_subscriptions FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "push_subs_own_delete" ON rt.push_subscriptions FOR DELETE TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE OR REPLACE FUNCTION public.rt_save_push_subscription(
  p_krt_id uuid, p_endpoint text, p_p256dh text, p_auth text, p_user_agent text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.push_subscriptions%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Membership not approved'; END IF;
  IF length(trim(COALESCE(p_endpoint,''))) < 10 THEN RAISE EXCEPTION 'Invalid endpoint'; END IF;

  INSERT INTO rt.push_subscriptions (krt_id, user_id, endpoint, p256dh, auth, user_agent, updated_at)
  VALUES (p_krt_id, v_uid, trim(p_endpoint), trim(p_p256dh), trim(p_auth), left(COALESCE(p_user_agent,''), 240), now())
  ON CONFLICT (endpoint) DO UPDATE
    SET krt_id = EXCLUDED.krt_id,
        user_id = EXCLUDED.user_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        user_agent = EXCLUDED.user_agent,
        updated_at = now()
  RETURNING * INTO v_rec;
  RETURN jsonb_build_object('ok', true, 'id', v_rec.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_delete_push_subscription(p_endpoint text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  DELETE FROM rt.push_subscriptions WHERE user_id = v_uid AND endpoint = trim(p_endpoint);
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_svc_get_push_config()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
  SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) FROM rt.push_config;
$$;
REVOKE ALL ON FUNCTION public.rt_svc_get_push_config() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rt_svc_get_push_config() TO service_role;

CREATE OR REPLACE FUNCTION public.rt_svc_list_push_targets(p_krt_id uuid, p_user_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'user_id', s.user_id
  )), '[]'::jsonb)
  FROM rt.push_subscriptions s
  JOIN rt.members m ON m.user_id = s.user_id AND m.krt_id = s.krt_id AND m.status = 'approved'
  WHERE s.krt_id = p_krt_id
    AND (p_user_ids IS NULL OR s.user_id = ANY(p_user_ids));
$$;
REVOKE ALL ON FUNCTION public.rt_svc_list_push_targets(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rt_svc_list_push_targets(uuid, uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.rt_svc_prune_push_endpoint(p_endpoint text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
  DELETE FROM rt.push_subscriptions WHERE endpoint = p_endpoint;
$$;
REVOKE ALL ON FUNCTION public.rt_svc_prune_push_endpoint(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rt_svc_prune_push_endpoint(text) TO service_role;

CREATE OR REPLACE FUNCTION rt.notify_push(p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'net', 'pg_temp'
AS $$
DECLARE
  v_secret text;
  v_url text := 'https://wjqhhnjlgoigoagsnsen.supabase.co/functions/v1/rt-push-send';
BEGIN
  SELECT value INTO v_secret FROM rt.push_config WHERE key = 'internal_secret';
  IF v_secret IS NULL THEN RETURN; END IF;
  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-rt-push-secret', v_secret),
    body := p_payload,
    timeout_milliseconds := 4000
  );
EXCEPTION WHEN OTHERS THEN
  -- Never break main transactions if push dispatch fails
  NULL;
END;
$$;

CREATE OR REPLACE FUNCTION rt.trg_push_notice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
BEGIN
  PERFORM rt.notify_push(jsonb_build_object(
    'krt_id', NEW.krt_id,
    'title', CASE NEW.kind WHEN 'amaran' THEN 'Amaran KRT: ' WHEN 'aktiviti' THEN 'Aktiviti KRT: ' ELSE 'Notis KRT: ' END || left(NEW.title, 80),
    'body', left(NEW.body, 140),
    'url', './#notices'
  ));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS rt_trg_push_notice ON rt.notices;
CREATE TRIGGER rt_trg_push_notice AFTER INSERT ON rt.notices
  FOR EACH ROW EXECUTE FUNCTION rt.trg_push_notice();

CREATE OR REPLACE FUNCTION rt.trg_push_complaint_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  v_label text := CASE NEW.status
    WHEN 'diterima' THEN 'Diterima'
    WHEN 'dalam_semakan' THEN 'Dalam Semakan'
    WHEN 'ditugaskan' THEN 'Ditugaskan'
    WHEN 'dalam_tindakan' THEN 'Dalam Tindakan'
    WHEN 'selesai' THEN 'Selesai'
    ELSE NEW.status END;
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM rt.notify_push(jsonb_build_object(
      'krt_id', NEW.krt_id,
      'user_ids', jsonb_build_array(NEW.reporter_id),
      'title', 'Aduan ' || COALESCE(NEW.ref_no, '') || ': ' || v_label,
      'body', left(NEW.title, 140),
      'url', './#complaints'
    ));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS rt_trg_push_complaint_status ON rt.complaints;
CREATE TRIGGER rt_trg_push_complaint_status AFTER UPDATE OF status ON rt.complaints
  FOR EACH ROW EXECUTE FUNCTION rt.trg_push_complaint_status();

CREATE OR REPLACE FUNCTION rt.trg_push_srs_assigned()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'pg_temp'
AS $$
DECLARE
  v_s rt.srs_shifts%ROWTYPE;
BEGIN
  IF NEW.assigned_by_committee THEN
    SELECT * INTO v_s FROM rt.srs_shifts WHERE id = NEW.shift_id;
    PERFORM rt.notify_push(jsonb_build_object(
      'krt_id', NEW.krt_id,
      'user_ids', jsonb_build_array(NEW.user_id),
      'title', 'Tugasan SRS Baru',
      'body', COALESCE(to_char(v_s.shift_date, 'DD Mon YYYY'), '') || ' ' || left(COALESCE(v_s.start_time::text,''), 5) || ' • ' || COALESCE(v_s.location, ''),
      'url', './#srs'
    ));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS rt_trg_push_srs_assigned ON rt.srs_signups;
CREATE TRIGGER rt_trg_push_srs_assigned AFTER INSERT ON rt.srs_signups
  FOR EACH ROW EXECUTE FUNCTION rt.trg_push_srs_assigned();
