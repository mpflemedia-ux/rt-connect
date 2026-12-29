-- Part C: New modules — (1) Undian/Polls, (2) Tempahan Dewan/Balai, (3) Senarai Kebajikan (Committee-Only)

-- ==================== 1. UNDIAN / POLLS ====================
CREATE TABLE IF NOT EXISTS rt.polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  question text NOT NULL,
  options jsonb NOT NULL,
  opens_at timestamptz NOT NULL DEFAULT now(),
  closes_at timestamptz,
  show_results text NOT NULL DEFAULT 'always' CHECK (show_results IN ('always','after_vote','after_close','committee_only')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_polls_krt ON rt.polls (krt_id, created_at DESC);
ALTER TABLE rt.polls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "polls_member_select" ON rt.polls;
DROP POLICY IF EXISTS "polls_comm_all" ON rt.polls;
CREATE POLICY "polls_member_select" ON rt.polls FOR SELECT TO authenticated
  USING (rt.is_approved_member((SELECT auth.uid()), krt_id));
CREATE POLICY "polls_comm_all" ON rt.polls FOR ALL TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (rt.is_committee((SELECT auth.uid()), krt_id));

CREATE TABLE IF NOT EXISTS rt.poll_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  poll_id uuid NOT NULL REFERENCES rt.polls(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  option_index int NOT NULL CHECK (option_index >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (poll_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_rt_poll_votes_poll ON rt.poll_votes (poll_id);
ALTER TABLE rt.poll_votes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "poll_votes_select" ON rt.poll_votes;
DROP POLICY IF EXISTS "poll_votes_insert" ON rt.poll_votes;
CREATE POLICY "poll_votes_select" ON rt.poll_votes FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR rt.is_committee((SELECT auth.uid()), krt_id));
CREATE POLICY "poll_votes_insert" ON rt.poll_votes FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id AND rt.is_approved_member((SELECT auth.uid()), krt_id));

CREATE OR REPLACE FUNCTION public.rt_list_polls(p_krt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_comm boolean;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Membership not approved'; END IF;
  v_comm := rt.is_committee(v_uid, p_krt_id);

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.is_active DESC, t.created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      p.id, p.krt_id, p.question, p.options, p.opens_at, p.closes_at, p.show_results, p.status, p.created_at,
      (p.status = 'open' AND now() >= p.opens_at AND (p.closes_at IS NULL OR now() <= p.closes_at)) AS is_active,
      (SELECT v.option_index FROM rt.poll_votes v WHERE v.poll_id = p.id AND v.user_id = v_uid LIMIT 1) AS my_vote,
      (SELECT count(*)::int FROM rt.poll_votes v WHERE v.poll_id = p.id) AS total_votes,
      CASE
        WHEN v_comm
          OR p.show_results = 'always'
          OR (p.show_results = 'after_vote' AND EXISTS (SELECT 1 FROM rt.poll_votes v WHERE v.poll_id = p.id AND v.user_id = v_uid))
          OR (p.show_results = 'after_close' AND (p.status = 'closed' OR (p.closes_at IS NOT NULL AND now() > p.closes_at)))
        THEN (
          SELECT COALESCE(jsonb_agg(COALESCE(cnt.c, 0) ORDER BY idx.i), '[]'::jsonb)
          FROM generate_series(0, GREATEST(jsonb_array_length(p.options) - 1, 0)) AS idx(i)
          LEFT JOIN (
            SELECT option_index, count(*)::int AS c FROM rt.poll_votes WHERE poll_id = p.id GROUP BY option_index
          ) cnt ON cnt.option_index = idx.i
        )
        ELSE NULL
      END AS counts
    FROM rt.polls p
    WHERE p.krt_id = p_krt_id
    LIMIT 60
  ) t;
  RETURN jsonb_build_object('polls', v_rows, 'is_committee', v_comm);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_save_poll(
  p_krt_id uuid, p_id uuid, p_question text, p_options jsonb,
  p_opens_at timestamptz DEFAULT NULL, p_closes_at timestamptz DEFAULT NULL,
  p_show_results text DEFAULT 'always', p_status text DEFAULT 'open'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec rt.polls%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF length(trim(COALESCE(p_question,''))) < 3 THEN RAISE EXCEPTION 'Question required'; END IF;
  IF p_options IS NULL OR jsonb_typeof(p_options) <> 'array' OR jsonb_array_length(p_options) < 2 THEN
    RAISE EXCEPTION 'At least 2 options required';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO rt.polls (krt_id, question, options, opens_at, closes_at, show_results, status, created_by)
    VALUES (p_krt_id, trim(p_question), p_options, COALESCE(p_opens_at, now()), p_closes_at, COALESCE(p_show_results, 'always'), COALESCE(p_status, 'open'), v_uid)
    RETURNING * INTO v_rec;
  ELSE
    UPDATE rt.polls
    SET question = trim(p_question),
        options = p_options,
        opens_at = COALESCE(p_opens_at, opens_at),
        closes_at = p_closes_at,
        show_results = COALESCE(p_show_results, show_results),
        status = COALESCE(p_status, status)
    WHERE id = p_id AND krt_id = p_krt_id
    RETURNING * INTO v_rec;
  END IF;
  RETURN to_jsonb(v_rec);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_delete_poll(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE v_uid uuid := auth.uid(); v_krt uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT krt_id INTO v_krt FROM rt.polls WHERE id = p_id;
  IF v_krt IS NULL THEN RAISE EXCEPTION 'Poll not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_krt) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.polls WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_vote_poll(p_poll_id uuid, p_option_index int)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_p rt.polls%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_p FROM rt.polls WHERE id = p_poll_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Poll not found'; END IF;
  IF NOT rt.is_approved_member(v_uid, v_p.krt_id) THEN RAISE EXCEPTION 'Membership not approved'; END IF;
  IF v_p.status <> 'open' OR now() < v_p.opens_at OR (v_p.closes_at IS NOT NULL AND now() > v_p.closes_at) THEN
    RAISE EXCEPTION 'Poll is closed';
  END IF;
  IF p_option_index < 0 OR p_option_index >= jsonb_array_length(v_p.options) THEN
    RAISE EXCEPTION 'Invalid option';
  END IF;
  INSERT INTO rt.poll_votes (krt_id, poll_id, user_id, option_index)
  VALUES (v_p.krt_id, p_poll_id, v_uid, p_option_index);
  RETURN jsonb_build_object('ok', true);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Anda sudah mengundi untuk undian ini.';
END;
$$;

-- ==================== 2. TEMPAHAN DEWAN / BALAI ====================
CREATE TABLE IF NOT EXISTS rt.facilities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text DEFAULT '',
  capacity int,
  location text DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_facilities_krt ON rt.facilities (krt_id);
ALTER TABLE rt.facilities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "fac_member_select" ON rt.facilities;
DROP POLICY IF EXISTS "fac_comm_all" ON rt.facilities;
CREATE POLICY "fac_member_select" ON rt.facilities FOR SELECT TO authenticated
  USING (rt.is_approved_member((SELECT auth.uid()), krt_id));
CREATE POLICY "fac_comm_all" ON rt.facilities FOR ALL TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (rt.is_committee((SELECT auth.uid()), krt_id));

CREATE TABLE IF NOT EXISTS rt.facility_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  facility_id uuid NOT NULL REFERENCES rt.facilities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  booking_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  purpose text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  admin_note text,
  reviewed_by uuid REFERENCES auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_time > start_time)
);
CREATE INDEX IF NOT EXISTS idx_rt_bookings_fac_date ON rt.facility_bookings (facility_id, booking_date, status);
CREATE INDEX IF NOT EXISTS idx_rt_bookings_krt ON rt.facility_bookings (krt_id, booking_date DESC);
ALTER TABLE rt.facility_bookings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "book_select" ON rt.facility_bookings;
DROP POLICY IF EXISTS "book_insert" ON rt.facility_bookings;
DROP POLICY IF EXISTS "book_comm_all" ON rt.facility_bookings;
CREATE POLICY "book_select" ON rt.facility_bookings FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) = user_id
    OR (status = 'approved' AND rt.is_approved_member((SELECT auth.uid()), krt_id))
    OR rt.is_committee((SELECT auth.uid()), krt_id)
  );
