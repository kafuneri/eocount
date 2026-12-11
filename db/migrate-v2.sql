-- Lossless Migration: v1 (3-table Blob-port) -> v2 (4-table PG-native)
-- Run in EdgeOne PostgreSQL SQL Editor: 1) migrate-v2.sql, 2) 01-tables.sql, 3) 02-admin-rpcs.sql.

ALTER TABLE public.eocount_sites
  ADD COLUMN IF NOT EXISTS is_pinned boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_hidden boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.eocount_daily (
  host text NOT NULL,
  stat_date date NOT NULL,
  pv bigint NOT NULL DEFAULT 0,
  uv bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (host, stat_date)
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'eocount_sites' AND column_name = 'daily'
  ) THEN
    INSERT INTO public.eocount_daily (host, stat_date, pv, uv)
    SELECT s.host, e.k::date, GREATEST(0, (e.v::text)::bigint), 0
    FROM public.eocount_sites s,
         LATERAL jsonb_each(CASE WHEN jsonb_typeof(s.daily) = 'object' THEN s.daily ELSE '{}'::jsonb END) AS e(k, v)
    WHERE e.k ~ '^\d{4}-\d{2}-\d{2}$' AND jsonb_typeof(e.v) = 'number'
    ON CONFLICT (host, stat_date) DO UPDATE SET
      pv = GREATEST(eocount_daily.pv, EXCLUDED.pv);

    ALTER TABLE public.eocount_sites DROP COLUMN daily;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.eocount_merge_daily(jsonb, text, bigint);
DROP FUNCTION IF EXISTS public.eocount_max_daily(jsonb, jsonb);
DROP FUNCTION IF EXISTS public.eocount_record_visit(text, text, text, text, text, bigint, bigint, bigint);
DROP FUNCTION IF EXISTS public.eocount_admin_status();
DROP FUNCTION IF EXISTS public.eocount_import_batch(text, jsonb, jsonb, jsonb);
