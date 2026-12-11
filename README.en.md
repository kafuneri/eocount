<div align="right">
  <a href="README.md">简体中文</a>
</div>

# Eocount (EdgeOne Blob Zero-Database Edition)

A lightweight, serverless website traffic counter (PV/UV) built on **Tencent Cloud EdgeOne Pages (Makers)** and **EdgeOne Blob** (`consistency: "strong"` reads + `context.waitUntil` background writes). Designed as a fast, zero-database, drop-in replacement for **Vercount** and **Busuanzi**.

> You are viewing the **`blob`** branch (zero external database, 1 GB free Blob storage, never auto-pauses on idle). Looking for true atomic concurrent writes via Makers PostgreSQL? See the [`main`](../../tree/main) branch.

## Architecture Comparison (`blob` vs `main`)

| Dimension | `blob` (Zero-Database EdgeOne Blob · Current) | [`main`](../../tree/main) (Makers PostgreSQL Edition) |
| :--- | :--- | :--- |
| **Idle & Maintenance** | Zero DB provisioning, **never auto-pauses on idle** | Free-tier PG **auto-pauses after 7 idle days** (one-click console resume) |
| **Concurrency & Latency** | Strong read + `waitUntil` background write (**~250–500 ms**); sub-200ms burst retries may read stale | Single `db.rpc()` row locks increment atomically (**0 lost counts**, **~239 ms** measured) |
| **UV Dedup Scaling** | 64 sharded JSON buckets (`sites/<host>/uv/<bucket>.json`), low Blob write cost | Primary-key B-tree `eocount_visitors(host, visitor_hash)`, `O(log N)` |
| **Dashboard UX** | Chunked loading bar, dirty-only save, chunked low-view prune, local `localStorage` pin/hide | Global Top Pages, server search/sort/pagination, single-SQL prune, cloud pin/hide |
| **Free-Tier Quotas** | **1 GB** storage; **1M reads + 200k writes/lists + 10 GB egress/month** | **100 MB** DB (~8.1 MB system baseline, ~91.9 MB usable); no monthly op cap in Beta |
| **Backup Schema** | Key-map `version: 2` JSON & simplified `items` JSON | Native relational `version: 3` JSON & simplified `items` JSON |

## Features

- **Fast & Strong Consistency**: Performs strong-consistency reads, computes `+1` immediately in memory (250–500 ms), and persists asynchronously via `context.waitUntil` with automatic retries.
- **Zero External Database**: Runs entirely inside a single EdgeOne Pages project (`Edge Functions + EdgeOne Blob + static HTML`).
- **Drop-in Vercount & Busuanzi Compatibility**:
  - Supports `vercount_value_*` and `busuanzi_value_*` DOM IDs plus `*_container_*` visibility toggling.
  - Exposes `/api/v2/log` (Vercount v2 format) and `/api/v1/log` (flat JSON).
  - Built-in PJAX / Astro ViewTransitions debounce plus `window.eocountFetch()` / `window.vercountFetch()` and **`window.eocountLastError`** diagnostics.
- **Upgraded Crawler Filter & 64-Bucket UV Dedup**: Accurately matches compound bots (`Googlebot`, `Baiduspider`, `bingbot`, `Bytespider`, `GPTBot`, etc.) in read-only mode to save Blob writes, and shards visitor hashes across 64 buckets.
- **Zero-Overhead 365-Day PV + New UV Trend**: Persists up to **365 days** of `daily` PV and `dailyUv` new-visitor counts directly inside existing `sites/<host>/summary.json` writes with **0 extra Blob operations**, paired with **`7 / 30 / 90 / 365`**-day range switching in `/admin.html`.
- **Bilingual Admin Dashboard (`/admin.html`)**: Single-admin cookie auth, domain pinning & hiding (including inspecting hidden domains in Analytics), chunked progress loading, dirty-only batch saving, bulk low-view page pruning (`Delete < N views`), and `version: 2` / `items` JSON backup & `Math.max` import.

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

