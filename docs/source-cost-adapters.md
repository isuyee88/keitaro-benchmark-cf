# 主流流量源成本适配器（Taboola / Outbrain / MGID / Meta / TikTok）

> 对应：#1185 D7 F2 / #1193（P1-n）。基线 `ca6e4280`（`feat/1185-adapters`）· 核对日期 2026-12-17。
> 验证层级：**mock 契约**（注入 `SourceFetchContext.fetch`，零外网）+ 路由/D1 端到端（`campaignMap` → 报表 overlay）。
> **未做真实平台调用**：5 个平台均缺 owner 提供的生产凭据/广告账户，真实拉取验收仍为 owner-blocked（见文末）。

## 1. 覆盖范围

在既有 3 个适配器（`trillion` / `activerevenue` / `propellerads`）之上新增 6 个**只读**成本适配器
（`src/modules/sources/connector/adapters/`），并于 2026-12-29 完成 **Trillion Direct** 与 **OddBytes SOAP v3** 线上实测对齐：

| kind | 文件 | 上报端点 | 鉴权 | 必需 ID | 分页 / 窗口 |
|---|---|---|---|---|---|
| `trillion` | `adapters/trillion.ts` | `GET https://www.trillion.com/api.html?mode=report&groupby=day_keyword&from_date=...&to_date=...&type=json`（异步排队自动串行轮询 `mode=report_status`）+ `mode=get_balance` | `Authorization: Bearer <TRILLION_API_KEY>`（**线上已实测**，必须带 `www.`） | 无 | 异步 `limit=1000` 串行翻页，上限 3 页；兼容同步/异步 JSON（PascalCase）与旧版 XML |
| `oddbytes` | `adapters/oddbytes.ts` | `POST https://api.oddbytes.com/?v3=reports`（SOAP v3 `getDailyTargetsStats`） | 仅需 1 个 API Key（`ODDBYTES_API_KEY`，SOAP Header `AuthenticateRequest/apiKey`，**线上已实测**） | 无 | 严格按日串行拉取（官方单账号串行限制），单次上限 14 天；`targetId` 映射为 `zoneId` |
| `taboola` | `adapters/taboola.ts` | `GET {base}/backstage/api/1.0/{accountId}/reports/campaign-summary/dimensions/campaign_day_breakdown` | OAuth2 client_credentials（`POST /backstage/oauth/token`）或 Bearer access token | `accountId` | 官方未声明分页；仅当 `recordCount` > 已读行数时尝试 `page`/`page_size`（无新行即停）；上限 3 页 |
| `outbrain` | `adapters/outbrain.ts` | `GET {base}/reports/marketers/{marketerId}/campaigns/periodic?breakdown=daily` | `OB-TOKEN-V1` 头；缺 token/401 时用 Basic 登录 `GET /login` 换 30 天 token（限 2 次/小时，只调一次） | `marketerId` | campaign `offset`/`limit=500`，上限 3 页；单 campaign 每日明细 ≤500 天 |
| `mgid` | `adapters/mgid.ts` | `GET {base}/v1/goodhits/clients/{clientId}/statistics-reports` | 静态 32 位 token：`Authorization: Bearer`（无刷新） | `accountId`（client id） | `offset`/`limit=1000`，上限 3 页；单次查询 ≤90 天 → 自动分段 |
| `meta` | `adapters/meta.ts` | `GET {base}/{apiVersion}/act_{adAccountId}/insights?level=campaign&time_increment=1` | `Authorization: Bearer`；`authMode=oauth` 时 401 / Graph code 190/102 → `fb_exchange_token` 单次换长期 token | `advertiserId`（`act_<digits>` 或纯数字） | `after` 游标（不跟随 `paging.next`，避免 token 进 URL），`limit=500`，上限 3 页 |
| `tiktok` | `adapters/tiktok.ts` | `GET {base}/open_api/{apiVersion}/report/integrated/get/`（`BASIC` / `AUCTION_CAMPAIGN` / `campaign_id`+`stat_time_day`） | `Access-Token` 头；`authMode=oauth` 时 401 / code 40100–40105 → `POST /oauth2/access_token/` 用 refresh_token 单次换 token | `advertiserId` | `page`/`page_size=1000` 按 `total_page`，上限 3 页；`stat_time_day` 单次 ≤30 天 → 自动分段 |

