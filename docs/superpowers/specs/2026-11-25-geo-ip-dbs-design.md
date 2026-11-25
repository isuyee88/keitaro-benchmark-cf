# Geo & IP DBs 管理面设计与实施方案（2026-11-25）

状态：A 已实施（管理面）；B 待规划
范围：`/settings/geo-dbs` 管理面（方案 A）。不接入点击热路径，不做 bot 判定。
分支：`feat/geo-ip-dbs`（从 `main` 切出；若 PR #557 先合并并占用 0062，本方案迁移改 0063）

## 1. 目标

把 `/settings/geo-dbs` 从静态占位页改成 **Geo & IP DBs** 管理页：

- 保留 Cloudflare `request.cf` 与 Bot Management 两行（只读）。
- 删除 “MaxMind-style third-party DBs” 占位行。
- 新增 IPLogs / Tor / 云厂商段的数据集清单。
- 每个数据集显示：状态、类型、最后更新、大小、错误。
- 支持 **Update all**、单行 **Update**、自动定时更新。
- 设置页可配置：自动更新开关、UTC 更新时间、每个数据集启停与频率。
- 真实下载并保存**最新一份原始文件**到 KV；D1 记录状态/ETag/大小/sha256。
- 页面底部展示许可证与致谢。

## 2. 非目标

- 不解析 ASN/CIDR、不编译、不做热路径查询。
- 不接入 `bot_evidence` / `risk_score` / campaign/Flow 策略。
- 不引入 R2、PX7、商业 IP 数据库。
- 不做历史版本回滚（只保留最新一份；B 阶段再考虑 R2 版本化）。
- 不把原始数据提交进 git。

## 3. 反目标

- 不允许管理员填写任意 URL（SSRF 风险）；源 URL 固定在代码白名单。
- 不出现“显示已更新但实际没数据”的假状态。
- 不因抓取失败删除上一份成功数据或阻断页面。
- 不公开原始数据下载（仅管理员元数据接口）。
- 不违反源许可：IPLogs CC BY 4.0 需致谢；云厂商/Tor 遵守各自许可。

## 4. 现状与约束

- `web/src/pages/settings/GeoDbs.tsx` 是静态页：三行硬编码，`Update all` disabled，Settings 标签只有说明文字。
- 设置架构：D1 `app_settings(key, value JSON)`，一页一个 key；`src/lib/settings.ts` 的 `SETTINGS_SCHEMAS` 是白名单；`src/routes/settings.ts` 负责校验、写审计、刷新运行时快照。
- Cron：`src/cron.ts` 每分钟触发一次，已有 rollup/postback/monitoring/reconciliation 等任务；已有 `isReconciliationDue` 的 UTC 固定时刻先例。
- 绑定：D1 + 3 个 KV + DO；**没有 R2**。
- KV 限制：单值 25 MiB、免费 1 GB、同 key 写 1 次/秒、最终一致约 60s。
- 数据量实测（2026-11-24）：IPLogs curated ASN 三件合计 <10 KB；Tor exits 180 KB；FireHOL 74 KB；Spamhaus 49 KB；AWS ranges 2.76 MB；GCP 118 KB；Oracle 237 KB；DO 53 KB；Cloudflare 523 B；Fastly 451 B。全部最新一份约 3.6–4 MB，KV 足够。

## 5. 总体结构

```
shared/ip-db-sources.ts        # 固定源目录（id/name/url/allowedHosts/kind/license/cadence/maxBytes）
src/lib/ip-dbs.ts              # 配置读取、到期判断、抓取、状态写入
src/routes/ip-dbs.ts           # GET state / POST update（admin）
src/cron.ts                    # 每分钟入口里调用 runIpDbUpdatesDue
migrations/0062_ip_db_state.sql
src/lib/settings.ts            # 新增 ip_dbs schema/key
src/types.ts                   # Env 新增 IP_DB_CACHE binding
wrangler.jsonc                 # prod + previews 新增 IP_DB_CACHE namespace
web/src/pages/settings/GeoDbs.tsx  # Geo & IP DBs 页面
web/src/pages/settings/SettingsPage.tsx  # 传入 ip_dbs 配置与 save
web/src/lib/settings.ts        # IpDbSettings 类型
```

## 6. 数据源目录

`shared/ip-db-sources.ts` 是唯一真源，Web 与服务端共用。

