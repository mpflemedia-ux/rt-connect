
-- KRT list: Penchala (sort_order 1) first; expose short_name for branding
CREATE OR REPLACE FUNCTION public.rt_list_krts()
 RETURNS jsonb LANGUAGE sql STABLE
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id, 'slug', slug, 'name', name, 'short_name', short_name, 'area', area, 'state', state, 'is_demo', is_demo
  ) ORDER BY sort_order ASC, name ASC), '[]'::jsonb)
  FROM rt.krts;
$function$;

-- Committee: list members incl is_srs
CREATE OR REPLACE FUNCTION public.rt_list_members(p_krt_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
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
    SELECT m.id, m.krt_id, m.user_id, m.full_name, m.unit_address, m.phone, m.role, m.biro, m.status, m.show_in_sos, m.is_srs, m.pdpa_consent, m.created_at
    FROM rt.members m
    WHERE m.krt_id = p_krt_id
    ORDER BY CASE m.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, m.created_at DESC
    LIMIT 200
  ) t;
  RETURN v_rows;
END;
$function$;

-- Committee: KRT profile/settings
CREATE OR REPLACE FUNCTION public.rt_update_krt_profile(
  p_krt_id uuid, p_short_name text, p_address text, p_recognition text, p_chairman_name text,
  p_contact_phone text, p_complaint_contacts jsonb, p_email text, p_facebook_url text, p_tiktok_url text,
  p_about_text text, p_garden_about text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.krts%ROWTYPE;
  v_cc jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  v_cc := COALESCE(p_complaint_contacts, '[]'::jsonb);
  IF jsonb_typeof(v_cc) <> 'array' OR jsonb_array_length(v_cc) > 6 THEN RAISE EXCEPTION 'Invalid complaint contacts'; END IF;
  IF length(COALESCE(p_about_text,'')) > 4000 OR length(COALESCE(p_garden_about,'')) > 2000 THEN RAISE EXCEPTION 'Text too long'; END IF;
  UPDATE rt.krts SET
    short_name = left(trim(COALESCE(p_short_name, short_name)), 80),
    address = left(trim(COALESCE(p_address, address)), 300),
    recognition = left(trim(COALESCE(p_recognition, recognition)), 300),
    chairman_name = left(trim(COALESCE(p_chairman_name, chairman_name)), 120),
    contact_phone = left(trim(COALESCE(p_contact_phone, contact_phone)), 30),
    complaint_contacts = v_cc,
    email = left(trim(COALESCE(p_email, email)), 120),
    facebook_url = left(trim(COALESCE(p_facebook_url, facebook_url)), 300),
    tiktok_url = left(trim(COALESCE(p_tiktok_url, tiktok_url)), 300),
    about_text = trim(COALESCE(p_about_text, about_text)),
    garden_about = trim(COALESCE(p_garden_about, garden_about))
  WHERE id = p_krt_id RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$function$;

-- Committee: mark SRS member
CREATE OR REPLACE FUNCTION public.rt_set_member_srs(p_member_id uuid, p_is_srs boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.members%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  UPDATE rt.members SET is_srs = COALESCE(p_is_srs, false) WHERE id = p_member_id RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$function$;

-- SRS: list shifts (upcoming + last 60 days) with signups
CREATE OR REPLACE FUNCTION public.rt_list_srs_shifts(p_krt_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_comm boolean; v_me rt.members%ROWTYPE; v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Membership not approved for this KRT'; END IF;
  v_comm := rt.is_committee(v_uid, p_krt_id);
  SELECT * INTO v_me FROM rt.members WHERE user_id = v_uid AND krt_id = p_krt_id LIMIT 1;
  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.shift_date, t.start_time), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT s.id, s.krt_id, s.shift_date, s.start_time, s.end_time, s.location, s.shift_type, s.slots_needed, s.notes, s.created_at,
      (SELECT count(*) FROM rt.srs_signups g WHERE g.shift_id = s.id) AS filled,
      (SELECT row_to_json(x)::jsonb FROM (SELECT g.id, g.check_in_at, g.check_out_at, g.assigned_by_committee FROM rt.srs_signups g WHERE g.shift_id = s.id AND g.user_id = v_uid LIMIT 1) x) AS mine,
      CASE WHEN v_comm THEN (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'member_id', g.member_id, 'full_name', m.full_name, 'phone', m.phone,
          'assigned_by_committee', g.assigned_by_committee, 'check_in_at', g.check_in_at, 'check_out_at', g.check_out_at,
          'check_in_lat', g.check_in_lat, 'check_in_lng', g.check_in_lng) ORDER BY m.full_name), '[]'::jsonb)
        FROM rt.srs_signups g JOIN rt.members m ON m.id = g.member_id WHERE g.shift_id = s.id)
      ELSE (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('full_name', m.full_name) ORDER BY m.full_name), '[]'::jsonb)
        FROM rt.srs_signups g JOIN rt.members m ON m.id = g.member_id WHERE g.shift_id = s.id)
      END AS signups
    FROM rt.srs_shifts s
    WHERE s.krt_id = p_krt_id AND s.shift_date >= (CURRENT_DATE - 60)
  ) t;
  RETURN jsonb_build_object('is_committee', v_comm, 'is_srs', COALESCE(v_me.is_srs, false) OR v_comm, 'shifts', v_rows);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_save_srs_shift(p_krt_id uuid, p_shift_id uuid, p_shift_date date, p_start_time time, p_end_time time, p_location text, p_shift_type text, p_slots_needed int, p_notes text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.srs_shifts%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF p_shift_date IS NULL OR p_start_time IS NULL OR p_end_time IS NULL OR length(trim(COALESCE(p_location,''))) = 0 THEN RAISE EXCEPTION 'Date, time and location required'; END IF;
  IF p_shift_id IS NULL THEN
    INSERT INTO rt.srs_shifts (krt_id, shift_date, start_time, end_time, location, shift_type, slots_needed, notes, created_by)
    VALUES (p_krt_id, p_shift_date, p_start_time, p_end_time, left(trim(p_location), 120), left(COALESCE(NULLIF(trim(p_shift_type),''), 'Rondaan'), 40), COALESCE(p_slots_needed, 4), NULLIF(left(trim(COALESCE(p_notes,'')), 500), ''), v_uid)
    RETURNING * INTO v_rec;
  ELSE
    UPDATE rt.srs_shifts SET shift_date = p_shift_date, start_time = p_start_time, end_time = p_end_time, location = left(trim(p_location), 120),
      shift_type = left(COALESCE(NULLIF(trim(p_shift_type),''), 'Rondaan'), 40), slots_needed = COALESCE(p_slots_needed, slots_needed), notes = NULLIF(left(trim(COALESCE(p_notes,'')), 500), '')
    WHERE id = p_shift_id AND krt_id = p_krt_id RETURNING * INTO v_rec;
    IF NOT FOUND THEN RAISE EXCEPTION 'Shift not found'; END IF;
  END IF;
  RETURN to_jsonb(v_rec);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_delete_srs_shift(p_shift_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_s rt.srs_shifts%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_s FROM rt.srs_shifts WHERE id = p_shift_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Shift not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_s.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.srs_shifts WHERE id = p_shift_id;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- Sign up self (SRS members) or committee assigns a member (p_member_id)
CREATE OR REPLACE FUNCTION public.rt_srs_signup(p_shift_id uuid, p_member_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_s rt.srs_shifts%ROWTYPE; v_m rt.members%ROWTYPE; v_comm boolean; v_by_comm boolean := false; v_filled int; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_s FROM rt.srs_shifts WHERE id = p_shift_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Shift not found'; END IF;
  v_comm := rt.is_committee(v_uid, v_s.krt_id);
  IF p_member_id IS NOT NULL THEN
    IF NOT v_comm THEN RAISE EXCEPTION 'Committee role required'; END IF;
    SELECT * INTO v_m FROM rt.members WHERE id = p_member_id AND krt_id = v_s.krt_id AND status = 'approved';
    v_by_comm := true;
  ELSE
    SELECT * INTO v_m FROM rt.members WHERE user_id = v_uid AND krt_id = v_s.krt_id AND status = 'approved';
    IF NOT FOUND THEN RAISE EXCEPTION 'Membership not approved for this KRT'; END IF;
    IF NOT (v_m.is_srs OR v_comm) THEN RAISE EXCEPTION 'Only SRS members can sign up'; END IF;
  END IF;
  IF v_m.id IS NULL THEN RAISE EXCEPTION 'Member not found'; END IF;
  SELECT count(*) INTO v_filled FROM rt.srs_signups WHERE shift_id = p_shift_id;
  IF v_filled >= v_s.slots_needed AND NOT v_by_comm THEN RAISE EXCEPTION 'Shift is full'; END IF;
  INSERT INTO rt.srs_signups (krt_id, shift_id, member_id, user_id, assigned_by_committee)
  VALUES (v_s.krt_id, p_shift_id, v_m.id, v_m.user_id, v_by_comm)
  ON CONFLICT (shift_id, member_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_srs_cancel(p_shift_id uuid, p_signup_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_s rt.srs_shifts%ROWTYPE; v_g rt.srs_signups%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_s FROM rt.srs_shifts WHERE id = p_shift_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Shift not found'; END IF;
  IF p_signup_id IS NOT NULL THEN
    SELECT * INTO v_g FROM rt.srs_signups WHERE id = p_signup_id AND shift_id = p_shift_id;
  ELSE
    SELECT * INTO v_g FROM rt.srs_signups WHERE shift_id = p_shift_id AND user_id = v_uid;
  END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', true); END IF;
  IF v_g.user_id <> v_uid AND NOT rt.is_committee(v_uid, v_s.krt_id) THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF v_g.user_id = v_uid AND v_g.check_in_at IS NOT NULL AND NOT rt.is_committee(v_uid, v_s.krt_id) THEN RAISE EXCEPTION 'Already checked in'; END IF;
  DELETE FROM rt.srs_signups WHERE id = v_g.id;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_srs_check(p_shift_id uuid, p_action text, p_lat double precision DEFAULT NULL, p_lng double precision DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_g rt.srs_signups%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_g FROM rt.srs_signups WHERE shift_id = p_shift_id AND user_id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not signed up for this shift'; END IF;
  IF p_action = 'in' THEN
    IF v_g.check_in_at IS NOT NULL THEN RAISE EXCEPTION 'Already checked in'; END IF;
    UPDATE rt.srs_signups SET check_in_at = now(), check_in_lat = p_lat, check_in_lng = p_lng WHERE id = v_g.id RETURNING * INTO v_g;
  ELSIF p_action = 'out' THEN
    IF v_g.check_in_at IS NULL THEN RAISE EXCEPTION 'Check in first'; END IF;
    IF v_g.check_out_at IS NOT NULL THEN RAISE EXCEPTION 'Already checked out'; END IF;
    UPDATE rt.srs_signups SET check_out_at = now(), check_out_lat = p_lat, check_out_lng = p_lng WHERE id = v_g.id RETURNING * INTO v_g;
  ELSE
    RAISE EXCEPTION 'Invalid action';
  END IF;
  RETURN to_jsonb(v_g);
END;
$function$;

-- Tentang KRT bundle
CREATE OR REPLACE FUNCTION public.rt_get_about(p_krt_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Membership not approved for this KRT'; END IF;
  RETURN jsonb_build_object(
    'is_committee', rt.is_committee(v_uid, p_krt_id),
    'krt', (SELECT to_jsonb(k) FROM rt.krts k WHERE k.id = p_krt_id),
    'ajk', (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.sort_order, a.created_at), '[]'::jsonb) FROM rt.ajk_directory a WHERE a.krt_id = p_krt_id),
    'gallery', (SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY g.created_at DESC), '[]'::jsonb) FROM rt.gallery g WHERE g.krt_id = p_krt_id)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_save_ajk_entry(p_krt_id uuid, p_id uuid, p_full_name text, p_jawatan text, p_photo_path text, p_sort_order int)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.ajk_directory%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF length(trim(COALESCE(p_full_name,''))) = 0 THEN RAISE EXCEPTION 'Name required'; END IF;
  IF p_photo_path IS NOT NULL AND p_photo_path <> '' AND split_part(p_photo_path, '/', 1) <> p_krt_id::text THEN RAISE EXCEPTION 'Invalid photo path'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO rt.ajk_directory (krt_id, full_name, jawatan, photo_path, sort_order)
    VALUES (p_krt_id, left(trim(p_full_name), 120), left(trim(COALESCE(p_jawatan,'')), 80), NULLIF(p_photo_path, ''), COALESCE(p_sort_order, 100)) RETURNING * INTO v_rec;
  ELSE
    UPDATE rt.ajk_directory SET full_name = left(trim(p_full_name), 120), jawatan = left(trim(COALESCE(p_jawatan,'')), 80),
      photo_path = CASE WHEN p_photo_path IS NULL THEN photo_path ELSE NULLIF(p_photo_path, '') END, sort_order = COALESCE(p_sort_order, sort_order)
    WHERE id = p_id AND krt_id = p_krt_id RETURNING * INTO v_rec;
    IF NOT FOUND THEN RAISE EXCEPTION 'Entry not found'; END IF;
  END IF;
  RETURN to_jsonb(v_rec);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_delete_ajk_entry(p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.ajk_directory%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.ajk_directory WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', true); END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.ajk_directory WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'photo_path', v_rec.photo_path);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_add_gallery(p_krt_id uuid, p_photo_path text, p_caption text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.gallery%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF p_photo_path IS NULL OR split_part(p_photo_path, '/', 1) <> p_krt_id::text THEN RAISE EXCEPTION 'Invalid photo path'; END IF;
  INSERT INTO rt.gallery (krt_id, photo_path, caption, created_by) VALUES (p_krt_id, p_photo_path, left(trim(COALESCE(p_caption,'')), 300), v_uid) RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_delete_gallery(p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.gallery%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.gallery WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', true); END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.gallery WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'photo_path', v_rec.photo_path);
END;
$function$;

-- D'Kebun
CREATE OR REPLACE FUNCTION public.rt_list_garden(p_krt_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_comm boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Membership not approved for this KRT'; END IF;
  v_comm := rt.is_committee(v_uid, p_krt_id);
  RETURN jsonb_build_object(
    'is_committee', v_comm,
    'garden_about', (SELECT garden_about FROM rt.krts WHERE id = p_krt_id),
    'posts', (
      SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.created_at DESC), '[]'::jsonb) FROM (
        SELECT p.id, p.crop, p.quantity, p.pickup_at, p.location, p.notes, p.status, p.created_at,
          (SELECT count(*) FROM rt.garden_requests r WHERE r.post_id = p.id AND r.status <> 'cancelled') AS request_count,
          (SELECT r.status FROM rt.garden_requests r WHERE r.post_id = p.id AND r.user_id = v_uid LIMIT 1) AS my_status,
          CASE WHEN v_comm THEN (
            SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'created_at', r.created_at, 'full_name', m.full_name, 'unit_address', m.unit_address, 'phone', m.phone) ORDER BY r.created_at), '[]'::jsonb)
            FROM rt.garden_requests r LEFT JOIN rt.members m ON m.user_id = r.user_id AND m.krt_id = r.krt_id
            WHERE r.post_id = p.id AND r.status <> 'cancelled') ELSE NULL END AS requests
        FROM rt.garden_posts p WHERE p.krt_id = p_krt_id
        LIMIT 50
      ) t)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_save_garden_post(p_krt_id uuid, p_id uuid, p_crop text, p_quantity text, p_pickup_at timestamptz, p_location text, p_notes text, p_status text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.garden_posts%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF length(trim(COALESCE(p_crop,''))) = 0 THEN RAISE EXCEPTION 'Crop required'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open','closed') THEN RAISE EXCEPTION 'Invalid status'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO rt.garden_posts (krt_id, crop, quantity, pickup_at, location, notes, status, created_by)
    VALUES (p_krt_id, left(trim(p_crop), 120), left(trim(COALESCE(p_quantity,'')), 80), p_pickup_at,
      COALESCE(NULLIF(left(trim(COALESCE(p_location,'')), 200), ''), 'D''Kebun Komuniti, berdekatan Masjid Al-Hidayah, Jalan Penchala Indah'),
      NULLIF(left(trim(COALESCE(p_notes,'')), 500), ''), COALESCE(p_status, 'open'), v_uid) RETURNING * INTO v_rec;
  ELSE
    UPDATE rt.garden_posts SET crop = left(trim(p_crop), 120), quantity = left(trim(COALESCE(p_quantity,'')), 80), pickup_at = p_pickup_at,
      location = COALESCE(NULLIF(left(trim(COALESCE(p_location,'')), 200), ''), location), notes = NULLIF(left(trim(COALESCE(p_notes,'')), 500), ''), status = COALESCE(p_status, status)
    WHERE id = p_id AND krt_id = p_krt_id RETURNING * INTO v_rec;
    IF NOT FOUND THEN RAISE EXCEPTION 'Post not found'; END IF;
  END IF;
  RETURN to_jsonb(v_rec);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_delete_garden_post(p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.garden_posts%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.garden_posts WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', true); END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.garden_posts WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_request_garden_share(p_post_id uuid, p_cancel boolean DEFAULT false)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_p rt.garden_posts%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_p FROM rt.garden_posts WHERE id = p_post_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found'; END IF;
  IF NOT rt.is_approved_member(v_uid, v_p.krt_id) THEN RAISE EXCEPTION 'Membership not approved for this KRT'; END IF;
  IF p_cancel THEN
    UPDATE rt.garden_requests SET status = 'cancelled' WHERE post_id = p_post_id AND user_id = v_uid AND status = 'requested';
  ELSE
    IF v_p.status <> 'open' THEN RAISE EXCEPTION 'Harvest is closed'; END IF;
    INSERT INTO rt.garden_requests (krt_id, post_id, user_id, status) VALUES (v_p.krt_id, p_post_id, v_uid, 'requested')
    ON CONFLICT (post_id, user_id) DO UPDATE SET status = CASE WHEN rt.garden_requests.status = 'given' THEN 'given' ELSE 'requested' END;
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_mark_garden_request(p_request_id uuid, p_status text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_r rt.garden_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_r FROM rt.garden_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_r.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF p_status NOT IN ('requested','given','cancelled') THEN RAISE EXCEPTION 'Invalid status'; END IF;
  UPDATE rt.garden_requests SET status = p_status WHERE id = p_request_id RETURNING * INTO v_r;
  RETURN to_jsonb(v_r);
END;
$function$;

-- Legal info
CREATE OR REPLACE FUNCTION public.rt_list_legal(p_krt_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Membership not approved for this KRT'; END IF;
  RETURN jsonb_build_object('is_committee', rt.is_committee(v_uid, p_krt_id),
    'cards', (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.sort_order, l.updated_at), '[]'::jsonb) FROM rt.legal_cards l WHERE l.krt_id = p_krt_id));
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_save_legal_card(p_krt_id uuid, p_id uuid, p_title text, p_body text, p_source_label text, p_source_url text, p_sort_order int)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.legal_cards%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF length(trim(COALESCE(p_title,''))) = 0 OR length(trim(COALESCE(p_body,''))) = 0 THEN RAISE EXCEPTION 'Title and body required'; END IF;
  IF COALESCE(p_source_url,'') <> '' AND p_source_url !~* '^https?://' THEN RAISE EXCEPTION 'Source URL must start with http'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO rt.legal_cards (krt_id, title, body, source_label, source_url, sort_order)
    VALUES (p_krt_id, left(trim(p_title), 150), left(trim(p_body), 3000), left(trim(COALESCE(p_source_label,'')), 200), left(trim(COALESCE(p_source_url,'')), 400), COALESCE(p_sort_order, 100)) RETURNING * INTO v_rec;
  ELSE
    UPDATE rt.legal_cards SET title = left(trim(p_title), 150), body = left(trim(p_body), 3000), source_label = left(trim(COALESCE(p_source_label,'')), 200),
      source_url = left(trim(COALESCE(p_source_url,'')), 400), sort_order = COALESCE(p_sort_order, sort_order), updated_at = now()
    WHERE id = p_id AND krt_id = p_krt_id RETURNING * INTO v_rec;
    IF NOT FOUND THEN RAISE EXCEPTION 'Card not found'; END IF;
  END IF;
  RETURN to_jsonb(v_rec);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rt_delete_legal_card(p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'rt', 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec rt.legal_cards%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.legal_cards WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', true); END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.legal_cards WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- Grants: authenticated only (rt_list_krts stays anon-readable, SECURITY INVOKER)
DO $do$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('rt_update_krt_profile','rt_set_member_srs','rt_list_srs_shifts','rt_save_srs_shift','rt_delete_srs_shift','rt_srs_signup','rt_srs_cancel','rt_srs_check','rt_get_about','rt_save_ajk_entry','rt_delete_ajk_entry','rt_add_gallery','rt_delete_gallery','rt_list_garden','rt_save_garden_post','rt_delete_garden_post','rt_request_garden_share','rt_mark_garden_request','rt_list_legal','rt_save_legal_card','rt_delete_legal_card')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
  END LOOP;
END $do$;
