-- Eocount PostgreSQL Native Schema (Part 2/2: Admin Overview, Paginated Search & Bulk Import RPCs)
CREATE OR REPLACE FUNCTION public.eocount_admin_overview(
  p_today date, p_days int DEFAULT 30, p_top_limit int DEFAULT 5
) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH pc AS (SELECT host, COUNT(*)::bigint cnt FROM eocount_pages GROUP BY host),
  tc AS (SELECT host, pv, uv FROM eocount_daily WHERE stat_date = p_today),
  sr AS (SELECT s.host, s.site_pv, s.site_uv, s.is_pinned, s.is_hidden, s.updated_at, COALESCE(pc.cnt, 0) page_count, COALESCE(tc.pv, 0) today_pv, COALESCE(tc.uv, 0) today_uv FROM eocount_sites s LEFT JOIN pc ON pc.host = s.host LEFT JOIN tc ON tc.host = s.host ORDER BY s.is_pinned DESC, s.site_pv DESC, s.host ASC),
  dr AS (SELECT d.stat_date::text date, SUM(d.pv)::bigint pv, SUM(d.uv)::bigint uv FROM eocount_daily d JOIN eocount_sites s ON s.host = d.host AND NOT s.is_hidden WHERE d.stat_date >= p_today - GREATEST(1, p_days - 1) GROUP BY d.stat_date ORDER BY d.stat_date ASC),
  tr AS (SELECT p.host, p.path_hash, p.path, p.page_pv FROM eocount_pages p JOIN eocount_sites s ON s.host = p.host AND NOT s.is_hidden ORDER BY p.page_pv DESC, p.host ASC LIMIT GREATEST(1, p_top_limit))
  SELECT jsonb_build_object(
    'totals', jsonb_build_object(
      'totalSites', (SELECT COUNT(*)::bigint FROM sr),
      'visibleSites', (SELECT COUNT(*)::bigint FROM sr WHERE NOT is_hidden),
      'hiddenSites', (SELECT COUNT(*)::bigint FROM sr WHERE is_hidden),
      'totalSitePv', COALESCE((SELECT SUM(site_pv)::bigint FROM sr WHERE NOT is_hidden), 0),
      'totalSiteUv', COALESCE((SELECT SUM(site_uv)::bigint FROM sr WHERE NOT is_hidden), 0),
      'todayPv', COALESCE((SELECT SUM(today_pv)::bigint FROM sr WHERE NOT is_hidden), 0),
      'todayUv', COALESCE((SELECT SUM(today_uv)::bigint FROM sr WHERE NOT is_hidden), 0),
      'totalPages', COALESCE((SELECT SUM(page_count)::bigint FROM sr WHERE NOT is_hidden), 0),
      'totalVisitors', (SELECT COUNT(*)::bigint FROM eocount_visitors)
    ),
    'sites', COALESCE((SELECT jsonb_agg(jsonb_build_object('host', host, 'site_pv', site_pv, 'site_uv', site_uv, 'is_pinned', is_pinned, 'is_hidden', is_hidden, 'page_count', page_count, 'today_pv', today_pv, 'today_uv', today_uv, 'updated_at', updated_at)) FROM sr), '[]'::jsonb),
    'daily', COALESCE((SELECT jsonb_agg(jsonb_build_object('date', date, 'pv', pv, 'uv', uv)) FROM dr), '[]'::jsonb),
    'topPages', COALESCE((SELECT jsonb_agg(jsonb_build_object('host', host, 'path_hash', path_hash, 'path', path, 'page_pv', page_pv)) FROM tr), '[]'::jsonb)
  );
$$;