| id | 名称 | URL | 类型 | 许可 | 默认频率 | 默认启用 | 单源上限 |
|---|---|---|---|---|---:|---:|---:|
| `iplogs-datacenter-asns` | IPLogs datacenter ASNs | `https://iplogs.com/data/datacenter-asns.csv` | ASN | CC BY 4.0 | daily | ✅ | 1 MB |
| `iplogs-vpn-asns` | IPLogs VPN ASNs | `https://iplogs.com/data/vpn-asns.csv` | ASN | CC BY 4.0 | weekly | ✅ | 1 MB |
| `iplogs-resi-backbones` | IPLogs residential-proxy backbones | `https://iplogs.com/data/residential-proxy-backbones.csv` | ASN | CC BY 4.0 | weekly | ✅ | 1 MB |
| `iplogs-tor-exits` | IPLogs Tor exits | `https://iplogs.com/data/tor-exits.csv` | IP | Tor Project / IPLogs | daily | ✅ | 1 MB |
| `iplogs-firehol-abusers` | FireHOL Level 1 | `https://iplogs.com/data/firehol-abusers.txt` | IP | FireHOL | daily | ❌ | 2 MB |
| `iplogs-spamhaus-drop` | Spamhaus DROP | `https://iplogs.com/data/spamhaus-drop.txt` | IP | Spamhaus | daily | ❌ | 2 MB |
| `aws-ip-ranges` | AWS IP ranges | `https://ip-ranges.amazonaws.com/ip-ranges.json` | IP | AWS | daily | ✅ | 5 MB |
| `gcp-cloud-ranges` | GCP cloud ranges | `https://www.gstatic.com/ipranges/cloud.json` | IP | Google | weekly | ✅ | 2 MB |
| `cloudflare-ips-v4` | Cloudflare IPv4 | `https://www.cloudflare.com/ips-v4` | IP | Cloudflare | weekly | ✅ | 128 KB |
| `cloudflare-ips-v6` | Cloudflare IPv6 | `https://www.cloudflare.com/ips-v6` | IP | Cloudflare | weekly | ✅ | 128 KB |
| `digitalocean-ranges` | DigitalOcean ranges | `https://digitalocean.com/geo/google.csv` | IP | DigitalOcean | weekly | ✅ | 1 MB |
| `oracle-cloud-ranges` | Oracle Cloud ranges | `https://docs.oracle.com/iaas/tools/public_ip_ranges.json` | IP | Oracle | weekly | ❌ | 2 MB |
| `fastly-ranges` | Fastly ranges | `https://api.fastly.com/public-ip-list` | IP | Fastly | weekly | ❌ | 128 KB |
| `iplogs-countries` | IPLogs country context | `https://iplogs.com/data/countries.csv` | context | CC BY 4.0 | monthly | ❌ | 1 MB |

约束：

- 所有 URL 必须是 HTTPS，且最终响应主机必须在目录声明的 `allowedHosts` 内；重定向到其他主机一律失败。
- 每个源有 `maxBytes`；超过即失败，不写 KV。
- 目录变更 = 代码变更 + 评审，不允许 UI 填 URL。
- 每个源声明 `countMode`：
  - `lines`：非空行计数；若源声明 `hasHeader: true`，扣 1 行（CSV 表头）。
  - `json:prefixes`：`JSON.parse(body).prefixes.length`（AWS/GCP）。
  - `json:addresses`：`JSON.parse(body).addresses.length`（Fastly）。
  - `json:oracle-cidrs`：`regions[].cidrs.length` 之和（Oracle）。
  - 计数失败不阻断保存：`records` 记 `null`，`status` 仍按下载结果，错误写入 `error` 的 `count:` 前缀。

## 7. 配置模型

新增 settings key `ip_dbs`（`app_settings`），复用现有设置审计。

```ts
ipDbsSchema = z.object({
  autoUpdate: z.boolean().default(false),
  updateHourUtc: z.number().int().min(0).max(23).default(3),
  updateMinuteUtc: z.number().int().min(0).max(59).default(37),
  sources: z.record(
    z.string(),
    z.object({
      enabled: z.boolean(),
      cadence: z.enum(["daily", "weekly", "monthly"]),
    }),
  ).default({}),
});
```

