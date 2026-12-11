<div align="right">
  <a href="README.en.md">English</a>
</div>

# Eocount — 腾讯云 EdgeOne 网站流量计数器（EdgeOne Blob 零数据库版）

基于 **腾讯云 EdgeOne Pages (Makers)** 与 **EdgeOne Blob（`consistency: "strong"` 强一致读 + `context.waitUntil` 后台写）** 的单管理员、零外部数据库网站访问量统计服务，100% 兼容 **Vercount** 与 **不蒜子（Busuanzi）** 前端标签及 `/api/v2/log`、`/api/v1/log` 接口。

> 当前为 **`blob`（零数据库对象存储）** 分支。如果你已开通 **Makers PostgreSQL** 并追求真原子并发不丢数与更低响应延迟，欢迎使用主分支 [`main`](../../tree/main)。

## 分支与存储架构对比（`blob` vs `main`）

| 维度 | `blob`（零数据库 Blob 版 · 当前分支） | [`main`](../../tree/main)（Makers PostgreSQL 版） |
| :--- | :--- | :--- |
| **零运维与休眠** | 无需建库/建表，**永不休眠**（适合低频站点长期零干预运行） | 免费版 PG **连续 7 天无请求会休眠备份**（控制台一键恢复） |
| **并发写入特性** | 强一致读 + `waitUntil` 后台写，**250–500 ms**；极短间隔（~200ms）连点可能覆盖 | 单次 `db.rpc()` 事务内行锁原子递增，**0 丢数**，实测约 **~239 ms** |
| **UV 去重扩展** | 64 个 JSON 桶分片存储（`sites/<域名>/uv/<桶>.json`），节省写入次数 | 主键索引 `eocount_visitors(host, visitor_hash)`，`O(log N)` 恒快 |
| **后台交互能力** | 分批进度加载、按脏数据增量保存、分批清理低访问记录、本地 `localStorage` 置顶/隐藏 | 全站真实 Top 5、服务端搜索/排序/分页、单条 SQL 清理、云端置顶/隐藏 |
| **免费版配额上限** | 总空间 **1 GB**；每月 **100 万次读 + 20 万次写/列举 + 10 GB 传输** | 单库 **100 MB**（含约 8.1 MB 系统底噪，约 91.9 MB 可用） |
| **备份导入导出** | Blob 目录映射 `version: 2` JSON 与简化 `items` JSON | 原生表结构 `version: 3` JSON 与简化 `items` JSON |

## 核心特性

- **国内极速 & 强一致降延迟**：强一致读取当前计数后内存 `+1` 立即返回，`context.waitUntil` 后台异步落盘，兼顾 250–500 ms 响应速度与跨运营商访问稳定性。
- **零外部数据库**：全托管于单个 EdgeOne Pages 项目（`Edge Functions + EdgeOne Blob + 纯静态前端`），开箱即用。
- **双协议无缝兼容**：同时支持 `vercount_value_*` 与 `busuanzi_value_*` 标签及 `*_container_*` 容器显隐，支持 PJAX / Astro ViewTransitions 防重入防抖与 `window.eocountFetch()` / `window.vercountFetch()`；异常时自动透出 `window.eocountLastError`。
- **精确爬虫过滤 & 64 桶访客去重**：修复复合爬虫正则（覆盖 `Googlebot` / `Baiduspider` / `Bingbot` / `Bytespider` / `GPTBot` 等），开启 `FILTER_BOTS=true` 时只读不写，直接节省 Blob 写入配额；UV 采用 64 桶短哈希分片去重。
- **零开销 365 天 PV + 新增 UV 双趋势**：在原有 `sites/<域名>/summary.json` 中顺带维护最近 **365 天** 的每日浏览量（`daily`）与每日新增访客（`dailyUv`），**0 额外 Blob 读写次数**，后台支持 **`7 / 30 / 90 / 365`** 天上下箭头切换。
- **单管理员后台（`/admin.html`）**：支持中英双语、站点收藏置顶/隐藏（可直接点进已隐藏站点查看明细）、低访问量页面一键批量清理（`删除 < N 次访问量记录`），以及 `version: 2` JSON 备份导出与 `Math.max` 合并导入。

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

1. Fork 或克隆本仓库的 `blob` 分支，在 **腾讯云 EdgeOne Pages** 控制台新建项目并关联仓库（部署分支选 `blob`，构建配置会自动读取 `edgeone.json`）。
2. 在项目 **存储 → Blob 存储** 中确认已开通 Blob（首次访问会自动创建存储空间）。
3. 在项目 **设置 → 环境变量** 中配置以下变量并**重新部署**：

