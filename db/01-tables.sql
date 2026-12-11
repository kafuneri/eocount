-- Eocount PostgreSQL Native Schema (Part 1/2: Tables, Indexes, RLS, Core RPCs)
-- Execute in EdgeOne Makers PostgreSQL SQL Editor before db/02-admin-rpcs.sql.

CREATE TABLE IF NOT EXISTS public.eocount_sites (
  host text PRIMARY KEY,
  site_pv bigint NOT NULL DEFAULT 0,
  site_uv bigint NOT NULL DEFAULT 0,
  is_pinned boolean NOT NULL DEFAULT false,
  is_hidden boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.eocount_pages (
  host text NOT NULL,
  path_hash text NOT NULL,
  path text NOT NULL,
  page_pv bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (host, path_hash)
);
CREATE INDEX IF NOT EXISTS idx_eocount_pages_host_pv ON public.eocount_pages (host, page_pv DESC);
CREATE INDEX IF NOT EXISTS idx_eocount_pages_pv_desc ON public.eocount_pages (page_pv DESC);

CREATE TABLE IF NOT EXISTS public.eocount_daily (
  host text NOT NULL,
  stat_date date NOT NULL,
  pv bigint NOT NULL DEFAULT 0,
  uv bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (host, stat_date)
);
CREATE INDEX IF NOT EXISTS idx_eocount_daily_date ON public.eocount_daily (stat_date DESC);

CREATE TABLE IF NOT EXISTS public.eocount_visitors (
  host text NOT NULL,
  visitor_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (host, visitor_hash)
);

ALTER TABLE public.eocount_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eocount_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eocount_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eocount_visitors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.eocount_sites, public.eocount_pages, public.eocount_daily, public.eocount_visitors FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.eocount_record_visit(
  p_host text, p_path_hash text, p_path text, p_visitor_hash text, p_today date,
  p_bsz_site_pv bigint DEFAULT 0, p_bsz_site_uv bigint DEFAULT 0, p_bsz_page_pv bigint DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_ins int := 0; v_uv bigint := 0; v_spv bigint; v_suv bigint; v_ppv bigint;
BEGIN
  INSERT INTO eocount_visitors(host, visitor_hash) VALUES(p_host, p_visitor_hash) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_ins = ROW_COUNT;
  v_uv := CASE WHEN v_ins > 0 THEN 1 ELSE 0 END;

  INSERT INTO eocount_sites(host, site_pv, site_uv, updated_at)
  VALUES(p_host, GREATEST(0, COALESCE(p_bsz_site_pv, 0)) + 1, GREATEST(0, COALESCE(p_bsz_site_uv, 0)) + v_uv, now())
  ON CONFLICT (host) DO UPDATE SET
    site_pv = eocount_sites.site_pv + 1,
    site_uv = eocount_sites.site_uv + v_uv,
    updated_at = now()
  RETURNING site_pv, site_uv INTO v_spv, v_suv;

  INSERT INTO eocount_pages(host, path_hash, path, page_pv, updated_at)
  VALUES(p_host, p_path_hash, p_path, GREATEST(0, COALESCE(p_bsz_page_pv, 0)) + 1, now())
  ON CONFLICT (host, path_hash) DO UPDATE SET
    path = EXCLUDED.path,
    page_pv = eocount_pages.page_pv + 1,
    updated_at = now()
  RETURNING page_pv INTO v_ppv;

  INSERT INTO eocount_daily(host, stat_date, pv, uv)
  VALUES(p_host, p_today, 1, v_uv)
  ON CONFLICT (host, stat_date) DO UPDATE SET
    pv = eocount_daily.pv + 1,
    uv = eocount_daily.uv + v_uv;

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

CREATE OR REPLACE FUNCTION public.eocount_prune_pages(p_host text, p_threshold bigint)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_del bigint := 0;
BEGIN
  DELETE FROM eocount_pages WHERE host = p_host AND page_pv < GREATEST(1, p_threshold);
  GET DIAGNOSTICS v_del = ROW_COUNT;
  RETURN jsonb_build_object('deleted', v_del);
END;
$$;

CREATE OR REPLACE FUNCTION public.eocount_delete_domain(p_host text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_p bigint := 0; v_d bigint := 0; v_v bigint := 0; v_s bigint := 0;
BEGIN
  DELETE FROM eocount_pages WHERE host = p_host; GET DIAGNOSTICS v_p = ROW_COUNT;
  DELETE FROM eocount_daily WHERE host = p_host; GET DIAGNOSTICS v_d = ROW_COUNT;
  DELETE FROM eocount_visitors WHERE host = p_host; GET DIAGNOSTICS v_v = ROW_COUNT;
  DELETE FROM eocount_sites WHERE host = p_host; GET DIAGNOSTICS v_s = ROW_COUNT;
  RETURN jsonb_build_object('deletedSites', v_s, 'deletedPages', v_p, 'deletedDaily', v_d, 'deletedVisitors', v_v);
END;
$$;

REVOKE ALL ON FUNCTION public.eocount_record_visit(text,text,text,text,date,bigint,bigint,bigint), public.eocount_get_counts(text,text), public.eocount_prune_pages(text,bigint), public.eocount_delete_domain(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eocount_record_visit(text,text,text,text,date,bigint,bigint,bigint), public.eocount_get_counts(text,text), public.eocount_prune_pages(text,bigint), public.eocount_delete_domain(text) TO service_role;
