
-- 1. List KRTs (public for signup dropdown)
CREATE OR REPLACE FUNCTION public.rt_list_krts()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id, 'slug', slug, 'name', name, 'area', area, 'state', state, 'is_demo', is_demo
  ) ORDER BY is_demo DESC, name ASC), '[]'::jsonb)
  FROM rt.krts;
$$;
REVOKE ALL ON FUNCTION public.rt_list_krts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_list_krts() TO anon, authenticated;

-- 2. Get current user's memberships
CREATE OR REPLACE FUNCTION public.rt_get_me()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'krt_id', m.krt_id,
    'krt_name', k.name,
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
    'created_at', m.created_at
  ) ORDER BY m.created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM rt.members m
  JOIN rt.krts k ON k.id = m.krt_id
  WHERE m.user_id = v_uid;

  RETURN jsonb_build_object('user_id', v_uid, 'memberships', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_get_me() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_get_me() TO authenticated;

-- 3. Register resident membership (pending approval, requires PDPA consent)
CREATE OR REPLACE FUNCTION public.rt_register_member(
  p_krt_id uuid,
  p_full_name text,
  p_unit_address text,
  p_phone text,
  p_pdpa_consent boolean
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.members%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT COALESCE(p_pdpa_consent, false) THEN
    RAISE EXCEPTION 'PDPA consent is required';
  END IF;
  IF length(trim(COALESCE(p_full_name,''))) < 2 THEN
    RAISE EXCEPTION 'Full name is required';
  END IF;
  IF length(trim(COALESCE(p_unit_address,''))) < 2 THEN
    RAISE EXCEPTION 'Unit/address is required';
  END IF;
  IF length(trim(COALESCE(p_phone,''))) < 6 THEN
    RAISE EXCEPTION 'Phone number is required';
  END IF;

  INSERT INTO rt.members (krt_id, user_id, full_name, unit_address, phone, role, status, pdpa_consent, pdpa_consented_at)
  VALUES (p_krt_id, v_uid, trim(p_full_name), trim(p_unit_address), trim(p_phone), 'resident', 'pending', true, now())
  ON CONFLICT (krt_id, user_id) DO UPDATE
    SET full_name = EXCLUDED.full_name,
        unit_address = EXCLUDED.unit_address,
        phone = EXCLUDED.phone,
        pdpa_consent = true,
        pdpa_consented_at = COALESCE(rt.members.pdpa_consented_at, now())
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_register_member(uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_register_member(uuid, text, text, text, boolean) TO authenticated;

-- 4. Home bundle (KRT info, member, counts, SOS committee contacts, latest notices)
CREATE OR REPLACE FUNCTION public.rt_get_home_bundle(p_krt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_comm boolean;
  v_krt jsonb;
  v_me jsonb;
  v_sos jsonb;
  v_notices jsonb;
  v_my_complaints_open int;
  v_dash jsonb := NULL;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN
    RAISE EXCEPTION 'Membership not approved for this KRT';
  END IF;

  v_is_comm := rt.is_committee(v_uid, p_krt_id);

  SELECT to_jsonb(k) INTO v_krt FROM rt.krts k WHERE k.id = p_krt_id;
  SELECT to_jsonb(m) INTO v_me FROM rt.members m WHERE m.user_id = v_uid AND m.krt_id = p_krt_id LIMIT 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'full_name', m.full_name,
    'role', m.role,
    'biro', m.biro,
    'phone', m.phone
  ) ORDER BY
    CASE m.role
      WHEN 'pengerusi' THEN 1
      WHEN 'setiausaha' THEN 2
      WHEN 'bendahari' THEN 3
      WHEN 'ajk' THEN 4
      ELSE 5
    END, m.full_name), '[]'::jsonb)
  INTO v_sos
  FROM rt.members m
  WHERE m.krt_id = p_krt_id
    AND m.status = 'approved'
    AND (m.show_in_sos = true OR m.role IN ('pengerusi','setiausaha','bendahari','ajk'));

  SELECT count(*) INTO v_my_complaints_open
  FROM rt.complaints
  WHERE krt_id = p_krt_id AND reporter_id = v_uid AND status <> 'selesai';

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_notices
  FROM (
    SELECT n.id, n.kind, n.title, n.body, n.event_date, n.event_location, n.pinned, n.created_by_name, n.created_at,
      (SELECT COALESCE(sum(r.pax), 0) FROM rt.event_rsvps r WHERE r.notice_id = n.id AND r.status = 'hadir') AS rsvp_count,
      (SELECT jsonb_build_object('status', r.status, 'pax', r.pax) FROM rt.event_rsvps r WHERE r.notice_id = n.id AND r.user_id = v_uid LIMIT 1) AS my_rsvp
    FROM rt.notices n
    WHERE n.krt_id = p_krt_id
    ORDER BY n.pinned DESC, n.created_at DESC
    LIMIT 5
  ) t;

  IF v_is_comm THEN
    SELECT jsonb_build_object(
      'complaints_total', (SELECT count(*) FROM rt.complaints WHERE krt_id = p_krt_id),
      'complaints_pending', (SELECT count(*) FROM rt.complaints WHERE krt_id = p_krt_id AND status <> 'selesai'),
      'complaints_resolved', (SELECT count(*) FROM rt.complaints WHERE krt_id = p_krt_id AND status = 'selesai'),
      'pending_residents', (SELECT count(*) FROM rt.members WHERE krt_id = p_krt_id AND status = 'pending'),
      'approved_residents', (SELECT count(*) FROM rt.members WHERE krt_id = p_krt_id AND status = 'approved'),
      'pending_businesses', (SELECT count(*) FROM rt.businesses WHERE krt_id = p_krt_id AND status = 'pending'),
      'approved_businesses', (SELECT count(*) FROM rt.businesses WHERE krt_id = p_krt_id AND status = 'approved')
    ) INTO v_dash;
  END IF;

  RETURN jsonb_build_object(
    'krt', v_krt,
    'member', v_me,
    'is_committee', v_is_comm,
    'my_open_complaints', v_my_complaints_open,
    'sos_contacts', v_sos,
    'recent_notices', v_notices,
    'dashboard', v_dash
  );
END;
$$;
REVOKE ALL ON FUNCTION public.rt_get_home_bundle(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_get_home_bundle(uuid) TO authenticated;

-- 5. List complaints (mine or all for committee)
CREATE OR REPLACE FUNCTION public.rt_list_complaints(p_krt_id uuid, p_scope text DEFAULT 'mine')
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_comm boolean;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  v_is_comm := rt.is_committee(v_uid, p_krt_id);
  IF p_scope = 'all' AND NOT v_is_comm THEN
    RAISE EXCEPTION 'Committee role required';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT c.*,
      m.full_name AS reporter_name,
      m.unit_address AS reporter_unit,
      m.phone AS reporter_phone,
      (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', h.id,
          'from_status', h.from_status,
          'to_status', h.to_status,
          'note', h.note,
          'changed_by_name', h.changed_by_name,
          'created_at', h.created_at
        ) ORDER BY h.created_at ASC), '[]'::jsonb)
        FROM rt.complaint_history h WHERE h.complaint_id = c.id
      ) AS history
    FROM rt.complaints c
    LEFT JOIN rt.members m ON m.user_id = c.reporter_id AND m.krt_id = c.krt_id
    WHERE c.krt_id = p_krt_id
      AND (p_scope = 'all' OR c.reporter_id = v_uid)
    ORDER BY c.created_at DESC
    LIMIT 100
  ) t;

  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.rt_list_complaints(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_list_complaints(uuid, text) TO authenticated;

-- 6. Create complaint
CREATE OR REPLACE FUNCTION public.rt_create_complaint(
  p_krt_id uuid,
  p_category text,
  p_title text,
  p_description text,
  p_photo_path text DEFAULT NULL,
  p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_seq int;
  v_ref text;
  v_rec rt.complaints%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN
    RAISE EXCEPTION 'Membership not approved';
  END IF;
  IF length(trim(COALESCE(p_title,''))) < 3 THEN
    RAISE EXCEPTION 'Title is required';
  END IF;
  IF length(trim(COALESCE(p_description,''))) < 5 THEN
    RAISE EXCEPTION 'Description is required';
  END IF;

  SELECT full_name INTO v_name FROM rt.members WHERE user_id = v_uid AND krt_id = p_krt_id LIMIT 1;
  SELECT count(*) + 1 INTO v_seq FROM rt.complaints WHERE krt_id = p_krt_id;
  v_ref := 'ADU-' || to_char(now(), 'YYYY') || '-' || lpad(v_seq::text, 4, '0');

  INSERT INTO rt.complaints (krt_id, reporter_id, ref_no, category, title, description, photo_path, lat, lng, status)
  VALUES (p_krt_id, v_uid, v_ref, p_category, trim(p_title), trim(p_description), NULLIF(trim(COALESCE(p_photo_path,'')),''), p_lat, p_lng, 'diterima')
  RETURNING * INTO v_rec;

  INSERT INTO rt.complaint_history (krt_id, complaint_id, from_status, to_status, note, changed_by, changed_by_name)
  VALUES (p_krt_id, v_rec.id, NULL, 'diterima', 'Aduan dihantar oleh penduduk', v_uid, COALESCE(v_name, 'Penduduk'));

  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_create_complaint(uuid, text, text, text, text, double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_create_complaint(uuid, text, text, text, text, double precision, double precision) TO authenticated;

-- 7. Update complaint status (committee only)
CREATE OR REPLACE FUNCTION public.rt_update_complaint_status(
  p_complaint_id uuid,
  p_status text,
  p_assigned_to_name text DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old rt.complaints%ROWTYPE;
  v_new rt.complaints%ROWTYPE;
  v_actor text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_old FROM rt.complaints WHERE id = p_complaint_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Complaint not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_old.krt_id) THEN
    RAISE EXCEPTION 'Committee role required';
  END IF;

  SELECT full_name INTO v_actor FROM rt.members WHERE user_id = v_uid AND (krt_id = v_old.krt_id OR role = 'platform_admin') LIMIT 1;

  UPDATE rt.complaints
  SET status = p_status,
      assigned_to_name = COALESCE(NULLIF(trim(COALESCE(p_assigned_to_name,'')),''), assigned_to_name),
      resolution_note = CASE WHEN p_status = 'selesai' AND NULLIF(trim(COALESCE(p_note,'')),'') IS NOT NULL THEN trim(p_note) ELSE resolution_note END,
      updated_at = now()
  WHERE id = p_complaint_id
  RETURNING * INTO v_new;

  INSERT INTO rt.complaint_history (krt_id, complaint_id, from_status, to_status, note, changed_by, changed_by_name)
  VALUES (v_old.krt_id, p_complaint_id, v_old.status, p_status, NULLIF(trim(COALESCE(p_note,'')),''), v_uid, COALESCE(v_actor, 'AJK'));

  RETURN to_jsonb(v_new);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_update_complaint_status(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_update_complaint_status(uuid, text, text, text) TO authenticated;

-- 8. Resident confirm & rate resolved complaint
CREATE OR REPLACE FUNCTION public.rt_rate_complaint(
  p_complaint_id uuid,
  p_rating smallint,
  p_feedback text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.complaints%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.complaints WHERE id = p_complaint_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Complaint not found'; END IF;
  IF v_rec.reporter_id <> v_uid THEN RAISE EXCEPTION 'Only the reporter can rate'; END IF;
  IF v_rec.status <> 'selesai' THEN RAISE EXCEPTION 'Complaint is not resolved yet'; END IF;
  IF p_rating < 1 OR p_rating > 5 THEN RAISE EXCEPTION 'Rating must be 1 to 5'; END IF;

  UPDATE rt.complaints
  SET resident_confirmed = true,
      resident_rating = p_rating,
      resident_feedback = NULLIF(trim(COALESCE(p_feedback,'')),''),
      updated_at = now()
  WHERE id = p_complaint_id
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_rate_complaint(uuid, smallint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_rate_complaint(uuid, smallint, text) TO authenticated;

-- 9. Notices list
CREATE OR REPLACE FUNCTION public.rt_list_notices(p_krt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Not authorized'; END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT n.id, n.krt_id, n.kind, n.title, n.body, n.event_date, n.event_location, n.pinned, n.created_by_name, n.created_at,
      (SELECT COALESCE(sum(r.pax), 0) FROM rt.event_rsvps r WHERE r.notice_id = n.id AND r.status = 'hadir') AS rsvp_count,
      (SELECT jsonb_build_object('status', r.status, 'pax', r.pax) FROM rt.event_rsvps r WHERE r.notice_id = n.id AND r.user_id = v_uid LIMIT 1) AS my_rsvp
    FROM rt.notices n
    WHERE n.krt_id = p_krt_id
    ORDER BY n.pinned DESC, n.created_at DESC
    LIMIT 60
  ) t;

  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.rt_list_notices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_list_notices(uuid) TO authenticated;

-- 10. Create notice (committee only)
CREATE OR REPLACE FUNCTION public.rt_create_notice(
  p_krt_id uuid,
  p_kind text,
  p_title text,
  p_body text,
  p_event_date timestamptz DEFAULT NULL,
  p_event_location text DEFAULT NULL,
  p_pinned boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor text;
  v_rec rt.notices%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  SELECT full_name INTO v_actor FROM rt.members WHERE user_id = v_uid AND (krt_id = p_krt_id OR role = 'platform_admin') LIMIT 1;

  INSERT INTO rt.notices (krt_id, kind, title, body, event_date, event_location, pinned, created_by, created_by_name)
  VALUES (p_krt_id, p_kind, trim(p_title), trim(p_body), p_event_date, NULLIF(trim(COALESCE(p_event_location,'')),''), COALESCE(p_pinned, false), v_uid, COALESCE(v_actor, 'AJK'))
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_create_notice(uuid, text, text, text, timestamptz, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_create_notice(uuid, text, text, text, timestamptz, text, boolean) TO authenticated;

-- 11. Delete notice (committee only)
CREATE OR REPLACE FUNCTION public.rt_delete_notice(p_notice_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_krt_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT krt_id INTO v_krt_id FROM rt.notices WHERE id = p_notice_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT rt.is_committee(v_uid, v_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.notices WHERE id = p_notice_id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.rt_delete_notice(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_delete_notice(uuid) TO authenticated;

-- 12. RSVP for event notice
CREATE OR REPLACE FUNCTION public.rt_rsvp_notice(
  p_notice_id uuid,
  p_status text DEFAULT 'hadir',
  p_pax smallint DEFAULT 1
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_krt_id uuid;
  v_rec rt.event_rsvps%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT krt_id INTO v_krt_id FROM rt.notices WHERE id = p_notice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Notice not found'; END IF;
  IF NOT rt.is_approved_member(v_uid, v_krt_id) THEN RAISE EXCEPTION 'Not authorized'; END IF;

  INSERT INTO rt.event_rsvps (krt_id, notice_id, user_id, status, pax)
  VALUES (v_krt_id, p_notice_id, v_uid, p_status, GREATEST(1, LEAST(20, COALESCE(p_pax, 1))))
  ON CONFLICT (notice_id, user_id) DO UPDATE
    SET status = EXCLUDED.status, pax = EXCLUDED.pax
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_rsvp_notice(uuid, text, smallint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_rsvp_notice(uuid, text, smallint) TO authenticated;

-- 13. List businesses
CREATE OR REPLACE FUNCTION public.rt_list_businesses(p_krt_id uuid, p_include_pending boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_comm boolean;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Not authorized'; END IF;
  v_is_comm := rt.is_committee(v_uid, p_krt_id);

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT b.*, m.full_name AS owner_name
    FROM rt.businesses b
    LEFT JOIN rt.members m ON m.user_id = b.owner_id AND m.krt_id = b.krt_id
    WHERE b.krt_id = p_krt_id
      AND (
        b.status = 'approved'
        OR b.owner_id = v_uid
        OR (p_include_pending AND v_is_comm)
      )
    ORDER BY CASE b.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, b.created_at DESC
    LIMIT 100
  ) t;

  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.rt_list_businesses(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_list_businesses(uuid, boolean) TO authenticated;

-- 14. Submit business listing (pending approval)
CREATE OR REPLACE FUNCTION public.rt_create_business(
  p_krt_id uuid,
  p_name text,
  p_category text,
  p_description text,
  p_phone text,
  p_whatsapp text DEFAULT NULL,
  p_promo text DEFAULT NULL,
  p_unit_location text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.businesses%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Not authorized'; END IF;

  INSERT INTO rt.businesses (krt_id, owner_id, name, category, description, phone, whatsapp, promo, unit_location, status)
  VALUES (
    p_krt_id, v_uid, trim(p_name), p_category, trim(p_description), trim(p_phone),
    NULLIF(trim(COALESCE(p_whatsapp,'')),''), NULLIF(trim(COALESCE(p_promo,'')),''),
    NULLIF(trim(COALESCE(p_unit_location,'')),''), 'pending'
  )
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_create_business(uuid, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_create_business(uuid, text, text, text, text, text, text, text) TO authenticated;

-- 15. Review business (committee only)
CREATE OR REPLACE FUNCTION public.rt_review_business(p_business_id uuid, p_status text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.businesses%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.businesses WHERE id = p_business_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Business not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF p_status NOT IN ('approved','rejected','pending') THEN RAISE EXCEPTION 'Invalid status'; END IF;

  UPDATE rt.businesses
  SET status = p_status,
      approved_by = CASE WHEN p_status = 'approved' THEN v_uid ELSE approved_by END,
      approved_at = CASE WHEN p_status = 'approved' THEN now() ELSE approved_at END
  WHERE id = p_business_id
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_review_business(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_review_business(uuid, text) TO authenticated;

-- 16. List members (committee only)
CREATE OR REPLACE FUNCTION public.rt_list_members(p_krt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT m.id, m.krt_id, m.user_id, m.full_name, m.unit_address, m.phone, m.role, m.biro, m.status, m.show_in_sos, m.pdpa_consent, m.created_at
    FROM rt.members m
    WHERE m.krt_id = p_krt_id
    ORDER BY CASE m.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, m.created_at DESC
    LIMIT 200
  ) t;

  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.rt_list_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_list_members(uuid) TO authenticated;

-- 17. Review member (approve/reject/change role) — committee only
CREATE OR REPLACE FUNCTION public.rt_review_member(
  p_member_id uuid,
  p_status text,
  p_role text DEFAULT NULL,
  p_biro text DEFAULT NULL,
  p_show_in_sos boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.members%ROWTYPE;
  v_target_role text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_rec FROM rt.members WHERE id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_rec.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;

  v_target_role := COALESCE(p_role, v_rec.role);
  IF v_target_role = 'platform_admin' AND NOT rt.is_platform_admin(v_uid) THEN
    RAISE EXCEPTION 'Only platform admin can assign platform_admin';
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
$$;
REVOKE ALL ON FUNCTION public.rt_review_member(uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_review_member(uuid, text, text, text, boolean) TO authenticated;

-- 18. Update KRT emergency police contact (committee only)
CREATE OR REPLACE FUNCTION public.rt_update_krt_emergency(
  p_krt_id uuid,
  p_police_name text,
  p_police_phone text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.krts%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;

  UPDATE rt.krts
  SET emergency_police_name = trim(p_police_name),
      emergency_police_phone = trim(p_police_phone)
  WHERE id = p_krt_id
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;
REVOKE ALL ON FUNCTION public.rt_update_krt_emergency(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_update_krt_emergency(uuid, text, text) TO authenticated;

-- 19. Monthly summary & CSV export data (committee only)
CREATE OR REPLACE FUNCTION public.rt_monthly_summary(p_krt_id uuid, p_year int, p_month int)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = rt, public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_start timestamptz;
  v_end timestamptz;
  v_by_cat jsonb;
  v_by_status jsonb;
  v_rows jsonb;
  v_total int;
  v_resolved int;
  v_avg_rating numeric;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;

  v_start := make_timestamptz(p_year, p_month, 1, 0, 0, 0, 'Asia/Kuala_Lumpur');
  v_end := v_start + interval '1 month';

  SELECT count(*), count(*) FILTER (WHERE status = 'selesai'), round(avg(resident_rating), 2)
  INTO v_total, v_resolved, v_avg_rating
  FROM rt.complaints
  WHERE krt_id = p_krt_id AND created_at >= v_start AND created_at < v_end;

  SELECT COALESCE(jsonb_object_agg(category, cnt), '{}'::jsonb)
  INTO v_by_cat
  FROM (
    SELECT category, count(*) AS cnt
    FROM rt.complaints
    WHERE krt_id = p_krt_id AND created_at >= v_start AND created_at < v_end
    GROUP BY category
  ) s;

  SELECT COALESCE(jsonb_object_agg(status, cnt), '{}'::jsonb)
  INTO v_by_status
  FROM (
    SELECT status, count(*) AS cnt
    FROM rt.complaints
    WHERE krt_id = p_krt_id AND created_at >= v_start AND created_at < v_end
    GROUP BY status
  ) s;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ref_no', c.ref_no,
    'created_at', c.created_at,
    'category', c.category,
    'title', c.title,
    'status', c.status,
    'reporter_name', COALESCE(m.full_name, ''),
    'reporter_unit', COALESCE(m.unit_address, ''),
    'assigned_to', COALESCE(c.assigned_to_name, ''),
    'rating', c.resident_rating
  ) ORDER BY c.created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM rt.complaints c
  LEFT JOIN rt.members m ON m.user_id = c.reporter_id AND m.krt_id = c.krt_id
  WHERE c.krt_id = p_krt_id AND c.created_at >= v_start AND c.created_at < v_end;

  RETURN jsonb_build_object(
    'year', p_year,
    'month', p_month,
    'total', v_total,
    'resolved', v_resolved,
    'pending', v_total - v_resolved,
    'avg_rating', v_avg_rating,
    'by_category', v_by_cat,
    'by_status', v_by_status,
    'rows', v_rows
  );
END;
$$;
REVOKE ALL ON FUNCTION public.rt_monthly_summary(uuid, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rt_monthly_summary(uuid, int, int) TO authenticated;

-- Seed clearly-labelled DEMO notices for KRT Demo (idempotent)
INSERT INTO rt.notices (krt_id, kind, title, body, event_date, event_location, pinned, created_by_name)
SELECT k.id, 'pengumuman',
  '[DEMO] Selamat Datang ke RT Connect — KRT Demo',
  'Ini adalah papan notis contoh untuk KRT Demo. Penduduk boleh melihat pengumuman rasmi, amaran keselamatan, dan aktiviti kejiranan serta berkongsi terus ke WhatsApp.',
  NULL, NULL, true, 'AJK Demo'
FROM rt.krts k
WHERE k.slug = 'krt-demo'
  AND NOT EXISTS (SELECT 1 FROM rt.notices n WHERE n.krt_id = k.id AND n.title LIKE '[DEMO] Selamat Datang%');

INSERT INTO rt.notices (krt_id, kind, title, body, event_date, event_location, pinned, created_by_name)
SELECT k.id, 'aktiviti',
  '[DEMO] Gotong-Royong Perdana & Jamuan Ringan',
  'Jemput semua penduduk KRT Demo menyertai gotong-royong membersihkan longkang dan taman permainan. Sarapan pagi disediakan. Sila klik Hadir untuk RSVP.',
  now() + interval '5 days', 'Balai Raya Taman Harmoni (Demo)', false, 'Setiausaha Demo'
FROM rt.krts k
WHERE k.slug = 'krt-demo'
  AND NOT EXISTS (SELECT 1 FROM rt.notices n WHERE n.krt_id = k.id AND n.title LIKE '[DEMO] Gotong-Royong%');

INSERT INTO rt.notices (krt_id, kind, title, body, event_date, event_location, pinned, created_by_name)
SELECT k.id, 'amaran',
  '[DEMO] Amaran Cuaca & Rondaan SRS Malam Ini',
  'Hujan lebat dijangka lewat petang ini. Sila pastikan kenderaan tidak diletakkan di kawasan rendah. Rondaan SRS bermula jam 11:00 malam.',
  NULL, NULL, false, 'Biro Keselamatan Demo'
FROM rt.krts k
WHERE k.slug = 'krt-demo'
  AND NOT EXISTS (SELECT 1 FROM rt.notices n WHERE n.krt_id = k.id AND n.title LIKE '[DEMO] Amaran Cuaca%');

SELECT count(*) AS rt_rpc_count FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname LIKE 'rt_%';


-- Revoke anon execute & set rt_list_krts to SECURITY INVOKER

REVOKE EXECUTE ON FUNCTION
  public.rt_get_me(),
  public.rt_register_member(uuid, text, text, text, boolean),
  public.rt_get_home_bundle(uuid),
  public.rt_list_complaints(uuid, text),
  public.rt_create_complaint(uuid, text, text, text, text, double precision, double precision),
  public.rt_update_complaint_status(uuid, text, text, text),
  public.rt_rate_complaint(uuid, smallint, text),
  public.rt_list_notices(uuid),
  public.rt_create_notice(uuid, text, text, text, timestamptz, text, boolean),
  public.rt_delete_notice(uuid),
  public.rt_rsvp_notice(uuid, text, smallint),
  public.rt_list_businesses(uuid, boolean),
  public.rt_create_business(uuid, text, text, text, text, text, text, text),
  public.rt_review_business(uuid, text),
  public.rt_list_members(uuid),
  public.rt_review_member(uuid, text, text, text, boolean),
  public.rt_update_krt_emergency(uuid, text, text),
  public.rt_monthly_summary(uuid, int, int)
FROM anon;

-- Also make rt_list_krts SECURITY INVOKER with minimal SELECT on rt.krts so zero anon SECURITY DEFINER exists!
GRANT USAGE ON SCHEMA rt TO anon, authenticated;
GRANT SELECT ON rt.krts TO anon, authenticated;
ALTER FUNCTION public.rt_list_krts() SECURITY INVOKER;