默认 base URL 与 `apiVersion`：Taboola `https://backstage.taboola.com`；Outbrain `https://api.outbrain.com/amplify/v0.1`；
MGID `https://api.mgid.com`；Meta `https://graph.facebook.com` / `v23.0`；TikTok `https://business-api.tiktok.com` / `v1.3`。
均可经配置 `baseUrl` 覆盖（测试/代理）。

官方契约来源（2026-12-17 联网核对，未用真实凭据调用）：
- Taboola：[client credentials flow](https://developers.taboola.com/backstage-api/reference/client-credentials-flow)、[Campaign Summary Report](https://developers.taboola.com/backstage-api/reference/campaign-summary-report)（`campaign_day_breakdown` 同时给出 campaign 与 date 维度）。
- Outbrain：[Authentication](https://developer.outbrain.com/docs/amplify/api/authentication/)、[Performance Reporting](https://developer.outbrain.com/docs/amplify/api/performance-reporting/)（Periodic by campaign 结构、`OB-TOKEN-V1`、30 天 token、登录限 2 次/小时、3 年历史上限）。
- MGID：[REST API MGID for advertisers](https://help.mgid.com/api-advertisers)（granular statistics reports：`filters[dateRange]`、`metrics[]`、`dimensions[]`、`limit` max 1000、90 天窗口、`spent:{amount,currency}`）；Auth 为 dashboard 生成的 32 位静态 token。
- Meta：[Marketing API Insights](https://developers.facebook.com/docs/marketing-api/insights/)（`act_<id>/insights`、`level`、`time_increment`、`time_range`、`paging.cursors.after`）。
- TikTok：[官方 SDK ReportingApi](https://github.com/tiktok/tiktok-business-api-sdk)（`/open_api/v1.3/report/integrated/get/`、`Access-Token`、`stat_time_day` 30 天限制、`conversions` 指标名为单数 `conversion`、`/oauth2/access_token/`）。

## 2. 共享实现（所有新适配器复用）

- `adapters/http.ts`：单请求超时（默认 7s，`ctx.requestTimeoutMs` 可覆盖；生产 `timedFetch` 另有 10s `AbortController` 兜底）、
  429/5xx 共享重试（最多 2 次重试 = 3 次请求，优先 `Retry-After`，秒或 HTTP-date，封顶 2s）、
  401/平台鉴权失败单次刷新重试。错误消息只含平台标签 + HTTP 状态码，**不拼接 token / 请求体 / 响应体**。
- `adapters/date-range.ts`：真实 ISO 日期校验（拒绝 `2026-02-31`、时间戳、`from > to`）与分段（MGID 90 天、TikTok 30 天）。
- `normalize.ts` 的 `normalizeCostRow`：统一映射 `campaign_id / campaign_name / zone / date / clicks / impressions /
  conversions / spend / currency`；`date` 非 ISO 时回落窗口起始日；行级币种（Meta `account_currency`、Outbrain/MGID `spend.currency`）优先于配置。
- 所有适配器：`maxRows` 硬上限、最多 `ADAPTER_MAX_PAGES=3` 页、空响应返回 `[]`、畸形 JSON / 平台错误体抛可读错误（不泄漏原文）、
  全程无 `console.*`（凭据不进日志）、报表 URL 不含 token。

## 3. 配置与 UI

- `TrafficSourceConnectorConfig` 扩展：`accountId` / `marketerId` / `advertiserId` / `authMode` / `apiVersion` / `refreshTokenRef`。
  `authMode` 平台白名单：Taboola `client_credentials|token`；Outbrain `token|password`；MGID `token`；Meta/TikTok `token|oauth`。
  `apiVersion` 仅 Meta/TikTok，格式 `v<major>[.<minor>]`。
- `routes.ts` 配置解析：新增 `config-fields.ts` 纯函数；新平台保存时必须带各自必需 ID（避免保存成功但同步必失败）；
  旧 3 个适配器不传新字段时行为不变（`authMode` 等不会出现在旧配置）。
- 凭据：仍只存 secret 引用名；内联 token 经 `connector_credentials` AES-256-GCM 加密；`StoredCredentialPayload` 新增可选
  `refreshToken`（TikTok oauth）。`makeFetchContext.resolveSecret` 按 ref 语义识别 `refresh` / `client_id|app_id|user` /
  `secret|pass`（保留历史 user/pass 与 apiToken 回退）。
- UI（`web/src/components/SourceConnectorFields.tsx`、`SourceCostConnectorPanel.tsx`、`SourceCampaignMapEditor.tsx`）：
  平台下拉新增 5 项；按平台显示 Account/Marketer/Advertiser ID、authMode、apiVersion；新平台凭据区按模式显示
  Client/App ID+Secret、Refresh Token、Access Token；`campaignMap` 文本编辑器（每行 `external=internal`，空行/`#` 注释忽略，
  非法行阻止保存/同步并提示）+ 未映射告警（apply 用 `ledger.unmapped*`，preview 用返回行 + 当前映射现算）。
- `campaignMap` 语义不变：省略保留、`null` 清空；UI 总是显式提交当前映射（空文本 = `null` 清空），支持读写往返。
- i18n：en-US / zh-CN 同步新增 `sourceConnector.*` 键（key 集与占位符一致）。

## 4. 调度预算（8s）

连接器调度器 `runDueConnectorSyncs` 默认单 job 超时 **8s**（`src/lib/connector-scheduler.ts`），`Promise.race` 不取消底层工作。
新适配器据此收敛：单请求 7s 上限 + 最多 3 页 + 大页长（500/1000），大账户建议手动同步或提高 `jobTimeoutMs`（调度器允许至 20s）。
该限制只影响**定时**同步的最坏情况；手动预览/应用无 8s 预算。未改动调度器默认值（写集外）。

## 5. 测试与验证证据

- `src/modules/sources/connector/adapters-contract.test.ts`：38 项，逐平台锁定鉴权头/体、字段映射、分页、429+Retry-After、
  401/鉴权码单次刷新、MGID 静态 token 不重试、空/畸形/错误响应、`maxRows`、非法日期、超时、凭据不落日志、90/30 天窗口分段。
- `src/modules/sources/connector/config-parse.test.ts`：16 项，新字段保存/往返/校验/加密凭据不泄漏/campaignMap 语义/旧平台兼容/非法日期回落。
- `src/modules/sources/connector/cost-sync-report.e2e.test.ts`：新增 Meta 适配器 + 加密存储凭据 + `campaignMap` → 报表 overlay 端到端
  （`|A−F| = 0`，账本同源），原 4 项保持通过。
- `web/src/lib/source-campaign-map.test.ts`：5 项，`campaignMap` 文本 ↔ 对象往返、注释/空行/非法行、空文本清空、apply（ledger）与
  preview（返回行 + 当前映射）两种未映射告警口径。
- 既有 `connector.test.ts` / `connector-scheduler.test.ts` 保持通过。
- 本地门禁（2026-12-17，worktree `audit-1185-adapters`）：
  - 定向 vitest：`npx vitest run src/modules/sources/connector/ src/lib/connector-scheduler.test.ts src/lib/credential-vault.test.ts web/src/lib/i18n-locale.test.ts web/src/lib/i18n-components-render.test.ts web/src/lib/source-campaign-map.test.ts` → **9 files / 89 tests passed，exit 0**。
  - `npm run typecheck`（Worker + Web + QA 三重 tsc）→ **exit 0**。
  - `npm run lint`（eslint + prettier + design/ux/backend gates）→ **exit 0**（0 errors；存量 warning 不计）。
  - `npm run build` → **exit 0**；注意本机 `%TEMP%`（`C:\Users\isuye\AppData\Local\Temp`）下 esbuild 清理临时 worker bundle 报
    `Access is denied`（环境问题，非代码错误）；把 `TEMP`/`TMP` 指到 worktree 内可写目录后构建通过（`✓ built in 35.88s`，client + worker 产物生成）。

## 6. 已知限制与剩余缺口

1. **#952 zone 级成本归因未全覆盖**：本批仅 MGID 请求 `source` 维度并映射为 `zoneId`；Taboola（`site_breakdown` 需另一次报表）、
   Outbrain（publisher/section 报表另端点）、Meta（需 `breakdowns=publisher_platform` 等）、TikTok（无 zone 概念）目前只到 campaign 级。
   成本账本/overlay 当前也只按内部 `campaignId` 聚合（zone 明细需后续 #952 的写集扩展）。
2. **Taboola 分页**：官方文档未声明 `page`/`page_size`；实现按 `recordCount` 探测并去重，若平台忽略分页参数则大账户只取首屏（≤maxRows），需真实凭据确认。
3. **Outbrain 嵌套分页**：`campaigns/periodic` 的每 campaign 每日明细受 `limit=500` 约束；窗口 >500 天时单 campaign 明细可能截断（未做嵌套分页），建议按 ≤365 天窗口同步。
4. **TikTok refresh token**：官方 SDK 示例只展示 `auth_code` 换 token；`{app_id, secret, refresh_token}` 刷新为同端点通行假设，需真实 App 验收。
5. **Meta 转换数**：best-effort（行内 `conversions`，否则按 `actions` 优先级 purchase→lead→complete_registration→add_to_cart→initiate_checkout 取首个 value）；
   成本账本只用 `spend`/`clicks`，不依赖转换数。
6. **余额能力**：5 个新适配器均仅 `cost`（不新增 `fetchBalance`）；现有 Trillion/PropellerAds 余额能力不变。
7. **真实凭据验收阻塞**：5 个平台均无可用生产凭据/广告账户，下列内容未验证——真实端点鉴权成功、字段名/数值与平台后台误差 <2%、
   真实分页行为、限流阈值、Taboola `campaign_day_breakdown` 行字段、MGID `day` 维度实际格式（若返回月内日号则回落窗口起始日）、
   TikTok `stat_time_day` / `conversion` 指标与刷新、Meta `fb_exchange_token` 刷新。需 owner 提供凭据后做只读拉取并对照平台后台。

## 7. 变更文件

- `src/modules/sources/connector/types.ts`、`normalize.ts`、`registry.ts`、`routes.ts`、`config-fields.ts`（新）
- `src/modules/sources/connector/adapters/`：`http.ts`、`date-range.ts`（新）+ `taboola.ts`、`outbrain.ts`、`mgid.ts`、`meta.ts`、`tiktok.ts`（新）
- `src/lib/credential-vault.ts`（`StoredCredentialPayload.refreshToken?`，向后兼容）
- `web/src/components/SourceConnectorFields.tsx`、`SourceCostConnectorPanel.tsx`、`SourceCampaignMapEditor.tsx`（新）
- `web/src/lib/source-campaign-map.test.ts`（新，campaignMap 往返/未映射告警纯函数测试）
- `web/src/locales/en-US.json`、`zh-CN.json`
- 测试：`adapters-contract.test.ts`（新）、`config-parse.test.ts`（新）、`cost-sync-report.e2e.test.ts`（追加 1 项）
