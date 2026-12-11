<div align="right">
  <a href="README.md">简体中文</a>
</div>

# Eocount

A lightweight, serverless website traffic counter (PV/UV) built on **Tencent Cloud EdgeOne Pages (Makers)** and **Makers PostgreSQL** (HTTPS Data API + atomic SQL RPC). Designed as a fast, zero-race-condition, drop-in replacement for **Vercount** and **Busuanzi**.

> Looking for a zero-database edition backed purely by EdgeOne Blob (1 GB free quota, never pauses on idle)? Switch to the [`blob`](../../tree/blob) branch.

## Architecture Comparison (`main` vs `blob`)

| Dimension | `main` (Makers PostgreSQL · Recommended) | [`blob`](../../tree/blob) (Zero-Database EdgeOne Blob) |
| :--- | :--- | :--- |
| **Concurrency Safety** | Single `db.rpc()` row locks increment PV, dedup UV, and track daily totals atomically — **0 lost counts** | Strong read + `waitUntil` async write; sub-200ms concurrent bursts can hit a stale read window |
| **Measured Latency** | Sync atomic commit in **~239 ms** (Guangzhou PG + Edge Functions) | **~250–500 ms** (strong read latency + background write) |
| **UV Dedup Scaling** | Primary-key B-tree `eocount_visitors(host, visitor_hash)`, stays `O(log N)` | 64 sharded JSON arrays parsed & rewritten whole per new UV (`O(N)`) |
| **Dashboard Capabilities** | Global Top Pages, server-side search/sort/pagination, single-SQL threshold prune, cloud-synced pin/hide | Client-side chunked fetch (bounded by 64 subrequest / 8 concurrency limits), chunked delete, local `localStorage` pin/hide |
| **Free-Tier Quotas** | **100 MB** per DB (~8.1 MB system baseline, ~91.9 MB usable); **auto-pauses after 7 idle days** (backed up, one-click resume); no monthly read/write op cap in Beta | **1 GB** storage; **1M reads + 200k writes/lists + 10 GB egress/month**; **never pauses** |
| **Backup Format** | Native relational `version: 3` JSON (`sites`, `pages`, `daily`, `visitors`) | Blob key-map `version: 2` JSON (`sites/*/summary.json`, `pages/*`, `uv/*`) |

## Features

- **Atomic Writes & Low Latency**: A single `db.rpc()` call performs PV increment, primary-key UV deduplication, and daily trend updates atomically inside PostgreSQL row locks — zero lost counts under concurrency.
- **Managed Serverless Stack**: Runs on `Edge Functions + Makers PostgreSQL + static HTML` with zero connection pools or self-hosted servers to manage.
- **Drop-in Vercount & Busuanzi Compatibility**:
  - Supports both `vercount_value_*` and `busuanzi_value_*` DOM IDs plus `*_container_*` visibility toggling.
  - Exposes `/api/v2/log` (Vercount v2 format) and `/api/v1/log` (flat JSON).
  - Built-in PJAX / Astro ViewTransitions anti-double-count debounce plus `window.eocountFetch()` / `window.vercountFetch()`.
- **Primary-Key UV Deduplication**: Stores `SHA-256(host|ip|ua)` short hashes in PostgreSQL (`eocount_visitors`) protected by RLS (`service_role` only).
- **Daily PV + New UV Trend**: Dedicated `eocount_daily` table atomically tracks per-day PV and new UV, with **`7 / 30 / 90 / 365`**-day range switching and today's deltas in the dashboard.
- **Bilingual Admin Dashboard (`/admin.html`)**: Single-admin cookie auth, cloud-synced domain pinning & hiding, server-side search/sort/pagination, single-SQL low-view bulk prune, and native PostgreSQL JSON `version: 3` export/import.

## Quick Usage

### 1. Include the Script

```html
<script defer src="https://your-domain.example.com/js"></script>
```

### 2. Add Counter Elements

**Vercount-compatible tags:**
```html
Page Views: <span id="vercount_value_page_pv">Loading</span>
Site Visits: <span id="vercount_value_site_pv">Loading</span>
Site Visitors: <span id="vercount_value_site_uv">Loading</span>
```

**Busuanzi-compatible tags:**
```html
<span id="busuanzi_container_page_pv">Page Views: <span id="busuanzi_value_page_pv"></span></span>
<span id="busuanzi_container_site_pv">Site Visits: <span id="busuanzi_value_site_pv"></span></span>
<span id="busuanzi_container_site_uv">Site Visitors: <span id="busuanzi_value_site_uv"></span></span>
```

