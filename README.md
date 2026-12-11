<div align="right">
  <a href="README.en.md">English</a>
</div>

# Eocount — 腾讯云 EdgeOne 网站流量计数器（PostgreSQL 版）

基于 **腾讯云 EdgeOne Pages (Makers)** 与 **Makers PostgreSQL**（HTTPS Data API + SQL RPC 原子自增）的单管理员、高并发不丢数网站访问量统计服务，100% 兼容 **Vercount** 与 **不蒜子（Busuanzi）** 前端标签及 `/api/v2/log`、`/api/v1/log` 接口。

> 若需无外部数据库版本（仅依赖 EdgeOne Blob，适合免费版不想配置 PostgreSQL 或长期低频不想休眠的场景），可切换至仓库的 [`blob`](../../tree/blob) 分支。

## 分支与存储架构对比（`main` vs `blob`）

| 维度 | `main`（Makers PostgreSQL 版 · 推荐） | [`blob`](../../tree/blob)（EdgeOne Blob 零数据库版） |
| :--- | :--- | :--- |
| **并发准确性** | 单次 `db.rpc()` 事务内行锁原子递增，高并发 / 跨网刷新 **0 丢数** | 强一致读 + `waitUntil` 异步写，极短间隔（~200ms）并发可能读旧值 |
| **实测响应耗时** | 同步落盘约 **~239 ms**（广州 PG + Edge Functions） | 强一致读 + 后台写约 **250–500 ms**（受 Blob `consistency: "strong"` 耗时影响） |
| **UV 去重扩展** | 主键索引 `eocount_visitors(host, visitor_hash)`，`O(log N)` 恒快 | 64 个 JSON 桶按整桶反序列化读写，`O(N)` 随总访客量线性增大 |
| **后台检索与清理** | 全站真实 Top 5、服务端搜索/排序/分页、单条 SQL 瞬时清理低访问页面、云端同步置顶/隐藏 | 浏览器分批拉取（受 64 次子请求 / 8 并发约束）、分批删除、本地 `localStorage` 置顶/隐藏 |
| **免费版配额与边界** | 单库 **100 MB**（含约 8.1 MB 系统底噪，约 91.9 MB 可用）；**连续 7 天无请求自动休眠备份**（控制台一键恢复）；Beta 阶段暂未限制月度读写次数 | 总空间 **1 GB**；每月 **100 万次读 + 20 万次写/列举 + 10 GB 传输**；**永不休眠** |
| **备份与迁移格式** | 原生结构化 `version: 3` JSON（`sites` / `pages` / `daily` / `visitors`） | Blob 目录映射 `version: 2` JSON（`sites/*/summary.json`、`pages/*`、`uv/*`） |

## 核心特性

- **真原子不丢数 & 国内低延迟**：单次 `db.rpc()` 在数据库事务与行锁内原子完成 PV `+1`、UV 去重判断与每日趋势更新，高并发零竞态丢数。
- **全托管无运维**：`Edge Functions + EdgeOne Makers PostgreSQL + 纯静态前端`，无需自建服务器或维护数据库连接池。
- **双协议无缝兼容**：同时支持 `vercount_value_*` 与 `busuanzi_value_*` 标签及 `*_container_*` 容器显隐，支持 PJAX / Astro ViewTransitions 防重入防抖与 `window.eocountFetch()` / `window.vercountFetch()`。
- **主键级访客去重**：基于 `SHA-256(host|ip|ua)` 的短哈希存入 PostgreSQL 主键表 `eocount_visitors`，结合 RLS 隔离保护（仅服务端私钥可访问）。
- **每日 PV + 新增 UV 趋势**：独立 `eocount_daily` 表按日原子累计访问量与新增访客数，后台可视化展示 **`7 / 30 / 90 / 365`** 天趋势切换与今日新增。
- **单管理员后台（`/admin.html`）**：支持中英双语、云端同步的站点置顶与隐藏、服务端实时检索/排序/分页、单条 SQL 按阈值清理低浏览量页面，以及 PostgreSQL 原生结构化 `version: 3` JSON 一键备份与导入。

## 快速接入

### 1. 在网站中引入统计脚本

