
CREATE SCHEMA IF NOT EXISTS rt;

-- 1. KRTs (Multi-tenant)
CREATE TABLE IF NOT EXISTS rt.krts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  area text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT '',
  emergency_police_name text NOT NULL DEFAULT 'Balai Polis Tempatan',
  emergency_police_phone text NOT NULL DEFAULT '03-21159999',
  mcore_tenant_id uuid,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Members (Residents & Committee)
CREATE TABLE IF NOT EXISTS rt.members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  unit_address text NOT NULL,
  phone text NOT NULL,
  role text NOT NULL DEFAULT 'resident'
    CHECK (role IN ('resident','ajk','bendahari','setiausaha','pengerusi','platform_admin')),
  biro text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','suspended')),
  pdpa_consent boolean NOT NULL DEFAULT false,
  pdpa_consented_at timestamptz,
  approved_by uuid REFERENCES auth.users(id),
  approved_at timestamptz,
  show_in_sos boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (krt_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_rt_members_user ON rt.members(user_id);
CREATE INDEX IF NOT EXISTS idx_rt_members_krt_status ON rt.members(krt_id, status);

-- 3. Complaints
CREATE TABLE IF NOT EXISTS rt.complaints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ref_no text NOT NULL,
  category text NOT NULL
    CHECK (category IN ('keselamatan','kebersihan','infrastruktur','bising','pertikaian','lain-lain')),
  title text NOT NULL,
  description text NOT NULL,
  photo_path text,
  lat double precision,
  lng double precision,
  status text NOT NULL DEFAULT 'diterima'
    CHECK (status IN ('diterima','dalam_semakan','ditugaskan','dalam_tindakan','selesai')),
  assigned_to_name text,
  resolution_note text,
  resident_confirmed boolean NOT NULL DEFAULT false,
  resident_rating smallint CHECK (resident_rating BETWEEN 1 AND 5),
  resident_feedback text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rt_complaints_krt_created ON rt.complaints(krt_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rt_complaints_krt_status ON rt.complaints(krt_id, status);
CREATE INDEX IF NOT EXISTS idx_rt_complaints_reporter ON rt.complaints(reporter_id, created_at DESC);

-- 4. Complaint History
CREATE TABLE IF NOT EXISTS rt.complaint_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  complaint_id uuid NOT NULL REFERENCES rt.complaints(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  note text,
  changed_by uuid REFERENCES auth.users(id),
  changed_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rt_history_complaint ON rt.complaint_history(complaint_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_rt_history_krt ON rt.complaint_history(krt_id);

-- 5. Notices & Events
CREATE TABLE IF NOT EXISTS rt.notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('pengumuman','amaran','aktiviti')),
  title text NOT NULL,
  body text NOT NULL,
  event_date timestamptz,
  event_location text,
  pinned boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id),
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rt_notices_krt_created ON rt.notices(krt_id, pinned DESC, created_at DESC);

-- 6. Event RSVPs
CREATE TABLE IF NOT EXISTS rt.event_rsvps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  notice_id uuid NOT NULL REFERENCES rt.notices(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'hadir' CHECK (status IN ('hadir','tidak_hadir')),
  pax smallint NOT NULL DEFAULT 1 CHECK (pax BETWEEN 1 AND 20),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notice_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_rt_rsvps_notice ON rt.event_rsvps(notice_id);
CREATE INDEX IF NOT EXISTS idx_rt_rsvps_user ON rt.event_rsvps(user_id);

-- 7. Business Directory
CREATE TABLE IF NOT EXISTS rt.businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  category text NOT NULL
    CHECK (category IN ('makanan','servis','bengkel','kesihatan','pendidikan','runcit','lain-lain')),
  description text NOT NULL,
  phone text NOT NULL,
  whatsapp text,
  promo text,
  unit_location text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  approved_by uuid REFERENCES auth.users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rt_businesses_krt_status ON rt.businesses(krt_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rt_businesses_owner ON rt.businesses(owner_id);

-- Helper functions inside rt schema
CREATE OR REPLACE FUNCTION rt.is_platform_admin(p_uid uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = rt, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM rt.members
    WHERE user_id = p_uid AND role = 'platform_admin' AND status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION rt.is_committee(p_uid uuid, p_krt_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = rt, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM rt.members
    WHERE user_id = p_uid
      AND status = 'approved'
      AND (
        role = 'platform_admin'
        OR (krt_id = p_krt_id AND role IN ('ajk','bendahari','setiausaha','pengerusi'))
      )
  );
$$;

CREATE OR REPLACE FUNCTION rt.is_approved_member(p_uid uuid, p_krt_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = rt, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM rt.members
    WHERE user_id = p_uid
      AND status = 'approved'
      AND (krt_id = p_krt_id OR role = 'platform_admin')
  );
$$;

-- Enable RLS on every table in rt
ALTER TABLE rt.krts ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.members ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.complaints ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.complaint_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.event_rsvps ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.businesses ENABLE ROW LEVEL SECURITY;

-- RLS policies (defense in depth)
DROP POLICY IF EXISTS rt_krts_select ON rt.krts;
CREATE POLICY rt_krts_select ON rt.krts FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS rt_members_select ON rt.members;
CREATE POLICY rt_members_select ON rt.members FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR rt.is_committee((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_members_insert ON rt.members;
CREATE POLICY rt_members_insert ON rt.members FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) AND role = 'resident' AND status = 'pending' AND pdpa_consent = true);

DROP POLICY IF EXISTS rt_members_update ON rt.members;
CREATE POLICY rt_members_update ON rt.members FOR UPDATE TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (rt.is_committee((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_complaints_select ON rt.complaints;
CREATE POLICY rt_complaints_select ON rt.complaints FOR SELECT TO authenticated
  USING (reporter_id = (SELECT auth.uid()) OR rt.is_committee((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_complaints_insert ON rt.complaints;
CREATE POLICY rt_complaints_insert ON rt.complaints FOR INSERT TO authenticated
  WITH CHECK (reporter_id = (SELECT auth.uid()) AND rt.is_approved_member((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_complaints_update ON rt.complaints;
CREATE POLICY rt_complaints_update ON rt.complaints FOR UPDATE TO authenticated
  USING (reporter_id = (SELECT auth.uid()) OR rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (reporter_id = (SELECT auth.uid()) OR rt.is_committee((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_history_select ON rt.complaint_history;
CREATE POLICY rt_history_select ON rt.complaint_history FOR SELECT TO authenticated
  USING (
    rt.is_committee((SELECT auth.uid()), krt_id)
    OR EXISTS (SELECT 1 FROM rt.complaints c WHERE c.id = complaint_id AND c.reporter_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS rt_notices_select ON rt.notices;
CREATE POLICY rt_notices_select ON rt.notices FOR SELECT TO authenticated
  USING (rt.is_approved_member((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_notices_write ON rt.notices;
CREATE POLICY rt_notices_write ON rt.notices FOR ALL TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (rt.is_committee((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_rsvps_select ON rt.event_rsvps;
CREATE POLICY rt_rsvps_select ON rt.event_rsvps FOR SELECT TO authenticated
  USING (rt.is_approved_member((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_rsvps_write ON rt.event_rsvps;
CREATE POLICY rt_rsvps_write ON rt.event_rsvps FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()) AND rt.is_approved_member((SELECT auth.uid()), krt_id))
  WITH CHECK (user_id = (SELECT auth.uid()) AND rt.is_approved_member((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_businesses_select ON rt.businesses;
CREATE POLICY rt_businesses_select ON rt.businesses FOR SELECT TO authenticated
  USING (
    (status = 'approved' AND rt.is_approved_member((SELECT auth.uid()), krt_id))
    OR owner_id = (SELECT auth.uid())
    OR rt.is_committee((SELECT auth.uid()), krt_id)
  );

DROP POLICY IF EXISTS rt_businesses_insert ON rt.businesses;
CREATE POLICY rt_businesses_insert ON rt.businesses FOR INSERT TO authenticated
  WITH CHECK (owner_id = (SELECT auth.uid()) AND rt.is_approved_member((SELECT auth.uid()), krt_id));

DROP POLICY IF EXISTS rt_businesses_update ON rt.businesses;
CREATE POLICY rt_businesses_update ON rt.businesses FOR UPDATE TO authenticated
  USING (rt.is_committee((SELECT auth.uid()), krt_id))
  WITH CHECK (rt.is_committee((SELECT auth.uid()), krt_id));

-- Private Storage Bucket: rt-complaints
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('rt-complaints', 'rt-complaints', false, 5242880, ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO NOTHING;

-- Storage RLS policies strictly scoped to rt-complaints
DROP POLICY IF EXISTS rt_complaints_storage_insert ON storage.objects;
CREATE POLICY rt_complaints_storage_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'rt-complaints'
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
    AND rt.is_approved_member((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid)
  );

DROP POLICY IF EXISTS rt_complaints_storage_select ON storage.objects;
CREATE POLICY rt_complaints_storage_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'rt-complaints'
    AND (
      (storage.foldername(name))[2] = (SELECT auth.uid())::text
      OR rt.is_committee((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid)
    )
  );

DROP POLICY IF EXISTS rt_complaints_storage_update ON storage.objects;
CREATE POLICY rt_complaints_storage_update ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'rt-complaints'
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
  )
  WITH CHECK (
    bucket_id = 'rt-complaints'
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
  );

DROP POLICY IF EXISTS rt_complaints_storage_delete ON storage.objects;
CREATE POLICY rt_complaints_storage_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'rt-complaints'
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
  );

-- Seed KRT Demo
INSERT INTO rt.krts (slug, name, area, state, emergency_police_name, emergency_police_phone, is_demo)
VALUES (
  'krt-demo',
  'KRT Demo',
  'Taman Harmoni (Demo), Kampung Sungai Penchala',
  'WP Kuala Lumpur',
  'Balai Polis TTDI (Demo)',
  '03-77286222',
  true
)
ON CONFLICT (slug) DO NOTHING;

SELECT id, slug, name FROM rt.krts WHERE slug = 'krt-demo';