| 变量名 | 必填 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `ADMIN_PASSWORD` | 是 | - | `/admin.html` 后台登录密码 |
| `ADMIN_SESSION_SECRET` | 推荐 | 回退使用 `ADMIN_PASSWORD` | HMAC-SHA256 Cookie 签名密钥 |
| `BLOB_STORE_NAME` | 否 | `eocount-data` | EdgeOne Blob 存储空间名称 |
| `ALLOWED_DOMAINS` | 推荐 | 空（放行全部） | 允许统计的域名白名单，逗号分隔，支持通配符（如 `*.example.com`） |
| `FILTER_BOTS` | 否 | `true` | 是否过滤常见爬虫/脚本（命中时只读不递增，节省写配额） |
| `AUTO_MIGRATE_BUSUANZI` | 否 | `false` | 首次访问某站点/页面时是否尝试从不蒜子拉取历史基数 |
| `BUSUANZI_HOST` | 否 | `busuanzi.ibruce.info` | `AUTO_MIGRATE_BUSUANZI=true` 时的自定义不蒜子源站 Host 或完整接口 URL（支持仅填域名、`http(s)://` 或自定义路径） |

4. （可选）在 **域名管理** 中绑定自己的自定义域名（如 `eocount.example.com`）。

### 客户端 API 与免费版配额注意点

- **前端错误诊断与白名单**：
  - 支持 `window.eocountFetch()`（兼容 `window.vercountFetch()`）手动触发计数，失败时可通过 **`window.eocountLastError`** 获取具体 HTTP 状态码与原因，首页点击刷新会直接显示错误原因。
  - 若开启 `ALLOWED_DOMAINS` 并需要在 EdgeOne 默认预览域名上测试首页，记得一并放行 `*.edgeone.cool`（生产分支默认域名）与 `*.edgeone.run`（预览分支域名）。
- **Blob 免费版配额与安全预算**：
  - 免费版每月提供 **100 万次简单读操作、20 万次复杂操作（写/列举；删除不计费）、10 GB 传输与 1 GB 永久存储空间**（存储空间不随自然月清零）；
  - 后台已内置 `MAX_OPS`（单次请求 ≤ 20 次 Blob 子请求）与 ≤ 5 并发保护，确保不会触发 Edge Functions 的 64 次请求 / 8 并发限制。

## 从不蒜子 / Vercount / Upstash RDB 迁移

- **从不蒜子迁移**：直接替换原有脚本地址；如需自动继承旧基数，可开启 `AUTO_MIGRATE_BUSUANZI=true`（如需对接自建或镜像不蒜子服务，可再配置 `BUSUANZI_HOST`）。
- **从 Vercount / Upstash Redis（RDB 快照或 REST API）迁移**：
  - `blob` 分支的 `/admin.html` → **备份** 支持导入 **简化 `items` JSON** 与 **Blob `version: 2` JSON**，不直接解析二进制 `.rdb` 文件，需先在本地将 Redis 数据转为 JSON：
    - **方法 A（离线 `.rdb` 快照文件）**：用临时本地 Redis 容器挂载 `dump.rdb` 启动（`docker run --rm -p 6379:6379 -v $(pwd)/dump.rdb:/data/dump.rdb redis:7-alpine redis-server --appendonly no`）或使用 `rdbtools` 导出，按站点/页面键读出数值后生成 JSON；
    - **方法 B（在线 Upstash REST API）**：使用 `UPSTASH_REDIS_REST_URL` 与 `UPSTASH_REDIS_REST_TOKEN` 执行只读 `SCAN` + `GET`/`HGETALL`/`PFCOUNT`/`SCARD`（若 Vercount 用 HyperLogLog 存 UV，可通过 `PFCOUNT` 恢复 `site_uv` 基数继续累加；若原库用 Set 存访客哈希，也可按 `sites/<host>/uv/<bucket>.json` 写入 `version: 2` 的 `entries`）。
  - 两种可导入 JSON 格式示例（默认使用 `max` 取较大值模式即可）：

**格式 1：简化 `items` 数组（适合导入站点总计、页面浏览量及从 Vercount / Redis 迁移）**

```json
{
  "items": [
    { "url": "https://blog.example.com/", "site_pv": 25599, "site_uv": 9402 },
    { "url": "https://blog.example.com/posts/hello", "page_pv": 1200 }
  ]
}
```

**格式 2：Blob `version: 2` 完整结构（可同时导入 `daily` / `dailyUv` 趋势与 64 桶访客哈希）**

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

## 本地开发与调试

```bash
npm install
npm run build
npm run validate
npx edgeone makers dev
npm run preview
```

## 开源协议

[MIT](LICENSE)
