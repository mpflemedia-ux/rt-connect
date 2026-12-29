
-- ===== RT Connect round 3: Penchala branding, SRS, Tentang, D'Kebun, Info Undang-undang =====
-- Additive only, schema rt + public.rt_* + storage buckets rt-*

ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS short_name text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS recognition text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS chairman_name text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS contact_phone text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS complaint_contacts jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS email text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS facebook_url text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS tiktok_url text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS about_text text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS garden_about text NOT NULL DEFAULT '';
ALTER TABLE rt.krts ADD COLUMN IF NOT EXISTS sort_order int NOT NULL DEFAULT 100;

ALTER TABLE rt.members ADD COLUMN IF NOT EXISTS is_srs boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS rt.srs_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  shift_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  location text NOT NULL,
  shift_type text NOT NULL DEFAULT 'Rondaan',
  slots_needed int NOT NULL DEFAULT 4 CHECK (slots_needed BETWEEN 1 AND 50),
  notes text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_srs_shifts_krt_date ON rt.srs_shifts(krt_id, shift_date, start_time);

CREATE TABLE IF NOT EXISTS rt.srs_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  shift_id uuid NOT NULL REFERENCES rt.srs_shifts(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES rt.members(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  assigned_by_committee boolean NOT NULL DEFAULT false,
  check_in_at timestamptz,
  check_in_lat double precision,
  check_in_lng double precision,
  check_out_at timestamptz,
  check_out_lat double precision,
  check_out_lng double precision,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shift_id, member_id)
);
CREATE INDEX IF NOT EXISTS idx_rt_srs_signups_shift ON rt.srs_signups(shift_id);
CREATE INDEX IF NOT EXISTS idx_rt_srs_signups_user ON rt.srs_signups(user_id);
CREATE INDEX IF NOT EXISTS idx_rt_srs_signups_member ON rt.srs_signups(member_id);

CREATE TABLE IF NOT EXISTS rt.ajk_directory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  jawatan text NOT NULL DEFAULT '',
  photo_path text,
  sort_order int NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_ajk_dir_krt ON rt.ajk_directory(krt_id, sort_order);

CREATE TABLE IF NOT EXISTS rt.gallery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  photo_path text NOT NULL,
  caption text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_gallery_krt ON rt.gallery(krt_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rt.garden_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  crop text NOT NULL,
  quantity text NOT NULL DEFAULT '',
  pickup_at timestamptz,
  location text NOT NULL DEFAULT 'D''Kebun Komuniti, berdekatan Masjid Al-Hidayah, Jalan Penchala Indah',
  notes text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_garden_posts_krt ON rt.garden_posts(krt_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rt.garden_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES rt.garden_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','given','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_rt_garden_req_post ON rt.garden_requests(post_id);
CREATE INDEX IF NOT EXISTS idx_rt_garden_req_user ON rt.garden_requests(user_id);

CREATE TABLE IF NOT EXISTS rt.legal_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  krt_id uuid NOT NULL REFERENCES rt.krts(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  source_label text NOT NULL DEFAULT '',
  source_url text NOT NULL DEFAULT '',
  sort_order int NOT NULL DEFAULT 100,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rt_legal_krt ON rt.legal_cards(krt_id, sort_order);

ALTER TABLE rt.srs_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.srs_signups ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.ajk_directory ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.gallery ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.garden_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.garden_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE rt.legal_cards ENABLE ROW LEVEL SECURITY;

-- Defense-in-depth policies (app access is via public.rt_* SECURITY DEFINER RPCs)
DROP POLICY IF EXISTS rt_srs_shifts_select ON rt.srs_shifts;
CREATE POLICY rt_srs_shifts_select ON rt.srs_shifts FOR SELECT TO authenticated USING (rt.is_approved_member((SELECT auth.uid()), krt_id));
DROP POLICY IF EXISTS rt_srs_signups_select ON rt.srs_signups;
CREATE POLICY rt_srs_signups_select ON rt.srs_signups FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()) OR rt.is_committee((SELECT auth.uid()), krt_id));
DROP POLICY IF EXISTS rt_ajk_dir_select ON rt.ajk_directory;
CREATE POLICY rt_ajk_dir_select ON rt.ajk_directory FOR SELECT TO authenticated USING (rt.is_approved_member((SELECT auth.uid()), krt_id));
DROP POLICY IF EXISTS rt_gallery_select ON rt.gallery;
CREATE POLICY rt_gallery_select ON rt.gallery FOR SELECT TO authenticated USING (rt.is_approved_member((SELECT auth.uid()), krt_id));
DROP POLICY IF EXISTS rt_garden_posts_select ON rt.garden_posts;
CREATE POLICY rt_garden_posts_select ON rt.garden_posts FOR SELECT TO authenticated USING (rt.is_approved_member((SELECT auth.uid()), krt_id));
DROP POLICY IF EXISTS rt_garden_req_select ON rt.garden_requests;
CREATE POLICY rt_garden_req_select ON rt.garden_requests FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()) OR rt.is_committee((SELECT auth.uid()), krt_id));
DROP POLICY IF EXISTS rt_legal_select ON rt.legal_cards;
CREATE POLICY rt_legal_select ON rt.legal_cards FOR SELECT TO authenticated USING (rt.is_approved_member((SELECT auth.uid()), krt_id));