DROP FUNCTION IF EXISTS public.eocount_admin_site_pages(text,date,text,text,text,int,int,bigint,int);
CREATE OR REPLACE FUNCTION public.eocount_admin_site_pages(
  p_host text, p_today date, p_search text DEFAULT '', p_sort text DEFAULT 'page_pv',
  p_dir text DEFAULT 'desc', p_limit int DEFAULT 20, p_offset int DEFAULT 0,
  p_prune_threshold bigint DEFAULT 10, p_days int DEFAULT 30, p_search_alt text DEFAULT ''
) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH sp AS (SELECT NULLIF(replace(replace(replace(COALESCE(p_search, ''), '\', '\\'), '%', '\%'), '_', '\_'), '') s1, NULLIF(replace(replace(replace(COALESCE(p_search_alt, ''), '\', '\\'), '%', '\%'), '_', '\_'), '') s2),
  m AS (
    SELECT p.host, p.path_hash, p.path, p.page_pv, p.updated_at FROM eocount_pages p, sp
    WHERE p.host = p_host AND (sp.s1 IS NULL OR p.path ILIKE '%' || sp.s1 || '%' ESCAPE '\' OR (sp.s2 IS NOT NULL AND p.path ILIKE '%' || sp.s2 || '%' ESCAPE '\'))
  ),
  o AS (
    SELECT * FROM m ORDER BY
      CASE WHEN p_sort = 'path' AND p_dir = 'asc' THEN path END ASC, CASE WHEN p_sort = 'path' AND p_dir <> 'asc' THEN path END DESC,
      CASE WHEN p_sort <> 'path' AND p_dir = 'asc' THEN page_pv END ASC, CASE WHEN p_sort <> 'path' AND p_dir <> 'asc' THEN page_pv END DESC, path ASC
    LIMIT GREATEST(1, LEAST(200, p_limit)) OFFSET GREATEST(0, p_offset)
  ),
  ps AS (SELECT path, page_pv FROM eocount_pages WHERE host = p_host AND page_pv < GREATEST(1, p_prune_threshold) ORDER BY page_pv ASC, path ASC),
  dr AS (SELECT stat_date::text date, pv, uv FROM eocount_daily WHERE host = p_host AND stat_date >= p_today - GREATEST(1, p_days - 1) ORDER BY stat_date ASC)
  SELECT jsonb_build_object(
    'site', (SELECT jsonb_build_object('host', host, 'site_pv', site_pv, 'site_uv', site_uv, 'is_pinned', is_pinned, 'is_hidden', is_hidden, 'updated_at', updated_at) FROM eocount_sites WHERE host = p_host),
    'daily', COALESCE((SELECT jsonb_agg(jsonb_build_object('date', date, 'pv', pv, 'uv', uv)) FROM dr), '[]'::jsonb),
    'totalPages', (SELECT COUNT(*)::bigint FROM eocount_pages WHERE host = p_host),
    'total', (SELECT COUNT(*)::bigint FROM m),
    'pruneCount', (SELECT COUNT(*)::bigint FROM ps),
    'pruneSamples', COALESCE((SELECT jsonb_agg(jsonb_build_object('path', path, 'page_pv', page_pv)) FROM (SELECT * FROM ps LIMIT 5) t), '[]'::jsonb),
    'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('host', host, 'path_hash', path_hash, 'path', path, 'page_pv', page_pv, 'updated_at', updated_at)) FROM o), '[]'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION public.eocount_import_batch(
  p_mode text DEFAULT 'max', p_sites jsonb DEFAULT '[]', p_pages jsonb DEFAULT '[]',
  p_daily jsonb DEFAULT '[]', p_visitors jsonb DEFAULT '[]'
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_imp bigint := 0; v_skp bigint := 0; v_rc bigint := 0; v_tot bigint := 0;
BEGIN
  WITH src AS (SELECT DISTINCT ON (host) host, GREATEST(0, COALESCE(site_pv, 0)) pv, GREATEST(0, COALESCE(site_uv, 0)) uv, COALESCE(is_pinned, false) pinned, COALESCE(is_hidden, false) hidden FROM jsonb_to_recordset(COALESCE(p_sites, '[]')) AS s(host text, site_pv bigint, site_uv bigint, is_pinned boolean, is_hidden boolean) WHERE NULLIF(host, '') IS NOT NULL),
  ins AS (
    INSERT INTO eocount_sites(host, site_pv, site_uv, is_pinned, is_hidden, updated_at) SELECT host, pv, uv, pinned, hidden, now() FROM src
    ON CONFLICT (host) DO UPDATE SET
      site_pv = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.site_pv ELSE GREATEST(eocount_sites.site_pv, EXCLUDED.site_pv) END,
      site_uv = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.site_uv ELSE GREATEST(eocount_sites.site_uv, EXCLUDED.site_uv) END,
      is_pinned = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.is_pinned ELSE (eocount_sites.is_pinned OR EXCLUDED.is_pinned) END,
      is_hidden = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.is_hidden ELSE (eocount_sites.is_hidden OR EXCLUDED.is_hidden) END,
      updated_at = now()
    WHERE p_mode = 'overwrite' OR EXCLUDED.site_pv > eocount_sites.site_pv OR EXCLUDED.site_uv > eocount_sites.site_uv OR (EXCLUDED.is_pinned AND NOT eocount_sites.is_pinned) OR (EXCLUDED.is_hidden AND NOT eocount_sites.is_hidden) RETURNING 1
  ) SELECT (SELECT COUNT(*) FROM src), (SELECT COUNT(*) FROM ins) INTO v_tot, v_rc;
  v_imp := v_imp + v_rc; v_skp := v_skp + GREATEST(0, v_tot - v_rc);

  WITH src AS (SELECT DISTINCT ON (host, path_hash) host, path_hash, path, GREATEST(0, COALESCE(page_pv, 0)) pv FROM jsonb_to_recordset(COALESCE(p_pages, '[]')) AS p(host text, path_hash text, path text, page_pv bigint) WHERE NULLIF(host, '') IS NOT NULL AND NULLIF(path_hash, '') IS NOT NULL AND path IS NOT NULL),
  ins AS (
    INSERT INTO eocount_pages(host, path_hash, path, page_pv, updated_at) SELECT host, path_hash, path, pv, now() FROM src
    ON CONFLICT (host, path_hash) DO UPDATE SET path = EXCLUDED.path, page_pv = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.page_pv ELSE GREATEST(eocount_pages.page_pv, EXCLUDED.page_pv) END, updated_at = now()
    WHERE p_mode = 'overwrite' OR EXCLUDED.page_pv > eocount_pages.page_pv RETURNING 1
  ) SELECT (SELECT COUNT(*) FROM src), (SELECT COUNT(*) FROM ins) INTO v_tot, v_rc;
  v_imp := v_imp + v_rc; v_skp := v_skp + GREATEST(0, v_tot - v_rc);

  WITH src AS (SELECT DISTINCT ON (host, stat_date) host, stat_date, GREATEST(0, COALESCE(pv, 0)) pv, GREATEST(0, COALESCE(uv, 0)) uv FROM jsonb_to_recordset(COALESCE(p_daily, '[]')) AS d(host text, stat_date date, pv bigint, uv bigint) WHERE NULLIF(host, '') IS NOT NULL AND stat_date IS NOT NULL),
  ins AS (
    INSERT INTO eocount_daily(host, stat_date, pv, uv) SELECT host, stat_date, pv, uv FROM src
    ON CONFLICT (host, stat_date) DO UPDATE SET pv = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.pv ELSE GREATEST(eocount_daily.pv, EXCLUDED.pv) END, uv = CASE WHEN p_mode = 'overwrite' THEN EXCLUDED.uv ELSE GREATEST(eocount_daily.uv, EXCLUDED.uv) END
    WHERE p_mode = 'overwrite' OR EXCLUDED.pv > eocount_daily.pv OR EXCLUDED.uv > eocount_daily.uv RETURNING 1
  ) SELECT (SELECT COUNT(*) FROM src), (SELECT COUNT(*) FROM ins) INTO v_tot, v_rc;
  v_imp := v_imp + v_rc; v_skp := v_skp + GREATEST(0, v_tot - v_rc);

  WITH src AS (SELECT DISTINCT host, visitor_hash FROM jsonb_to_recordset(COALESCE(p_visitors, '[]')) AS v(host text, visitor_hash text) WHERE NULLIF(host, '') IS NOT NULL AND NULLIF(visitor_hash, '') IS NOT NULL),
  ins AS (INSERT INTO eocount_visitors(host, visitor_hash) SELECT host, visitor_hash FROM src ON CONFLICT DO NOTHING RETURNING 1)
  SELECT (SELECT COUNT(*) FROM src), (SELECT COUNT(*) FROM ins) INTO v_tot, v_rc;

  RETURN jsonb_build_object('imported', v_imp + v_rc, 'skipped', v_skp + GREATEST(0, v_tot - v_rc));
END;
$$;

REVOKE ALL ON FUNCTION public.eocount_admin_overview(date,int,int), public.eocount_admin_site_pages(text,date,text,text,text,int,int,bigint,int,text), public.eocount_import_batch(text,jsonb,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eocount_admin_overview(date,int,int), public.eocount_admin_site_pages(text,date,text,text,text,int,int,bigint,int,text), public.eocount_import_batch(text,jsonb,jsonb,jsonb,jsonb) TO service_role;