CREATE POLICY "book_insert" ON rt.facility_bookings FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id AND rt.is_approved_member((SELECT auth.uid()), krt_id));
CREATE POLICY "book_comm_all" ON rt.facility_bookings FOR ALL TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (rt.is_committee((SELECT auth.uid()), krt_id));

CREATE OR REPLACE FUNCTION public.rt_list_bookings(p_krt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_comm boolean;
  v_facs jsonb;
  v_books jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_approved_member(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Membership not approved'; END IF;
  v_comm := rt.is_committee(v_uid, p_krt_id);

  SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.name ASC), '[]'::jsonb)
  INTO v_facs
  FROM rt.facilities f
  WHERE f.krt_id = p_krt_id AND (v_comm OR f.active = true);

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.booking_date ASC, t.start_time ASC), '[]'::jsonb)
  INTO v_books
  FROM (
    SELECT
      b.id, b.krt_id, b.facility_id, f.name AS facility_name,
      b.booking_date, b.start_time, b.end_time, b.purpose, b.status, b.admin_note, b.created_at,
      (b.user_id = v_uid) AS is_mine,
      CASE WHEN v_comm OR b.user_id = v_uid THEN m.full_name ELSE NULL END AS requester_name,
      CASE WHEN v_comm OR b.user_id = v_uid THEN m.unit_address ELSE NULL END AS requester_unit,
      CASE WHEN v_comm OR b.user_id = v_uid THEN m.phone ELSE NULL END AS requester_phone
    FROM rt.facility_bookings b
    JOIN rt.facilities f ON f.id = b.facility_id
    LEFT JOIN rt.members m ON m.user_id = b.user_id AND m.krt_id = b.krt_id
    WHERE b.krt_id = p_krt_id
      AND (v_comm OR b.user_id = v_uid OR b.status = 'approved')
      AND b.booking_date >= (current_date - interval '30 days')
    LIMIT 200
  ) t;

  RETURN jsonb_build_object('facilities', v_facs, 'bookings', v_books, 'is_committee', v_comm);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_save_facility(
  p_krt_id uuid, p_id uuid, p_name text, p_description text DEFAULT '',
  p_capacity int DEFAULT NULL, p_location text DEFAULT '', p_active boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE v_uid uuid := auth.uid(); v_rec rt.facilities%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF length(trim(COALESCE(p_name,''))) < 2 THEN RAISE EXCEPTION 'Facility name required'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO rt.facilities (krt_id, name, description, capacity, location, active)
    VALUES (p_krt_id, trim(p_name), trim(COALESCE(p_description,'')), p_capacity, trim(COALESCE(p_location,'')), COALESCE(p_active, true))
    RETURNING * INTO v_rec;
  ELSE
    UPDATE rt.facilities
    SET name = trim(p_name), description = trim(COALESCE(p_description,'')),
        capacity = p_capacity, location = trim(COALESCE(p_location,'')), active = COALESCE(p_active, true)
    WHERE id = p_id AND krt_id = p_krt_id
    RETURNING * INTO v_rec;
  END IF;
  RETURN to_jsonb(v_rec);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_delete_facility(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE v_uid uuid := auth.uid(); v_krt uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT krt_id INTO v_krt FROM rt.facilities WHERE id = p_id;
  IF v_krt IS NULL THEN RAISE EXCEPTION 'Facility not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_krt) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.facilities WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_create_booking(
  p_facility_id uuid, p_booking_date date, p_start_time time, p_end_time time, p_purpose text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_f rt.facilities%ROWTYPE;
  v_rec rt.facility_bookings%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_f FROM rt.facilities WHERE id = p_facility_id AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'Facility not found or inactive'; END IF;
  IF NOT rt.is_approved_member(v_uid, v_f.krt_id) THEN RAISE EXCEPTION 'Membership not approved'; END IF;
  IF p_end_time <= p_start_time THEN RAISE EXCEPTION 'Masa tamat mesti selepas masa mula.'; END IF;
  IF length(trim(COALESCE(p_purpose,''))) < 3 THEN RAISE EXCEPTION 'Tujuan tempahan diperlukan.'; END IF;

  IF EXISTS (
    SELECT 1 FROM rt.facility_bookings
    WHERE facility_id = p_facility_id
      AND booking_date = p_booking_date
      AND status = 'approved'
      AND start_time < p_end_time
      AND end_time > p_start_time
  ) THEN
    RAISE EXCEPTION 'Slot masa ini sudah ditempah dan diluluskan.';
  END IF;

  INSERT INTO rt.facility_bookings (krt_id, facility_id, user_id, booking_date, start_time, end_time, purpose, status)
  VALUES (v_f.krt_id, p_facility_id, v_uid, p_booking_date, p_start_time, p_end_time, trim(p_purpose), 'pending')
  RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_review_booking(p_booking_id uuid, p_status text, p_admin_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_b rt.facility_bookings%ROWTYPE;
  v_rec rt.facility_bookings%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_b FROM rt.facility_bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found'; END IF;

  IF p_status = 'cancelled' AND v_b.user_id = v_uid AND v_b.status = 'pending' THEN
    UPDATE rt.facility_bookings SET status = 'cancelled' WHERE id = p_booking_id RETURNING * INTO v_rec;
    RETURN to_jsonb(v_rec);
  END IF;

  IF NOT rt.is_committee(v_uid, v_b.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF p_status NOT IN ('approved','rejected','cancelled') THEN RAISE EXCEPTION 'Invalid status'; END IF;

  IF p_status = 'approved' THEN
    -- Lock facility row to prevent concurrent double-booking approvals
    PERFORM 1 FROM rt.facilities WHERE id = v_b.facility_id FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM rt.facility_bookings
      WHERE facility_id = v_b.facility_id
        AND booking_date = v_b.booking_date
        AND status = 'approved'
        AND id <> v_b.id
        AND start_time < v_b.end_time
        AND end_time > v_b.start_time
    ) THEN
      RAISE EXCEPTION 'Slot bertindih dengan tempahan lain yang telah diluluskan.';
    END IF;
  END IF;

  UPDATE rt.facility_bookings
  SET status = p_status,
      admin_note = NULLIF(trim(COALESCE(p_admin_note,'')), ''),
      reviewed_by = v_uid,
      reviewed_at = now()
  WHERE id = p_booking_id
  RETURNING * INTO v_rec;
  RETURN to_jsonb(v_rec);
END;
$$;

-- ==================== 3. SENARAI KEBAJIKAN (COMMITTEE-ONLY) ====================
CREATE TABLE IF NOT EXISTS rt.welfare_households (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  household_name text NOT NULL,
  address text NOT NULL,
  phone text DEFAULT '',
  category text NOT NULL CHECK (category IN ('oku','warga_emas','ibu_tunggal','b40','lain-lain')),
  needs text DEFAULT '',
  notes text DEFAULT '',
  last_assistance_date date,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_welfare_krt ON rt.welfare_households (krt_id, category);
ALTER TABLE rt.welfare_households ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "welfare_comm_only" ON rt.welfare_households;
CREATE POLICY "welfare_comm_only" ON rt.welfare_households FOR ALL TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (rt.is_committee((SELECT auth.uid()), krt_id));

CREATE TABLE IF NOT EXISTS rt.welfare_assistance_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  household_id uuid NOT NULL REFERENCES rt.welfare_households(id) ON DELETE CASCADE,
  assistance_date date NOT NULL DEFAULT current_date,
  item_or_amount text NOT NULL,
  notes text DEFAULT '',
  recorded_by uuid REFERENCES auth.users(id),
  recorded_by_name text DEFAULT 'AJK',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_welfare_log_hh ON rt.welfare_assistance_log (household_id, assistance_date DESC);
ALTER TABLE rt.welfare_assistance_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "welfare_log_comm_only" ON rt.welfare_assistance_log;
CREATE POLICY "welfare_log_comm_only" ON rt.welfare_assistance_log FOR ALL TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (rt.is_committee((SELECT auth.uid()), krt_id));

CREATE OR REPLACE FUNCTION public.rt_list_welfare(p_krt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE v_uid uuid := auth.uid(); v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.updated_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      h.id, h.krt_id, h.household_name, h.address, h.phone, h.category, h.needs, h.notes,
      h.last_assistance_date, h.created_at, h.updated_at,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', l.id, 'assistance_date', l.assistance_date, 'item_or_amount', l.item_or_amount,
          'notes', l.notes, 'recorded_by_name', l.recorded_by_name, 'created_at', l.created_at
        ) ORDER BY l.assistance_date DESC, l.created_at DESC)
        FROM rt.welfare_assistance_log l WHERE l.household_id = h.id
      ), '[]'::jsonb) AS logs
    FROM rt.welfare_households h
    WHERE h.krt_id = p_krt_id
    LIMIT 300
  ) t;
  RETURN jsonb_build_object('households', v_rows);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_save_welfare_household(
  p_krt_id uuid, p_id uuid, p_household_name text, p_address text, p_phone text DEFAULT '',
  p_category text DEFAULT 'b40', p_needs text DEFAULT '', p_notes text DEFAULT '',
  p_last_assistance_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE v_uid uuid := auth.uid(); v_rec rt.welfare_households%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT rt.is_committee(v_uid, p_krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF length(trim(COALESCE(p_household_name,''))) < 2 THEN RAISE EXCEPTION 'Name required'; END IF;
  IF length(trim(COALESCE(p_address,''))) < 2 THEN RAISE EXCEPTION 'Address required'; END IF;

  IF p_id IS NULL THEN
    INSERT INTO rt.welfare_households (krt_id, household_name, address, phone, category, needs, notes, last_assistance_date, created_by)
    VALUES (p_krt_id, trim(p_household_name), trim(p_address), trim(COALESCE(p_phone,'')), p_category, trim(COALESCE(p_needs,'')), trim(COALESCE(p_notes,'')), p_last_assistance_date, v_uid)
    RETURNING * INTO v_rec;
  ELSE
    UPDATE rt.welfare_households
    SET household_name = trim(p_household_name), address = trim(p_address), phone = trim(COALESCE(p_phone,'')),
        category = p_category, needs = trim(COALESCE(p_needs,'')), notes = trim(COALESCE(p_notes,'')),
        last_assistance_date = p_last_assistance_date, updated_at = now()
    WHERE id = p_id AND krt_id = p_krt_id
    RETURNING * INTO v_rec;
  END IF;
  RETURN to_jsonb(v_rec);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_delete_welfare_household(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE v_uid uuid := auth.uid(); v_krt uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT krt_id INTO v_krt FROM rt.welfare_households WHERE id = p_id;
  IF v_krt IS NULL THEN RAISE EXCEPTION 'Record not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_krt) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  DELETE FROM rt.welfare_households WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rt_add_welfare_log(
  p_household_id uuid, p_assistance_date date, p_item_or_amount text, p_notes text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_h rt.welfare_households%ROWTYPE;
  v_actor text;
  v_rec rt.welfare_assistance_log%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO v_h FROM rt.welfare_households WHERE id = p_household_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Household not found'; END IF;
  IF NOT rt.is_committee(v_uid, v_h.krt_id) THEN RAISE EXCEPTION 'Committee role required'; END IF;
  IF length(trim(COALESCE(p_item_or_amount,''))) < 2 THEN RAISE EXCEPTION 'Assistance details required'; END IF;

  SELECT full_name INTO v_actor FROM rt.members WHERE user_id = v_uid AND (krt_id = v_h.krt_id OR role = 'platform_admin') LIMIT 1;

  INSERT INTO rt.welfare_assistance_log (krt_id, household_id, assistance_date, item_or_amount, notes, recorded_by, recorded_by_name)
  VALUES (v_h.krt_id, p_household_id, COALESCE(p_assistance_date, current_date), trim(p_item_or_amount), trim(COALESCE(p_notes,'')), v_uid, COALESCE(v_actor, 'AJK'))
  RETURNING * INTO v_rec;

  UPDATE rt.welfare_households
  SET last_assistance_date = GREATEST(COALESCE(last_assistance_date, DATE '1900-01-01'), v_rec.assistance_date),
      updated_at = now()
  WHERE id = p_household_id;

  RETURN to_jsonb(v_rec);
END;
$$;
