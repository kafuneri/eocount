DROP FUNCTION IF EXISTS public.eocount_ping();

CREATE TABLE IF NOT EXISTS public.eocount_sites (
  host text PRIMARY KEY, site_pv bigint NOT NULL DEFAULT 0, site_uv bigint NOT NULL DEFAULT 0,
  daily jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.eocount_pages (
  host text NOT NULL, path_hash text NOT NULL, path text NOT NULL,
  page_pv bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (host, path_hash)
);
CREATE INDEX IF NOT EXISTS idx_eocount_pages_host_pv ON public.eocount_pages (host, page_pv DESC);
CREATE TABLE IF NOT EXISTS public.eocount_visitors (
  host text NOT NULL, visitor_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (host, visitor_hash)
);
ALTER TABLE public.eocount_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eocount_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eocount_visitors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.eocount_sites, public.eocount_pages, public.eocount_visitors FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.eocount_merge_daily(p_existing jsonb, p_today text, p_delta bigint DEFAULT 1)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  WITH m AS (
    SELECT k, SUM(val)::bigint AS val FROM (
      SELECT k, (v::text)::bigint AS val FROM jsonb_each(CASE WHEN jsonb_typeof(p_existing) = 'object' THEN p_existing ELSE '{}' END) AS e(k, v)
      WHERE k ~ '^\d{4}-\d{2}-\d{2}$' AND jsonb_typeof(v) = 'number'
      UNION ALL
      SELECT p_today, COALESCE(p_delta, 1) WHERE p_today ~ '^\d{4}-\d{2}-\d{2}$'
    ) u GROUP BY k ORDER BY k DESC LIMIT 30
  ) SELECT COALESCE(jsonb_object_agg(k, val), '{}'::jsonb) FROM m;
$$;

CREATE OR REPLACE FUNCTION public.eocount_max_daily(p_a jsonb, p_b jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  WITH m AS (
    SELECT k, GREATEST(0, MAX(val))::bigint AS val FROM (
      SELECT k, (v::text)::bigint AS val FROM jsonb_each(CASE WHEN jsonb_typeof(p_a) = 'object' THEN p_a ELSE '{}' END) AS a(k, v)
      WHERE k ~ '^\d{4}-\d{2}-\d{2}$' AND jsonb_typeof(v) = 'number'
      UNION ALL
      SELECT k, (v::text)::bigint AS val FROM jsonb_each(CASE WHEN jsonb_typeof(p_b) = 'object' THEN p_b ELSE '{}' END) AS b(k, v)
      WHERE k ~ '^\d{4}-\d{2}-\d{2}$' AND jsonb_typeof(v) = 'number'
    ) u GROUP BY k ORDER BY k DESC LIMIT 30
  ) SELECT COALESCE(jsonb_object_agg(k, val), '{}'::jsonb) FROM m;
$$;

CREATE OR REPLACE FUNCTION public.eocount_record_visit(
  p_host text, p_path_hash text, p_path text, p_visitor_hash text, p_today text,
  p_bsz_site_pv bigint DEFAULT 0, p_bsz_site_uv bigint DEFAULT 0, p_bsz_page_pv bigint DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_ins int := 0; v_uv bigint := 0; v_spv bigint; v_suv bigint; v_ppv bigint;
BEGIN
  INSERT INTO eocount_visitors(host, visitor_hash) VALUES(p_host, p_visitor_hash) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_ins = ROW_COUNT;
  v_uv := CASE WHEN v_ins > 0 THEN 1 ELSE 0 END;

  INSERT INTO eocount_sites(host, site_pv, site_uv, daily, updated_at)
  VALUES(p_host, GREATEST(0, COALESCE(p_bsz_site_pv, 0)) + 1, GREATEST(0, COALESCE(p_bsz_site_uv, 0)) + v_uv, eocount_merge_daily('{}', p_today, 1), now())
  ON CONFLICT (host) DO UPDATE SET
    site_pv = eocount_sites.site_pv + 1,
    site_uv = eocount_sites.site_uv + v_uv,
    daily = eocount_merge_daily(eocount_sites.daily, p_today, 1),
    updated_at = now()
  RETURNING site_pv, site_uv INTO v_spv, v_suv;

  INSERT INTO eocount_pages(host, path_hash, path, page_pv, updated_at)
  VALUES(p_host, p_path_hash, p_path, GREATEST(0, COALESCE(p_bsz_page_pv, 0)) + 1, now())
  ON CONFLICT (host, path_hash) DO UPDATE SET path = EXCLUDED.path, page_pv = eocount_pages.page_pv + 1, updated_at = now()
  RETURNING page_pv INTO v_ppv;

  RETURN jsonb_build_object('site_uv', v_suv, 'site_pv', v_spv, 'page_pv', v_ppv);
END;
$$;

CREATE OR REPLACE FUNCTION public.eocount_get_counts(p_host text, p_path_hash text)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'site_uv', COALESCE((SELECT site_uv FROM eocount_sites WHERE host = p_host), 0),
    'site_pv', COALESCE((SELECT site_pv FROM eocount_sites WHERE host = p_host), 0),
    'page_pv', COALESCE((SELECT page_pv FROM eocount_pages WHERE host = p_host AND path_hash = p_path_hash), 0),
    'site_exists', EXISTS(SELECT 1 FROM eocount_sites WHERE host = p_host),
    'page_exists', EXISTS(SELECT 1 FROM eocount_pages WHERE host = p_host AND path_hash = p_path_hash)
  );
$$;

CREATE OR REPLACE FUNCTION public.eocount_admin_status()
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'totalSites', (SELECT COUNT(*)::bigint FROM eocount_sites),
    'totalSitePv', COALESCE((SELECT SUM(site_pv)::bigint FROM eocount_sites), 0),
    'totalSiteUv', COALESCE((SELECT SUM(site_uv)::bigint FROM eocount_sites), 0),
    'totalPages', (SELECT COUNT(*)::bigint FROM eocount_pages),
    'totalVisitors', (SELECT COUNT(*)::bigint FROM eocount_visitors),
    'pagesByHost', COALESCE((SELECT jsonb_object_agg(replace(host, ':', '_'), cnt) FROM (SELECT host, COUNT(*)::bigint AS cnt FROM eocount_pages GROUP BY host) t), '{}'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION public.eocount_delete_domain(p_host text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_p bigint := 0; v_v bigint := 0; v_s bigint := 0;
BEGIN
  DELETE FROM eocount_pages WHERE host = p_host; GET DIAGNOSTICS v_p = ROW_COUNT;
  DELETE FROM eocount_visitors WHERE host = p_host; GET DIAGNOSTICS v_v = ROW_COUNT;
  DELETE FROM eocount_sites WHERE host = p_host; GET DIAGNOSTICS v_s = ROW_COUNT;
  RETURN jsonb_build_object('deleted', v_s + v_p, 'deletedSites', v_s, 'deletedPages', v_p, 'deletedVisitors', v_v, 'remaining', 0);
END;
$$;

CREATE OR REPLACE FUNCTION public.eocount_import_batch(
  p_mode text DEFAULT 'max', p_sites jsonb DEFAULT '[]',
  p_pages jsonb DEFAULT '[]', p_visitors jsonb DEFAULT '[]'
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_imp bigint := 0; v_skp bigint := 0; v_rc bigint := 0; v_tot bigint := 0;
BEGIN
  WITH src AS (
    SELECT DISTINCT ON (host) host, GREATEST(0, COALESCE(site_pv, 0)) pv, GREATEST(0, COALESCE(site_uv, 0)) uv, eocount_max_daily('{}', daily) daily
    FROM jsonb_to_recordset(COALESCE(p_sites, '[]')) AS s(host text, site_pv bigint, site_uv bigint, daily jsonb)
    WHERE NULLIF(host, '') IS NOT NULL
  ), ins AS (
    INSERT INTO eocount_sites(host, site_pv, site_uv, daily, updated_at) SELECT host, pv, uv, daily, now() FROM src
    ON CONFLICT (host) DO UPDATE SET
      site_pv = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.site_pv ELSE GREATEST(eocount_sites.site_pv, EXCLUDED.site_pv) END,
      site_uv = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.site_uv ELSE GREATEST(eocount_sites.site_uv, EXCLUDED.site_uv) END,
      daily = CASE WHEN p_mode = 'overwrite' THEN CASE WHEN EXCLUDED.daily = '{}' THEN eocount_sites.daily ELSE EXCLUDED.daily END ELSE eocount_max_daily(eocount_sites.daily, EXCLUDED.daily) END,
      updated_at = now()
    WHERE p_mode = 'overwrite' OR EXCLUDED.site_pv > eocount_sites.site_pv OR EXCLUDED.site_uv > eocount_sites.site_uv OR eocount_max_daily(eocount_sites.daily, EXCLUDED.daily) IS DISTINCT FROM eocount_sites.daily
    RETURNING 1
  ) SELECT (SELECT COUNT(*) FROM src), (SELECT COUNT(*) FROM ins) INTO v_tot, v_rc;
  v_imp := v_imp + v_rc; v_skp := v_skp + GREATEST(0, v_tot - v_rc);

  WITH src AS (
    SELECT DISTINCT ON (host, path_hash) host, path_hash, path, GREATEST(0, COALESCE(page_pv, 0)) pv
    FROM jsonb_to_recordset(COALESCE(p_pages, '[]')) AS p(host text, path_hash text, path text, page_pv bigint)
    WHERE NULLIF(host, '') IS NOT NULL AND NULLIF(path_hash, '') IS NOT NULL AND path IS NOT NULL
  ), ins AS (
    INSERT INTO eocount_pages(host, path_hash, path, page_pv, updated_at) SELECT host, path_hash, path, pv, now() FROM src
    ON CONFLICT (host, path_hash) DO UPDATE SET
      path = EXCLUDED.path, page_pv = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.page_pv ELSE GREATEST(eocount_pages.page_pv, EXCLUDED.page_pv) END, updated_at = now()
    WHERE p_mode = 'overwrite' OR EXCLUDED.page_pv > eocount_pages.page_pv
    RETURNING 1
  ) SELECT (SELECT COUNT(*) FROM src), (SELECT COUNT(*) FROM ins) INTO v_tot, v_rc;
  v_imp := v_imp + v_rc; v_skp := v_skp + GREATEST(0, v_tot - v_rc);

  WITH src AS (
    SELECT DISTINCT host, visitor_hash FROM jsonb_to_recordset(COALESCE(p_visitors, '[]')) AS v(host text, visitor_hash text)
    WHERE NULLIF(host, '') IS NOT NULL AND NULLIF(visitor_hash, '') IS NOT NULL
  ), ins AS (
    INSERT INTO eocount_visitors(host, visitor_hash) SELECT host, visitor_hash FROM src ON CONFLICT DO NOTHING RETURNING 1
  ) SELECT (SELECT COUNT(*) FROM src), (SELECT COUNT(*) FROM ins) INTO v_tot, v_rc;
  RETURN jsonb_build_object('imported', v_imp + v_rc, 'skipped', v_skp + GREATEST(0, v_tot - v_rc));
END;
$$;

REVOKE ALL ON FUNCTION public.eocount_merge_daily(jsonb,text,bigint), public.eocount_max_daily(jsonb,jsonb), public.eocount_record_visit(text,text,text,text,text,bigint,bigint,bigint), public.eocount_get_counts(text,text), public.eocount_admin_status(), public.eocount_delete_domain(text), public.eocount_import_batch(text,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eocount_merge_daily(jsonb,text,bigint), public.eocount_max_daily(jsonb,jsonb), public.eocount_record_visit(text,text,text,text,text,bigint,bigint,bigint), public.eocount_get_counts(text,text), public.eocount_admin_status(), public.eocount_delete_domain(text), public.eocount_import_batch(text,jsonb,jsonb,jsonb) TO service_role;