## Deployment on EdgeOne Pages

1. Fork this repository and create a new project in **Tencent Cloud EdgeOne Pages (Makers)** (`edgeone.json` configures build and rewrites automatically).
2. Create a **Makers PostgreSQL** database in the console and execute [`db/01-tables.sql`](db/01-tables.sql) followed by [`db/02-admin-rpcs.sql`](db/02-admin-rpcs.sql) inside the **SQL Editor**. (If upgrading from the 3-table schema, run [`db/migrate-v2.sql`](db/migrate-v2.sql) first.)
3. Bind the database to your project with prefix **`EOCOUNT_PG`** (or default **`MY_PG`**).
4. Configure the environment variables below and **redeploy** (`EOCOUNT_PG_*` variables are injected automatically by the database binding):

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `EOCOUNT_PG_URL` | Yes (bound) | - | Makers PostgreSQL Data API URL (also accepts `MY_PG_URL`) |
| `EOCOUNT_PG_SECRET_KEY` | Yes (bound) | - | Makers PostgreSQL service secret key (also accepts `MY_PG_SECRET_KEY`) |
| `ADMIN_PASSWORD` | Yes | - | Password for `/admin.html` |
| `ADMIN_SESSION_SECRET` | Recommended | `ADMIN_PASSWORD` | Secret key for HMAC-SHA256 session cookies |
| `ALLOWED_DOMAINS` | Recommended | Empty (allow all) | Comma-separated allowed domains (supports wildcards like `*.example.com`) |
| `FILTER_BOTS` | No | `true` | Return read-only counts for known bots/crawlers |
| `AUTO_MIGRATE_BUSUANZI` | No | `false` | Fetch initial baseline from Busuanzi on first visit |
| `BUSUANZI_HOST` | No | `busuanzi.ibruce.info` | Custom Busuanzi upstream host or full endpoint URL used when `AUTO_MIGRATE_BUSUANZI=true` (accepts bare host, `http(s)://`, or custom path) |

5. (Optional) Bind a custom domain in **Domain Management** for direct token-free access.

### Client API & Operational Notes

- **Client Hooks & Diagnostics (`/js`)**:
  - Call `window.eocountFetch()` (or alias `window.vercountFetch()`) to manually refresh counters after custom SPA route transitions.
  - Failed requests expose **`window.eocountLastError`** (`{ status, message }`, e.g. `HTTP 403: Domain not allowed` or `Timeout`), surfaced directly on the home demo page when clicking Refresh.
- **Preview Domains in `ALLOWED_DOMAINS`**:
  - When enabling `ALLOWED_DOMAINS`, remember that EdgeOne assigns `*.edgeone.cool` to production branch default domains and `*.edgeone.run` to preview branch deployments — include whichever you plan to test with alongside your custom domains.
- **PostgreSQL Free-Tier Quotas & Maintenance**:
  - **100 MB Storage Cap**: An empty instance reserves ~8.1 MB for PostgreSQL system catalogs (~91.9 MB usable). Hitting the cap switches the DB to read-only (`429 DATABASE_STORAGE_FULL`); normal `DELETE` does not immediately reclaim disk pages, so run a standalone `TRUNCATE` or `DROP` in the SQL Editor (writes resume within ~5 minutes).
  - **7-Day Idle Pause**: Free-tier databases auto-pause and snapshot after 7 consecutive days with zero queries (project bindings remain intact) and can be resumed in one click from the console.

## PostgreSQL Schema & Initialization SQL

Because the EdgeOne console SQL Editor enforces a **10,000-character per-execution limit**, the initialization script is split into two ordered files. Copy and run them sequentially in the **SQL Editor**:

<details>
<summary>Step 1: Tables, indexes, RLS policies, and core RPCs (<code>db/01-tables.sql</code>, 5,399 chars)</summary>

```sql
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
  DELETE FROM eocount_visitors WHERE host = p_host; GET DIAGNOSTICS v_v = ROW_COUNT;
  DELETE FROM eocount_sites WHERE host = p_host; GET DIAGNOSTICS v_s = ROW_COUNT;
  DELETE FROM eocount_pages WHERE host = p_host; GET DIAGNOSTICS v_p = ROW_COUNT;
  DELETE FROM eocount_daily WHERE host = p_host; GET DIAGNOSTICS v_d = ROW_COUNT;
  RETURN jsonb_build_object('deletedSites', v_s, 'deletedPages', v_p, 'deletedDaily', v_d, 'deletedVisitors', v_v);
END;
$$;

REVOKE ALL ON FUNCTION public.eocount_record_visit(text,text,text,text,date,bigint,bigint,bigint), public.eocount_get_counts(text,text), public.eocount_prune_pages(text,bigint), public.eocount_delete_domain(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eocount_record_visit(text,text,text,text,date,bigint,bigint,bigint), public.eocount_get_counts(text,text), public.eocount_prune_pages(text,bigint), public.eocount_delete_domain(text) TO service_role;
```