```html
<script defer src="https://你的统计域名/js"></script>
```

### 2. 插入计数展示标签

**Vercount 兼容标签：**
```html
本文阅读量 <span id="vercount_value_page_pv">Loading</span> 次
本站总访问 <span id="vercount_value_site_pv">Loading</span> 次
本站总访客 <span id="vercount_value_site_uv">Loading</span> 人
```

**不蒜子兼容标签：**
```html
<span id="busuanzi_container_page_pv">本文阅读量 <span id="busuanzi_value_page_pv"></span> 次</span>
<span id="busuanzi_container_site_pv">本站总访问 <span id="busuanzi_value_site_pv"></span> 次</span>
<span id="busuanzi_container_site_uv">本站总访客 <span id="busuanzi_value_site_uv"></span> 人</span>
```

## EdgeOne Pages 部署指南

1. Fork 或克隆本仓库，在 **腾讯云 EdgeOne Pages (Makers)** 控制台新建项目并关联仓库（`edgeone.json` 会自动配置构建与路由）。
2. 在控制台 **存储 → PostgreSQL** 创建一个数据库（建议选 **广州 `ap-guangzhou`**），进入该数据库的 **SQL 编辑器** 依次执行 [`db/01-tables.sql`](db/01-tables.sql) 与 [`db/02-admin-rpcs.sql`](db/02-admin-rpcs.sql) 完成建表、RLS 锁权与原子函数初始化。（如从旧版 3 表结构无损升级，先执行 [`db/migrate-v2.sql`](db/migrate-v2.sql) 再依次执行上述两份 SQL。）
3. 在数据库的 **项目绑定** 中绑定本项目，变量前缀建议设为 **`EOCOUNT_PG`**（也兼容默认 **`MY_PG`**）。
4. 在项目 **设置 → 环境变量** 中配置以下业务变量并**重新部署**（`EOCOUNT_PG_*` 会由项目绑定自动注入）：

| 变量名 | 必填 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `EOCOUNT_PG_URL` | 是（自动注入） | - | Makers PostgreSQL Data API 地址（兼容 `MY_PG_URL`） |
| `EOCOUNT_PG_SECRET_KEY` | 是（自动注入） | - | Makers PostgreSQL 服务端私钥（兼容 `MY_PG_SECRET_KEY`） |
| `ADMIN_PASSWORD` | 是 | - | `/admin.html` 后台登录密码 |
| `ADMIN_SESSION_SECRET` | 推荐 | 回退使用 `ADMIN_PASSWORD` | HMAC-SHA256 Cookie 签名密钥 |
| `ALLOWED_DOMAINS` | 推荐 | 空（放行全部） | 允许统计的域名白名单，逗号分隔，支持通配符（如 `*.example.com`） |
| `FILTER_BOTS` | 否 | `true` | 是否过滤常见爬虫/脚本（命中时只读不递增） |
| `AUTO_MIGRATE_BUSUANZI` | 否 | `false` | 首次访问某站点/页面时是否尝试从不蒜子拉取历史基数 |
| `BUSUANZI_HOST` | 否 | `busuanzi.ibruce.info` | `AUTO_MIGRATE_BUSUANZI=true` 时的自定义不蒜子源站 Host 或完整接口 URL（支持仅填域名、`http(s)://` 或自定义路径） |

5. （可选）在 **域名管理** 中绑定自己的自定义域名（如 `eocount.example.com`）。

### 客户端 API 与常见问题说明

- **前端手动触发与错误诊断（`/js`）**：
  - 支持在 SPA / PJAX 路由切换后调用 `window.eocountFetch()`（兼容 `window.vercountFetch()`）手动重新拉取并递增当前页计数。
  - 请求异常时会写入 **`window.eocountLastError`**（`{ status, message }`，例如 `HTTP 403: Domain not allowed` 或 `Timeout`），首页 DEMO 点击「点击刷新」会直接展示具体失败原因。
- **`ALLOWED_DOMAINS` 与预览域名白名单**：
  - 若开启域名白名单，除你的正式博客域名外，如需使用 EdgeOne Pages 自带预览域名访问统计首页，请一并加入 `*.edgeone.cool`（生产默认分支）和 `*.edgeone.run`（预览分支）。
