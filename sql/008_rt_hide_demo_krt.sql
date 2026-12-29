-- Part D: Hide is_demo KRTs from public sign-up list unless platform_admin
CREATE OR REPLACE FUNCTION public.rt_list_krts()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'rt', 'public', 'pg_temp'
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', k.id, 'slug', k.slug, 'name', k.name, 'short_name', k.short_name,
    'area', k.area, 'state', k.state, 'is_demo', k.is_demo
  ) ORDER BY k.sort_order ASC, k.name ASC), '[]'::jsonb)
  FROM rt.krts k
  WHERE NOT k.is_demo
     OR EXISTS (
       SELECT 1 FROM rt.members m
       WHERE m.user_id = auth.uid()
         AND m.role = 'platform_admin'
         AND m.status = 'approved'
     );
$$;