- 默认 `autoUpdate=false`：部署后不自动抓取，管理员在页面开启后才跑 Cron。
- `sources` 只保存覆盖项；读取时用 `normalizeIpDbConfig` 按目录补默认值、丢弃未知 id。
- 默认启用集合见 §6；FireHOL/Spamhaus/Oracle/Fastly/countries 默认关闭。
- 默认更新时间 03:37 UTC（避开已有 01:07 / 04:17 重负载）。

## 8. D1 状态表

迁移 `0062_ip_db_state.sql`（expand-only）：

```sql
CREATE TABLE IF NOT EXISTS ip_db_state (
  source_id       TEXT PRIMARY KEY,
  status          TEXT NOT NULL DEFAULT 'never', -- never | ok | error
  last_attempt_at TEXT,
  last_success_at TEXT,
  etag            TEXT,
  last_modified   TEXT,
  bytes           INTEGER,
  records         INTEGER,
  sha256          TEXT,
  http_status     INTEGER,
  error           TEXT,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
```

- `status` 只描述最近一次尝试；`last_success_at` 保留上一次成功，失败时不清空。
- 不存原始内容；原始内容在 KV。
- 迁移需把 `app_meta.schema_version` 更新到下一个版本，并同步 `src/lib/indexes.test.ts` 的最终版本断言（遵循 0062 之前的迁移惯例）。

## 9. KV 原始数据

- 新增独立 namespace **`IP_DB_CACHE`**（`wrangler.jsonc` prod + previews 各一个；`src/types.ts` 的 `Env` 新增字段）。不复用 `DOMAIN_CONFIG_CACHE`/`LANDING_PAGE_CACHE`/`AE_STATS_CACHE`：原始文件与配置/落地页/统计缓存语义不同，混用会让配额与清理边界失焦。
- key：`ipdb:raw:<source_id>`，值为最新一次成功的原始响应体。
- 只保留最新一份；写入前不删除旧值，成功写入后覆盖。
- 失败时保留旧值，只更新 D1 状态。
- 不提供公开读取；管理 API 只返回元数据。
- KV 最终一致约 60s；管理页显示的是 D1 状态，不依赖 KV 即时一致。

## 10. 更新流程

### 10.1 到期判断

`isIpDbUpdateDue(nowMs, config, state)`：

- `autoUpdate !== true` → false。
- 当前 UTC 时间 >= 配置的 hour:minute，且 `last_attempt_at` 的 UTC 日期 != 今天 → 进入 run（处理错过的窗口）。
- 每个源再按 `last_success_at + cadence` 判断是否到期；从未成功 → 到期。
- 手动 Update 忽略到期判断，只校验 id 与锁。

### 10.2 锁

- KV `ipdb:lock`，值 = 运行 id，`expirationTtl: 900`。
- 开始前 `get`；存在则跳过（记录 `skipped: locked`）。
- 结束后 `delete`（失败也让 TTL 自动过期）。
- 说明：KV 非强一致，锁是 best-effort；Cron 每天一次、手动更新仅管理员，风险可接受。

### 10.3 单源抓取

1. 条件 GET：带上次的 `If-None-Match` / `If-Modified-Since`。
2. `redirect: "follow"`，但检查 `response.url` 的 host 是否在 `allowedHosts`；不在则失败。`allowedHosts` 必须包含**最终落点**：例如 `https://digitalocean.com/geo/google.csv` 实测跳到 `www.digitalocean.com`，目录要同时列 `digitalocean.com` 与 `www.digitalocean.com`。
3. `AbortSignal.timeout(15_000)`。
4. `304` → 更新 `last_attempt_at`、`last_success_at`、`status=ok`；不写 KV。
5. `200` → 读 `arrayBuffer()`；超过 `maxBytes` 失败；计算 SHA-256；按 `countMode` 计算 `records`（失败则 `records=null` 并在 `error` 记 `count:` 前缀，不阻断数据保存）；写 KV；更新状态（bytes/records/sha256/etag/last-modified/http_status）。
6. 非 2xx → `status=error`，`error=HTTP <status>`；保留旧 KV 与 `last_success_at`。
7. 网络/超时/主机不允许 → `status=error`，错误文本截断 512 字符。

### 10.4 运行顺序与预算