- **PostgreSQL 免费版配额与运维注意点**：
  - **100 MB 存储空间**：新建空库系统表与元数据约占 8.1 MB，实际可用约 91.9 MB。若达上限库会变为只读并返回 `429 DATABASE_STORAGE_FULL`；由于普通 `DELETE` 不会立即释放磁盘页，请在 SQL 编辑器单独执行 `TRUNCATE` 或 `DROP` 释放空间（约 5 分钟内自动恢复写入）。
  - **7 天闲置自动暂停**：免费版数据库连续 7 天没有任何请求会自动休眠并备份数据（项目绑定关系保留），随时可在 EdgeOne 控制台一键恢复；线上博客正常每周有访问或任意心跳访问均不会触发暂停。

## PostgreSQL 建表与初始化 SQL

因 EdgeOne 控制台 SQL 编辑器存在**单次最长 10,000 字符**限制，建库脚本拆分为以下两部分，请按顺序依次复制到 **SQL 编辑器** 执行：

<details>
<summary>第 1 步：建表、索引、RLS 与核心 RPC（对应 <code>db/01-tables.sql</code>，5,399 字符）</summary>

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
<summary>第 2 步：管理后台聚合查询、服务端分页检索与批量导入 RPC（对应 <code>db/02-admin-rpcs.sql</code>，9,783 字符）</summary>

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
<summary>（可选）清空表数据 / 彻底重置删表重建 SQL</summary>

```sql
-- 方式 A：仅清空 4 张表数据（保留表结构与函数）
TRUNCATE TABLE
  public.eocount_visitors,
  public.eocount_daily,
  public.eocount_pages,
  public.eocount_sites;

-- 方式 B：彻底删除全部函数与表（执行后再重新运行第 1、2 步）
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

## 从不蒜子 / Vercount / Upstash RDB 迁移

- **从不蒜子迁移**：直接替换脚本地址；如需自动继承旧基数，可开启 `AUTO_MIGRATE_BUSUANZI=true`（若需对接自建或镜像不蒜子服务，可再配置 `BUSUANZI_HOST`）。
- **从 Vercount / Upstash Redis（RDB 快照或 REST API）迁移**：
  - `/admin.html` → **备份** 支持导入 **PostgreSQL 原生 `version: 3` JSON** 或 **简化 `items` JSON**，不直接解析二进制 `.rdb` 文件，需先在本地将 Redis 数据转为 JSON：
    - **方法 A（离线 `.rdb` 快照文件）**：用临时本地 Redis 容器挂载 `dump.rdb` 启动（`docker run --rm -p 6379:6379 -v $(pwd)/dump.rdb:/data/dump.rdb redis:7-alpine redis-server --appendonly no`）或使用 `rdbtools` 导出，按站点/页面键读出数值后生成 JSON；
    - **方法 B（在线 Upstash REST API）**：使用 `UPSTASH_REDIS_REST_URL` 与 `UPSTASH_REDIS_REST_TOKEN` 执行只读 `SCAN` + `GET`/`HGETALL`/`PFCOUNT`/`SCARD`（其中 Vercount 默认用 HyperLogLog 存 UV，可通过 `PFCOUNT` 准确恢复 `site_uv` 基数继续累加，但无法反推出原始访客哈希；若原 Redis 用 Set 存访客标识，则可通过 `SMEMBERS` 一并导入 `visitors`）。
  - 两种可导入 JSON 格式示例（默认使用 `max` 取较大值模式即可）：

**格式 1：原生 `version: 3`（支持迁移站点、页面、每日趋势与访客哈希）**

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

**格式 2：简化 `items` 数组（适合仅导入站点与页面总计数）**

```json
{
  "items": [
    { "url": "https://blog.example.com/", "site_pv": 25599, "site_uv": 9402 },
    { "url": "https://blog.example.com/posts/hello", "page_pv": 1200 }
  ]
}
```

## 本地开发与调试

将控制台复制的 `.env` 保存为项目根目录 `.env.local` 后：

```bash
npm install
npm run build
npm run validate
npx edgeone makers dev
```

## 开源协议

[MIT](LICENSE)
