<div align="right">
  <a href="README.md">简体中文</a>
</div>

# Eocount

A lightweight, serverless website traffic counter (PV/UV) built on **Tencent Cloud EdgeOne Pages (Makers)** and **Makers PostgreSQL** (HTTPS Data API + atomic SQL RPC). Designed as a fast, zero-race-condition, drop-in replacement for **Vercount** and **Busuanzi**.

> For the legacy database-less EdgeOne Blob edition, see the [`blob`](../../tree/blob) branch.

## Features

- **Atomic Writes & Low Latency**: A single `db.rpc()` call performs PV increment, primary-key UV deduplication, and 30-day daily trend updates atomically inside PostgreSQL row locks — zero lost counts under concurrency.
- **Managed Serverless Stack**: Runs on `Edge Functions + Makers PostgreSQL + static HTML` with zero connection pools or self-hosted servers to manage.
- **Drop-in Vercount & Busuanzi Compatibility**:
  - Supports both `vercount_value_*` and `busuanzi_value_*` DOM IDs plus `*_container_*` visibility toggling.
  - Exposes `/api/v2/log` (Vercount v2 format) and `/api/v1/log` (flat JSON).
  - Built-in PJAX / Astro ViewTransitions anti-double-count debounce plus `window.eocountFetch()` / `window.vercountFetch()`.
- **Primary-Key UV Deduplication**: Stores `SHA-256(host|ip|ua)` short hashes in PostgreSQL (`eocount_visitors`) protected by RLS (`service_role` only).
- **Daily PV + New UV Trend**: Dedicated `eocount_daily` table atomically tracks per-day PV and new UV for 30-day trend visualization and today's deltas.
- **Bilingual Admin Dashboard (`/admin.html`)**: Single-admin cookie auth, cloud-synced domain pinning & hiding, server-side search/sort/pagination, single-SQL low-view bulk prune, and native PostgreSQL JSON v3 export/import.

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

5. (Optional) Bind a custom domain in **Domain Management** for direct token-free access.

## Migrating Data

In `/admin.html` → **Backup**, you can import either a native PostgreSQL v3 JSON backup (`{ version: 3, data: { sites, pages, daily, visitors } }`) or simplified historical totals in `MAX` merge mode:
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