-- Public-read gallery bucket; writes only by committee of that KRT (folder = krt_id)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('rt-gallery', 'rt-gallery', true, 5242880, ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS rt_gallery_storage_insert ON storage.objects;
CREATE POLICY rt_gallery_storage_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'rt-gallery'
    AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    AND rt.is_committee((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid)
  );
DROP POLICY IF EXISTS rt_gallery_storage_update ON storage.objects;
CREATE POLICY rt_gallery_storage_update ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'rt-gallery' AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$' AND rt.is_committee((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid))
  WITH CHECK (bucket_id = 'rt-gallery' AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$' AND rt.is_committee((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid));
DROP POLICY IF EXISTS rt_gallery_storage_delete ON storage.objects;
CREATE POLICY rt_gallery_storage_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'rt-gallery' AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$' AND rt.is_committee((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid));
DROP POLICY IF EXISTS rt_gallery_storage_select ON storage.objects;
CREATE POLICY rt_gallery_storage_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'rt-gallery' AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$' AND rt.is_committee((SELECT auth.uid()), ((storage.foldername(name))[1])::uuid));

-- Seed Penchala KRT
INSERT INTO rt.krts (slug, name, short_name, area, state, address, recognition, chairman_name, contact_phone, complaint_contacts, email, facebook_url, tiktok_url, about_text, garden_about, sort_order, is_demo, emergency_police_name, emergency_police_phone)
VALUES (
  'krt-kg-sg-penchala',
  'KRT Kampung Sungai Penchala',
  'KRT Kg Sg Penchala',
  'Jalan Sungai Penchala, Kampung Sungai Penchala',
  'WP Kuala Lumpur',
  'Jalan Sungai Penchala, Kampung Sungai Penchala, 60000 Kuala Lumpur (Damansara/Segambut)',
  'Diiktiraf sebagai "RT Progresif" di bawah Jabatan Perpaduan Negara dan Integrasi Nasional (JPNIN)',
  'Mohd Jeffry Fauzi',
  '+60 12-379 2774',
  '[{"name":"Mat","phone":"+60 19-604 1323","label":"Talian Aduan"},{"name":"Rafiq","phone":"+60 11-7073 3952","label":"Talian Aduan"}]'::jsonb,
  'krt.sungaipenchala@gmail.com',
  'https://www.facebook.com/people/Kawasan-Rukun-Tetangga-Kg-Sg-Penchala/61556992765439/',
  'https://www.tiktok.com/@krt.kgsp',
  'Kawasan Rukun Tetangga (KRT) Kampung Sungai Penchala ialah komuniti kejiranan yang aktif di Kuala Lumpur (kawasan Damansara/Segambut). Inisiatif utama termasuk Skim Rondaan Sukarela (SRS) yang diterajui belia — rondaan malam, rondaan motosikal elektrik, pemantauan anti-pembuangan sampah haram, penyelarasan tindak balas kebakaran, dan unit tangkap ular bersama PDRM/Bomba apabila perlu; D''Kebun Komuniti berhampiran Masjid Al-Hidayah; perusahaan komuniti seperti bawang goreng dan peria goreng; gotong-royong; serta program MADANI.',
  'D''Kebun Komuniti KRT Kg Sg Penchala ialah kebun komuniti berhampiran Masjid Al-Hidayah, Jalan Penchala Indah. Antara tanaman: timun Jepun, terung, serai, tebu hitam dan kangkung. Hasilnya dikongsi bersama penduduk, khususnya isi rumah berpendapatan rendah.',
  1, false, 'Balai Polis Tempatan', '999'
)
ON CONFLICT (slug) DO NOTHING;

UPDATE rt.krts SET sort_order = 50 WHERE slug = 'krt-demo' AND sort_order = 100;

-- Seed AJK directory (Pengerusi) and legal cards for Penchala
INSERT INTO rt.ajk_directory (krt_id, full_name, jawatan, sort_order)
SELECT k.id, 'Mohd Jeffry Fauzi', 'Pengerusi', 1 FROM rt.krts k
WHERE k.slug = 'krt-kg-sg-penchala'
  AND NOT EXISTS (SELECT 1 FROM rt.ajk_directory a WHERE a.krt_id = k.id AND a.full_name = 'Mohd Jeffry Fauzi');

INSERT INTO rt.legal_cards (krt_id, title, body, source_label, source_url, sort_order)
SELECT k.id,
  'Pembakaran Terbuka',
  'Pembakaran terbuka dilarang di bawah Seksyen 29A, Akta Kualiti Alam Sekeliling 1974. Mengikut pindaan 2024 (Akta A1712), pesalah boleh didenda tidak kurang RM25,000 dan tidak lebih RM1,000,000, atau dipenjara sehingga 5 tahun, atau kedua-duanya. Jika ternampak pembakaran terbuka, hubungi Bomba 999 atau talian aduan JAS 1-800-88-2727.',
  'Jabatan Alam Sekitar — Pembakaran Terbuka',
  'https://www.doe.gov.my/pengurusan-udara/pemantauan-pembakaran-terbuka/',
  1
FROM rt.krts k WHERE k.slug = 'krt-kg-sg-penchala'
  AND NOT EXISTS (SELECT 1 FROM rt.legal_cards l WHERE l.krt_id = k.id AND l.title = 'Pembakaran Terbuka');

INSERT INTO rt.legal_cards (krt_id, title, body, source_label, source_url, sort_order)
SELECT k.id,
  'Pembuangan Sampah Haram / Merata',
  'Membuang sampah di tempat awam atau tempat tidak dibenarkan ialah kesalahan di bawah Akta Pengurusan Sisa Pepejal dan Pembersihan Awam 2007 (Akta 672). Mulai 1 Januari 2026, pesalah boleh dikenakan denda sehingga RM2,000 serta Perintah Khidmat Masyarakat sehingga 12 jam. Laporkan pembuangan sampah haram kepada pihak berkuasa atau AJK KRT.',
  'SWCorp / laporan akhbar mengenai Akta 672 (Pindaan) 2025',
  'https://www.remaja.my/akta-pengurusan-sisa-pepejal-pindaan-2025/',
  2
FROM rt.krts k WHERE k.slug = 'krt-kg-sg-penchala'
  AND NOT EXISTS (SELECT 1 FROM rt.legal_cards l WHERE l.krt_id = k.id AND l.title LIKE 'Pembuangan Sampah%');

-- Also seed legal cards for demo KRT so demo can show the page
INSERT INTO rt.legal_cards (krt_id, title, body, source_label, source_url, sort_order)
SELECT d.id, l.title, l.body, l.source_label, l.source_url, l.sort_order
FROM rt.krts d JOIN rt.krts p ON p.slug = 'krt-kg-sg-penchala'
JOIN rt.legal_cards l ON l.krt_id = p.id
WHERE d.slug = 'krt-demo'
  AND NOT EXISTS (SELECT 1 FROM rt.legal_cards x WHERE x.krt_id = d.id AND x.title = l.title);

SELECT id, slug, name, sort_order FROM rt.krts ORDER BY sort_order;