1. Fork this repository and deploy from the **`blob`** branch in **Tencent Cloud EdgeOne Pages** (`edgeone.json` configures build and rewrites automatically).
2. Ensure **Blob Storage** is enabled in the project console (the store is created automatically on first write).
3. Configure the environment variables below and **redeploy**:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `ADMIN_PASSWORD` | Yes | - | Password for `/admin.html` |
| `ADMIN_SESSION_SECRET` | Recommended | `ADMIN_PASSWORD` | Secret key for HMAC-SHA256 session cookies |
| `BLOB_STORE_NAME` | No | `eocount-data` | EdgeOne Blob store name |
| `ALLOWED_DOMAINS` | Recommended | Empty (allow all) | Comma-separated allowed domains (supports wildcards like `*.example.com`) |
| `FILTER_BOTS` | No | `true` | Return read-only counts for bots/crawlers to preserve Blob write quota |
| `AUTO_MIGRATE_BUSUANZI` | No | `false` | Fetch initial baseline from Busuanzi on first visit |
| `BUSUANZI_HOST` | No | `busuanzi.ibruce.info` | Custom Busuanzi upstream host or full endpoint URL used when `AUTO_MIGRATE_BUSUANZI=true` (accepts bare host, `http(s)://`, or custom path) |

4. (Optional) Bind a custom domain in **Domain Management** for direct token-free access.

### Client Diagnostics & Quota Notes

- **Error Reporting & Preview Whitelist**: Failed `/js` fetches populate **`window.eocountLastError`** (`{ status, message }`) and display directly on the home demo page. If `ALLOWED_DOMAINS` is enabled, remember to add `*.edgeone.cool` (default production domain) or `*.edgeone.run` (preview branches) if testing on EdgeOne preview URLs.
- **Blob Free-Tier Quotas**: **1 GB** persistent storage plus **1M simple reads**, **200k complex writes/lists** (deletes free), and **10 GB egress/month**. Admin endpoints cap per-request Blob operations within 20 ops and 5-concurrency budgets to stay safely under Edge Functions' 64-subrequest / 8-concurrency ceilings.

## Migrating Data (Busuanzi / Vercount / Upstash RDB)

- **From Busuanzi**: Swap the script URL directly; set `AUTO_MIGRATE_BUSUANZI=true` (and optionally `BUSUANZI_HOST` for a custom/self-hosted upstream) to seed initial counts on first visit.
- **From Vercount / Upstash Redis (`.rdb` snapshot or REST API)**:
  - `/admin.html` → **Backup** imports **simplified `items` JSON** or **Blob `version: 2` JSON**. It does not parse binary `.rdb` files directly; convert Redis data locally into JSON first:
    - **Method A (Offline `.rdb` snapshot)**: Mount `dump.rdb` into a temporary local Redis container (`docker run --rm -p 6379:6379 -v $(pwd)/dump.rdb:/data/dump.rdb redis:7-alpine redis-server --appendonly no`) or inspect with `rdbtools`, scan the counter keys, and write JSON.
    - **Method B (Online Upstash REST API)**: Query `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` via read-only `SCAN` + `GET`/`HGETALL`/`PFCOUNT`/`SCARD` and export JSON. (`PFCOUNT` restores the `site_uv` HyperLogLog baseline; Redis Sets of visitor hashes can also be placed into `version: 2` `uv` bucket entries.)
  - Supported JSON import formats (default `Math.max` merge mode is safe):

**Format 1: Simplified `items` array (great for Vercount / Redis totals)**

```json
{
  "items": [
    { "url": "https://blog.example.com/", "site_pv": 25599, "site_uv": 9402 },
    { "url": "https://blog.example.com/posts/hello", "page_pv": 1200 }
  ]
}
```

**Format 2: Blob `version: 2` backup format (includes `daily` / `dailyUv` & optional 64 UV buckets)**

```json
{
  "version": 2,
  "entries": {
    "sites/blog.example.com/summary.json": {
      "host": "blog.example.com",
      "site_pv": 25599,
      "site_uv": 9402,
      "daily": { "2026-12-10": 120 },
      "dailyUv": { "2026-12-10": 45 }
    },
    "sites/blog.example.com/pages/5f4dcc3b5aa765d6.json": {
      "host": "blog.example.com",
      "path": "/posts/hello",
      "page_pv": 1200
    }
  }
}
```

## Local Development

```bash
npm install
npm run build
npm run validate
npx edgeone makers dev
npm run preview
```

## License

[MIT](LICENSE)