- 单次 run 顺序执行源（内存与 KV 写更可控），总预算 60s；单源 15s。
- 单源超过 `maxBytes` 直接失败，不读入内存。
- 每次 run 总下载上限 10 MB（catalog 之和约 4 MB，留余量）。

### 10.5 记录

- D1 `ip_db_state` 更新。
- `admin_logs`：`category="ipdb"`、`action="update"`、`status=httpStatus`、`error`、`latency_ms`、`metadata={sourceId,bytes,sha256Prefix}`。
- Workers Logs：`event="ipdb-update"`, `source`, `status`, `bytes`, `durationMs`；不打印响应体。

## 11. API

全部在 `/api/admin/*` 下，沿用现有 admin 鉴权。

### GET `/api/admin/ip-dbs`

返回目录 + 配置 + 状态：

```json
{
  "ok": true,
  "sources": [
    {
      "id": "iplogs-datacenter-asns",
      "name": "IPLogs datacenter ASNs",
      "url": "https://iplogs.com/data/datacenter-asns.csv",
      "kind": "asn",
      "license": "CC BY 4.0",
      "cadence": "daily",
      "enabled": true,
      "maxBytes": 1048576,
      "state": {
        "status": "ok",
        "lastAttemptAt": "2026-11-25T03:37:12Z",
        "lastSuccessAt": "2026-11-25T03:37:12Z",
        "bytes": 6944,
        "records": 4210,
        "sha256": "…",
        "error": null
      }
    }
  ]
}
```

- 配置从 `app_settings` 读取并 normalize；状态从 `ip_db_state` 读取；缺失状态返回 `never`。
- 不返回 KV 原始内容。

### POST `/api/admin/ip-dbs/update`

- body：`{ "ids"?: string[] }`；省略 = 目录中 **enabled** 的源；显式 ids 允许更新 disabled 源（手动测试）。
- 校验 ids 均属于目录，最多 14 个。
- 锁被占用 → 409 `{ ok:false, error:"update already running" }`。
- 成功 → 200 `{ ok:true, results:[{id,status,bytes,sha256,httpStatus,error}] }`；部分源失败仍是 200，逐源结果体现。
- 单次请求同步执行；前端显示 spinner，超时提示重试。

### 配置保存

复用 `PUT /api/admin/settings/ip_dbs`（现有 settings API），获得校验、审计、运行时刷新。

## 12. UI

标题改为 **Geo & IP DBs**，路由保持 `/settings/geo-dbs`。

### Databases 标签

只读行 + IPLogs 行：

| Name | Status | Type | Updated | Size | Records | Actions |
|---|---|---|---|---|---|---|
| Cloudflare request.cf | OK | geo/asn | realtime | — | — | — |
| Cloudflare Bot Management | Not subscribed (Enterprise) | bot | — | — | — | — |
| IPLogs datacenter ASNs | OK / Error / Never / Disabled | ASN | 2026-11-25 03:37 UTC | 6.8 KB | 4,210 | Update |
| … | | | | | | |

状态规则：

- `status=ok` 且未超过 2× cadence → 绿色 `OK`。
- `status=ok` 但超过 2× cadence → 琥珀 `Stale`。
- `status=error` → 红色 `Error` + 截断错误文本。
- 无状态 → 灰色 `Never`。
- 配置 disabled → 灰色 `Disabled`（不显示 Update all 包含）。

按钮：

- `Update all`：POST 省略 ids；只更新 enabled 源；运行中禁用。
- 每行 `Update`：POST `{ids:[id]}`；disabled 源也允许手动更新。
- 运行中显示 `Updating…`；完成后刷新 state 查询。

### Settings 标签

- `[x] Automatic updates`
- `Update time (UTC)`: hour/minute 两个 number/select。
- 每个源：`[x] enabled` + cadence `daily|weekly|monthly`。
- Save 走 SettingsShell 的 onSave/dirty 机制。
- 底部致谢：
  - `IPLogs datasets: Data: iplogs.com (CC BY 4.0)`
  - `Tor exit list: The Tor Project`
  - `Cloud ranges: AWS, Google Cloud, Cloudflare, DigitalOcean, Oracle, Fastly`
  - 每个源行可显示 license 文本。

### 错误/空状态

- 状态查询失败：表格上方错误条 + Retry，不清空已有行。
- Update 部分失败：逐行显示错误，其他行仍更新。
- 无任何启用源：`Update all` disabled，提示在 Settings 启用。