</details>

<details>
<summary>Step 2: Admin overview, server-side search/pagination, and bulk import RPCs (<code>db/02-admin-rpcs.sql</code>, 9,783 chars)</summary>

```sql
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
```

</details>

<details>
<summary>(Optional) Wipe Data / Full Clean Reset SQL</summary>

```sql
-- Option A: Truncate all 4 tables while preserving schema & RPCs
TRUNCATE TABLE
  public.eocount_visitors,
  public.eocount_daily,
  public.eocount_pages,
  public.eocount_sites;

-- Option B: Drop all RPCs and tables for a complete from-scratch reinstall (then re-run Steps 1 & 2)
DROP FUNCTION IF EXISTS
  public.eocount_record_visit(text,text,text,text,date,bigint,bigint,bigint),
  public.eocount_get_counts(text,text),
  public.eocount_prune_pages(text,bigint),
  public.eocount_delete_domain(text),
  public.eocount_admin_overview(date,int,int),
  public.eocount_admin_site_pages(text,date,text,text,text,int,int,bigint,int,text),
  public.eocount_import_batch(text,jsonb,jsonb,jsonb,jsonb);

DROP TABLE IF EXISTS
  public.eocount_visitors,
  public.eocount_daily,
  public.eocount_pages,
  public.eocount_sites;
```

</details>

## Migrating Data (Busuanzi / Vercount / Upstash RDB)

- **From Busuanzi**: Swap the script URL directly; set `AUTO_MIGRATE_BUSUANZI=true` to seed initial counts from Busuanzi on first visit (optionally set `BUSUANZI_HOST` to point at a custom or self-hosted Busuanzi endpoint).
- **From Vercount / Upstash Redis (`.rdb` snapshot or REST API)**:
  - `/admin.html` → **Backup** imports **PostgreSQL native `version: 3` JSON** or **simplified `items` JSON**. It does not parse binary `.rdb` files directly; convert Redis data locally into JSON first:
    - **Method A (Offline `.rdb` snapshot)**: Mount `dump.rdb` into a temporary local Redis container (`docker run --rm -p 6379:6379 -v $(pwd)/dump.rdb:/data/dump.rdb redis:7-alpine redis-server --appendonly no`) or inspect with `rdbtools`, scan the counter keys, and write JSON.
    - **Method B (Online Upstash REST API)**: Query `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` via read-only `SCAN` + `GET`/`HGETALL`/`PFCOUNT`/`SCARD` and export JSON. (When Vercount uses Redis HyperLogLog for UV, `PFCOUNT` accurately restores the `site_uv` baseline, though individual visitor hashes cannot be extracted from HyperLogLog; if a Redis Set stores visitor IDs, `SMEMBERS` can also populate `visitors`.)
  - Supported JSON import formats (default `MAX` merge mode is safe):

**Format 1: Native `version: 3` (sites, pages, daily trends & visitors)**

```json
{
  "version": 3,
  "data": {
    "sites": [{ "host": "blog.example.com", "site_pv": 25599, "site_uv": 9402 }],
    "pages": [{ "host": "blog.example.com", "path": "/posts/hello", "page_pv": 1200 }],
    "daily": [{ "host": "blog.example.com", "stat_date": "2026-12-10", "pv": 120, "uv": 45 }],
    "visitors": [{ "host": "blog.example.com", "visitor_hash": "a1b2c3d4e5f67890" }]
  }
}
```

**Format 2: Simplified `items` array (for seeding site & page totals)**

```json
{
  "items": [
    { "url": "https://blog.example.com/", "site_pv": 25599, "site_uv": 9402 },
    { "url": "https://blog.example.com/posts/hello", "page_pv": 1200 }
  ]
}
```

## Local Development

Save your database environment variables into `.env.local` in the repository root, then run:

```bash
npm install
npm run build
npm run validate
npx edgeone makers dev
```

## License

[MIT](LICENSE)
