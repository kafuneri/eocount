<div align="right">
  <a href="README.en.md">English</a>
</div>

# Eocount — 腾讯云 EdgeOne 网站流量计数器（PostgreSQL 版）

基于 **腾讯云 EdgeOne Pages (Makers)** 与 **Makers PostgreSQL**（HTTPS Data API + SQL RPC 原子自增）的单管理员、高并发不丢数网站访问量统计服务，100% 兼容 **Vercount** 与 **不蒜子（Busuanzi）** 前端标签及 `/api/v2/log`、`/api/v1/log` 接口。

> 若需使用旧版无数据库 EdgeOne Blob 存储版本，可切换至仓库的 [`blob`](../../tree/blob) 分支。

## 核心特性

- **真原子不丢数 & 国内低延迟**：单次 `db.rpc()` 在数据库事务与行锁内原子完成 PV `+1`、UV 去重判断与每日趋势更新，高并发零竞态丢数。
- **全托管无运维**：`Edge Functions + EdgeOne Makers PostgreSQL + 纯静态前端`，无需自建服务器或维护数据库连接池。
- **双协议无缝兼容**：同时支持 `vercount_value_*` 与 `busuanzi_value_*` 标签及 `*_container_*` 容器显隐，支持 PJAX / Astro ViewTransitions 防重入防抖与 `window.eocountFetch()` / `window.vercountFetch()`。
- **主键级访客去重**：基于 `SHA-256(host|ip|ua)` 的短哈希存入 PostgreSQL 主键表 `eocount_visitors`，结合 RLS 隔离保护（仅服务端私钥可访问）。
- **近 30 天每日趋势统计**：自动在 `eocount_sites.daily` 中保留最近 30 天每日访问量，后台可视化展示趋势柱状图与今日新增。
- **单管理员后台（`/admin.html`）**：支持中英双语、站点收藏置顶与隐藏、页面搜索/排序/修改/低访问量批量清理，以及兼容旧版 Blob 导出 JSON 的一键备份与合并导入。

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
2. 在控制台 **存储 → PostgreSQL** 创建一个数据库（建议选 **广州 `ap-guangzhou`**），进入该数据库的 **SQL 编辑器** 执行本仓库 [`db/schema.sql`](db/schema.sql) 完成建表、RLS 锁权与原子函数初始化。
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

5. （可选）在 **域名管理** 中绑定自己的自定义域名（如 `eocount.example.com`）。

## 从旧版 Blob / Vercount / 不蒜子迁移

- **从旧版 Blob 分支迁移**：先在原后台导出 JSON 备份（可勾选包含访客去重桶），切换到 PostgreSQL 版 `/admin.html` → **备份** 直接导入即可（完全兼容原格式）。
- **从不蒜子迁移**：直接替换脚本地址；如需自动继承旧基数，可开启 `AUTO_MIGRATE_BUSUANZI=true`。
- **从 Vercount 迁移**：在后台 `/admin.html` → **备份** 中使用简化 JSON 格式导入历史数据：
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