## 13. 安全与许可

- 固定目录、HTTPS、最终 host allowlist；不允许 UI 填 URL。
- 单源与单次运行大小上限；超限失败。
- 仅 `/api/admin/*`；不新增公开读取。
- 原始数据只进 KV，不进 git，不通过 API 返回。
- 许可文本与致谢在 UI 展示；IPLogs curated 数据 CC BY 4.0；云厂商/Tor 遵守各自条款。
- Update 端点只允许管理员；可复用 `ADMIN_RATE_LIMITER`（如实现简单），否则依赖 admin 鉴权 + 锁。

## 14. 测试

- 单元 `shared/ip-db-sources.test.ts`：目录 id 唯一、URL HTTPS、host allowlist、maxBytes 合理。
- 单元 `src/lib/ip-dbs.test.ts`：
  - 配置 normalize：未知 id 丢弃、缺省补默认、cadence 校验。
  - 到期判断：autoUpdate off、错过窗口、cadence、从未成功。
  - 条件 GET：304 不写 KV、200 写 KV、超 maxBytes 失败、非 2xx、超时、重定向到非 allowlist host。
  - SHA-256/bytes/records 记录；`lines` 表头扣减；`json:prefixes`/`json:addresses`/`json:oracle-cidrs` 计数；计数失败不阻断保存。
- 路由 `src/routes/ip-dbs.test.ts`：
  - GET 返回目录+状态；缺失状态为 never。
  - POST 更新 enabled / 指定 id / 未知 id 400 / 锁占用 409 / 部分失败 200。
  - 鉴权沿用 `/api/admin/*`。
- 设置 `src/lib/settings.test.ts`：`ip_dbs` 默认值、非法 cadence 400、未知 key 不变。
- 迁移 `src/lib/indexes.test.ts`：schema_version 新值。
- UI/e2e `e2e/geo-ip-dbs.spec.ts`：
  - 标题 Geo & IP DBs；MaxMind 行消失；IPLogs 行存在。
  - 切到 Settings，关闭一个源并保存，重开值保持。
  - Update all 触发 POST 并显示状态（可用 route mock）。
  - 致谢文本存在。
- Cron：`runIpDbUpdatesDue` 在配置时刻触发、autoUpdate off 不触发、锁占用跳过。

## 15. 发布与回滚

- 迁移 expand-only；`autoUpdate` 默认 false，部署后不会自动抓取。
- 管理员在 Settings 开启后，下一次配置时刻开始抓取。
- 回滚：关闭 `autoUpdate`；回滚代码；`ip_db_state` 表与 KV 原始数据保留无副作用（如需清理，手动删除 KV key，另行批准）。
- 迁移编号：从 `main` 的 0061 之后用 `0062`；若 PR #557 先合并并占用 0062，改为 0063。
- KV namespace：实现前用 `wrangler kv namespace create IP_DB_CACHE` 创建 prod 与 preview 两个 namespace，把 ID 写进 `wrangler.jsonc` 的 prod 与 `previews` 块；未 provision 时实现不应合并。
- 部署走仓库既有门禁；本设计不直接部署。

## 16. 构建者决定（已定，不再询问）

- 原始数据存 **新增 `IP_DB_CACHE` KV namespace** 的最新一份，不引入 R2，也不复用现有 3 个缓存 namespace。
- 配置存 `app_settings` 的 `ip_dbs`，复用设置审计。
- 状态存 D1 `ip_db_state`。
- 源 URL 固定白名单；设置只配启停/频率/时间。
- 默认 `autoUpdate=false`；默认启用核心 8 个源；默认 03:37 UTC。
- A 阶段显示 `records`（行数/记录数），不做前几行预览；计数失败不阻断保存。
- 页面标题 “Geo & IP DBs”，路由不变。
- 手动 Update 允许 disabled 源；Update all 只包含 enabled 源。

## 17. 已确认 / 默认决定

- **A 阶段显示 `records`（行数/记录数）**；不做前几行预览。已确认。
- MaxMind/DB-IP 占位行：完全移除，只在帮助文本说明 IPLogs 是外部源。
- `admin_logs` 的 `ipdb` 类目：写入 admin_logs，UI 复用现有 Maintenance → Logs。
- `IP_DB_CACHE`：新增独立 KV namespace（prod + previews），不复用现有缓存。