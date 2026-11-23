# 广告平台转化回传原生集成设计（FB CAPI / TikTok Events API）

> 差距编号 K1；目标：完整替代 Keitaro 的转化回传，向 Meta Conversions API 与 TikTok Events API 原生直送转化事件（Google 转化导入见 §7 范围边界）。
> 纯设计文档，不含业务代码改动。基线：`c7c28eb`（= origin/main），分支 `feat/k1-capi-plan`。

**事实标记约定**

- `[A]` Attested —— 已在本仓代码/官方文档原文中核实，附出处。
- `[M]` Memory —— 模型记忆，未经本仓代码或官方文档原文直接核实，仅供方向参考。
- `未验证` —— 查证不到或来源冲突，明确悬置，须实现期到官方参考页复验。

官方文档 URL 均为外部链接，关键字段名与哈希义务以页面原文为准（见 §2）。

---

## 1. 现状取证（本仓代码层）

### 1.1 已可复用的基建

| 基建 | 文件 | 现状要点（`[A]`） |
|---|---|---|
| 出站 S2S 引擎 | `src/lib/postback-outbound.ts` | `buildPostbackRequests`（campaign>source 优先级、`{status:mapping}`/`{revenue:2}` 等宏）；`sendPostbackRequests` 并发 fetch，仅重试 408/425/429/5xx 与网络错误，`redirect:"manual"` 不跟随，**不落响应体/原始错误**（防回传数据反向泄露） |
| 出站重试队列 | `src/lib/postback-outbox.ts` + `migrations/0032_postback_outbox.sql` | D1 表 `postback_outbox`，租约（lease_token/lease_expires_at）防重复消费，指数退避 `15s*2^attempts`（封顶 1h），`MAX_ATTEMPTS=8`，`MAX_DRAIN_ITEMS=25`；Cron 每分发一次（`src/cron.ts`），postback 路由与 conversions 列表还有机会式 drain |
| 转化写入口 | `src/routes/postback.ts` | `POST /api/postback`：`POSTBACK_KEY` 鉴权、按 IP 限流、`ct3.verify` 挽点击、`writePostbackConversion` 把「转化落库 + 出站 outbox 任务」放进**同一 D1 batch** 原子提交 |
| 出站版本化 | `src/lib/conversions.ts` `conversionOutboxStatement` | 每次更新 `outbound_version+1`，出站 `target_index = outbound_version*16 + idx`，`ON CONFLICT(conversion_id,target_index) DO NOTHING`——同 tid 全等重放 `changes=0` 不再外发；状态/金额更新产生**新**任务，天然区分「重试去重」与「语义更新」两个层次 |
| 审计日志 | `src/lib/admin-logs.ts` + `src/app.ts` | `admin_logs` 软指标表；`postbackResultsToLogs`+`batchInsertAdminLogs` 已把出站结果落痕（`url` 只存 `redactOutboundPostbackUrl` 后的 origin）；读端点已存在 `GET /api/admin/logs/s2s`（`/api/admin/logs` 挂在 `src/app.ts:107`） |
| 出站 URL 政策 | `src/lib/outbound-url.ts` | `isAllowedOutboundPostbackDestination` 是**通用安全**校验（仅 https、禁私网/内网域/凭证/非单播 IP），**不做 host 白名单** → `graph.facebook.com` 与 `business-api.tiktok.com` 天然放行，无需改白名单 |
| 点击上下文 | `src/lib/click-input.ts` / `click-context-store.ts` / `conversion-context.ts` | **点击时**已捕获最终用户 `ip` 与 `user_agent`（`values.ip`/`values.user_agent`），随 click context（DO）落库，转化后台再物化进 `conversion_click_context`（`network_json`/`client_json`/`sub_ids_json`） |
| 入参别名 | `shared/inbound-parameters.ts` | `INBOUND_PARAMETER_KEYS` 含 `external_id` + `sub_id_1..10`；别名支持任意安全参数名（`/^[A-Za-z0-9_.~-]{1,64}$/`），**fbclid/ttclid 今天就能通过别名机制接进来**（配 `external_id` 或某 sub_id） |
| 出站渠道宏 | `web/src/lib/outbound-macros.ts` | `OUTBOUND_CHANNELS` 已有 google/facebook/propellerads 的**出站点击链接**参数脚手架（`google: external_id={gclid}` 等），是链接层，不是 S2S 转化层，可作字段直觉参考 |
| 密钥模式 | `src/types.ts` / `wrangler.jsonc` | 既有 secret 全部走 Worker secret（`ADMIN_*`、`CLICK_TOKEN_SECRET*`、`POSTBACK_KEY`），由 `wrangler secret put` 注入，不落 D1、不落仓库 |

### 1.2 「存储未消费」自证（settings.ts）

- `src/lib/settings.ts:181-184`（`conversionTypeSchema`）原文：
  > `trackingSnippet: z.string().max(4000).default("").optional()`，注释「纯配置存储（app_settings JSON），不发请求；供运营在编辑器复制/粘贴，运行时未消费」。

  即：编辑器里已有的「Tracking 代码片段」是**只存不发**的配置区——它是本设计里「落地页脚本 / 像素 ID 存哪」最自然的落点之一，但目前 runtime 零消费 `[A]`。
- `app_settings` 的合法 key 只在 `SETTINGS_SCHEMAS`（`main/bots/system/privacy/postback/custom_metrics/conversion_types/geo_profiles/templates` 共 9 项，`src/lib/settings.ts:500-510`）。**没有 `integrations` 或 `api_config` key**——集成凭据/开关今天在 D1 设置里没有任何家 `[A]`。
- `api_config` 是 **sources 表**上的「Parameter 行」（JSON `[{name,value}]`），不是集成凭据；迁移注释写明「凭据引用（JSON 中的引用 id），不存明文 secret」（`migrations/0003_objects.sql:58`、`migrations/0020_int_ids.sql:125`）。docs/db-plan.md §3.8 同类口径「api_config 为引用 id，不存真 secret」`[A]`。

### 1.3 Integrations 页现状

- `web/src/pages/Integrations.tsx:5-48`：6 张**静态卡片**（google-ads / tiktok / facebook-cost / facebook-conversion / cloudflare / namecheap），各自 `Link` 到 `/integrations/:slug` 只读详情页。
- 页脚自认（`Integrations.tsx:84-87`）：「Account connection and cost/conversion sync are not implemented yet (F7, issue #8); each card opens a read-only detail page.」`[A]`

**结论**：出站引擎、重试队列、原子落库、审计日志、点击上下文、别名机制、密钥模式 7 项全部可复用；缺口只在三处——(a) 无 JSON+Bearer Auth 的出站原语，(b) 无「集成」配置/凭据家，(c) 无 fbclid/ttclid 的一等捕获与格式义务。

---

## 2. 官方规格查证

> 端点与必需字段全部来自官方文档原文或官方 SDK/GitHub，**不凭记忆**编端点。查证方式：官方页面原文抓取 + 官方 GitHub SDK。未能直达原文处标 `未验证`。

### 2.1 Meta Conversions API

**端点**（`[A]`，官方参数页 + Graph API 参考）：

```
POST https://graph.facebook.com/v{V}/{PIXEL_ID}/events
Authorization: Bearer {ACCESS_TOKEN}      # 也支持 ?access_token= 查询参数（推荐 Bearer）
Content-Type: application/json
```

- 版本：官方参数页当前以 `/parameters/v25.0` 版本化暴露（`developers.facebook.com/docs/marketing-api/conversions-api/parameters/v25.0`），据此 `v{V}` 当前稳定版取 `v25.0`。**精确当前生产版本号请实现期查 changelog 复验**（版本号滚动是常态）。
  - 出处：https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/

**服务器事件字段**（`[A]`，官方参数页列出）：`event_name` / `event_time` / `user_data` / `custom_data` / `event_source_url` / `event_id` / `action_source` / `referrer_url` / `data_processing_options` / `data_processing_options_country` / `data_processing_options_state` / `opt_out` / `customer_segmentation`。

**website 事件必需字段**（`[A]`，v25.0 参数页原文句）：
> Website events shared using the Conversions API require the `client_user_agent`, `action_source`, and `event_source_url` parameters, while non-web events require only `action_source`.

即 web 转化至少：`event_name`、`event_time`（Unix 秒）、`action_source`、`event_source_url`、`user_data.client_user_agent`；去重再要求 `event_id`。

**user_data 哈希义务**（`[A]`，官方 Customer Information Parameters 页原文）：
- **必须 SHA-256 哈希**：`em`(email)、`ph`(phone)、`fn`、`ln`、`ge`、`db`、`ct`、`st`、`zp`、`country`。
- **建议哈希**：`external_id`。
- **不哈希**：`client_ip_address`、`client_user_agent`、`fbc`、`fbp`、`subscription_id`、`fb_login_id`、`lead_id`、`anon_id`。
- 出处：https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/customer-information-parameters
- 归一化（trim/小写/去空白）的精确写法官方在「Hash Data」一节，本设计不逐字引用；**实现期到该页复验**（`未验证` 细节，方向为邮箱 trim+lowercase、电话保留数字）。

**fbclid 口径 → `fbc` 格式化**（`[A]`，官方 fbp-and-fbc 页原文）：

- `fbc` 值必须是 `version.subdomainIndex.creationTime.fbclid` 形式：
  - `version` 恒为 `fb`；
  - `subdomainIndex`：`com`=0、`example.com`=1、`www.example.com`=2；**服务端生成且未存 `_fbc` cookie 时固定用 `1`**；
  - `creationTime`：`_fbc` 落 cookie 的 UNIX 毫秒；若未存 cookie，用**首次观察到该 `fbclid` 的毫秒时间戳**；
  - `fbclid`：落地 URL `fbclid` 查询参数原值。
- 示例（官方原文）：`fb.1.1554763741205.IwAR2F4-dbP0l7Mn1IawQQGCINEz7PYXQvwjNwB_qa2ofrHyiLjcbCRxTDMgk`
- 「We recommend sending the fbc parameter with every event」；`fbp`（Browser ID，来自 `_fbp` cookie）形式 `fb.<idx>.<creationTime>.<random>`，同样不哈希。
- 出处：https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/fbp-and-fbc

**去重**（官方 canonical 页，未逐字抓取正文，标 `[M]` 半悬置）：浏览器 Pixel 与 CAPI 用 **`event_id`（须两边一致，且 `event_name` 一致）** 去重。出处：https://developers.facebook.com/docs/marketing-api/conversions-api/deduplicate-pixel-and-server-events/ —— 精确匹配键实现期到该页复验。

### 2.2 TikTok Events API

**端点**（v1.3 `[A]`，官方门户 + 官方 SDK/搜索汇总；v2.0 基础路径 `未验证`）：

```
POST https://business-api.tiktok.com/open_api/v1.3/event/track/
Access-Token: {ACCESS_TOKEN}        # header（官方 SDK 称 Access_Token，required）
Content-Type: application/json
```

- v1.3 路径与 `Access-Token` header、`Content-Type: application/json` 证据：官方门户 https://business-api.tiktok.com/portal 与官方 SDK `tiktok/tiktok-business-api-sdk` 的 `js_sdk/docs/MeasurementApi.md`（`/open_api/v1.3/...` 端点簇 + `Access_Token [required]`）。
- SDK 出处：https://github.com/tiktok/tiktok-business-api-sdk/blob/main/js_sdk/docs/MeasurementApi.md
- **v2.0 注意**：官方 `ads.tiktok.com/marketing_api` 文档（id `1739584855420929`）已展示 **v1.3 / v2.0** 版本选择；官方博客声明「consolidated endpoint（Web/App/Offline 统一）」推荐新集成使用 `/event/track/`。**v2.0 是否改变 base path（`/open_api/v2.0/...`）或仅语义合并，官方参考页未逐字抓到 → `未验证`，实现期以官方 Reference 为准**。
  - 出处：https://ads.tiktok.com/marketing_api/docs?id=1739584855420929 ；https://ads.tiktok.com/business/en/blog/events-api-consolidated-endpoint

**顶层与事件字段**（`[A]`=第三方多源一致 + 官方帮助中心佐证，个别标 `未验证`）：

- 顶层：`event_source`（web 用 `"web"`）、`event_source_id`（Pixel/measurement id）、`data` 数组（批量，含多事件）。
- `data[]` 每个元素：
  - `event`：标准事件名（如 `CompletePayment`/`Purchase`/`Lead`/`ViewContent`）`[A]`；
  - `event_time`：**Unix 秒（UTC）**——trackingplan 引官方参数文档「Unix time in UTC seconds」；Adobe Tags 扩展界面另写 ISO 8601 字符串，**来源冲突 → 实现期按官方 Reference 复验类型（`未验证` 二义）**；
  - `event_id`：唯一事件 id，Pixel+Events API 共发时必填（去重键，48h 窗口，首个到达者胜，官方帮助中心原文 `[A]`）；出处置于 §2.3；
  - `user`：`external_id`（**SHA-256 哈希**）、`email`/`phone`（归一化后哈希，`phone` 走 E.164）、`ttclid`（**原样、不哈希**，来自落地 URL `ttclid` 查询参数）、`ip`、`user_agent`、`ttp`（`_ttp` cookie 值）`[A/A/未验证]`；
  - `page`：`page.url`（web 事件必填）、`page.referrer`；
  - `properties`：`contents`、`currency`、`value`（金额事件建议）。
- 出处（第三方但对字段语义完全一致，且与官方「About Events API / Event Deduplication」一致）：
  - https://www.trackingplan.com/blog/tiktok-events-api
  - https://ads.tiktok.com/resources/help/article/events-api

### 2.3 去重窗口（官方帮助中心原文，`[A]`）

TikTok：Pixel 与 Events API 各自内部、以及 Pixel↔Events API 之间，**`event`(name) + `event_id` 相同、48 小时内**到达的事件，仅记录第一个（duplicate copies of the exact conversion）。
出处：https://ads.tiktok.com/resources/help/article/event-deduplication

**综合去重契约**（两平台交并）：我方用**确定性 `event_id`** 即可同时满足「重试去重」与「像素/服务端去重」；`event_id` 与 `event_name`（/`event`）绑定同一逻辑事件，状态变更必须换 `event_id`（见 §3.4）。

---

## 3. 设计

### 3.1 凭据存储 —— 选「Worker secret / 集成一个」，不用 D1 加密列

**结论：每个集成一个 Worker secret**（`FB_CAPI_ACCESS_TOKEN`、`TIKTOK_EVENTS_ACCESS_TOKEN`），Pixel/measurement id 等非机密配置放 D1 `app_settings` 新 key `integrations`。理由：

1. **D1 app_settings 是明文且会被回显**：设置 API 把整页 JSON 返回管理端浏览器（`src/routes/admin.ts` 的设置读通路）。Access Token 若进 D1，等于写明文、且每次打开设置页就回显到前端——违反「secret 不落 D1 settings」红线。
2. **加密列不解决钥匙在哪的问题**：D1 加密封需要一把 KEK，KEK 还是只能放 Worker secret（或外部 KMS）——绕一圈回来，安全强度不高于直接 secret，却多出密钥轮换/迁移/加解密代码。
3. **复用既有模式**：`ADMIN_*`/`POSTBACK_KEY` 已是 Worker secret（`src/types.ts:57-67`、`wrangler.jsonc`），轮换 `wrangler secret put` 零代码零迁移，Cloudflare 侧加密落盘、不进日志、不进 API 回显。
4. **回显面最小**：出站模块只在 fetch 头里用 token，`sendPostbackRequests` 现有语义就是「不落响应体、`url` 只存 origin」，天然不泄露 Authorization `[A]`。

**权衡（须记录）**：Worker secret 是「每 Worker 一份」，不支持「一个账号内多 Pixel 各自配 token」的多凭证树。K1 范围 = 每平台一个全局集成（单 Pixel），够用；未来要多 Pixel，再演进为「D1 加密列 + KEK 放 Worker secret」或换 per-pixel secret 命名（`FB_CAPI_ACCESS_TOKEN` → 命名派生），迁移路径在本文档 §6 风险 R7 登记。

**非机密配置**放 `integrations`（新建 `app_settings` key，zod schema）：

```
integrations: {
  facebook_capi: { enabled: false, pixelId: "", eventMap: {sale:"Purchase", lead:"Lead", registration:"CompleteRegistration"}, clidField: ""  /* 哪个别名槽位带 fbclid，见 §3.2 */ },
  tiktok:        { enabled: false, eventSourceId: "", eventMap: {...}, clidField: "" },
  google_import: { enabled: false }  /* 占位，本计划不实现，见 §7 */
}
```

`enabled` 默认 `false` = 每集成独立 kill switch（见 §3.6）。缺省留存 `pixelId`/`eventSourceId`/`clidField` 为空 → 即便误开也不缺目标地址可发（防半装配配置突然外发）。`eventMap` 是 `status → 平台事件名` 映射（运营可按 Conversion type 覆盖默认）。

### 3.2 事件映射表（ConversionRecord + 点击上下文 → 两平台 payload）

**来源句柄**（`[A]` 全部来自本仓代码）：

- `rec.*` = `src/lib/conversions.ts` `ConversionRecord`（conversionId/clickId/campaignId/offerId/sourceId/revenue/payout/cost/currency/status/createdAt）。
- 点击上下文 = `conversion_click_context`（`network_json`/`client_json`/`sub_ids_json`），由 `drainConversionContexts` 从 DO 物化；含**最终用户** `ip`（network）、`user_agent`（client）、sub_ids。**关键正确性事实**：`POST /api/postback` 的入站 IP/UA 是**联盟/上游服务器**的，不是最终用户的——所以 `client_user_agent`（Meta website 事件必需）**只能**取自点击上下文，不得取入站 postback 的 UA `[A]`。
- `external_id` 是 `INBOUND_PARAMETER_KEYS` 一等字段；`fbclid`/`ttclid` 通过别名落到 `external_id` 或某 `sub_id_N`（今日即配置可行，无需代码 `[A]`）。

#### Meta `data[]` 映射

| 目标字段 | 值来源 | 义务 |
|---|---|---|
| `event_name` | `status → eventMap[sale=Purchase...]`（settings） | 无；`rejected/trash` 不发 |
| `event_time` | `rec.createdAt`（ISO）→ Unix 秒整数 | 无 |
| `action_source` | 常量 `"website"` | 无 |
| `event_source_url` | `env.TRACKER_ORIGIN`（或落地/offer url） | 无 |
| `event_id` | 派生（§3.4） | 无 |
| `user_data.client_ip_address` | 点击上下文 `network.ip` | **不哈希** |
| `user_data.client_user_agent` | 点击上下文 `client.userAgent` | **不哈希**（website 必需） |
| `user_data.external_id` | 点击 `external_id` | **建议 SHA256** |
| `user_data.fbc` | `fbclid` → `fb.1.<firstObservedMs>.<fbclid>` | **不哈希**；http://…（§2.1 格式化） |
| `user_data.fbp` | `_fbp` cookie（若采集） | 不哈希，可选 |
| `user_data.em/ph/fn/…` | 本仓今日**无**邮箱/电话捕获 | 首版不送（留空），见 §5 风险 R5 |
| `custom_data.currency` | `rec.currency` | 无 |
| `custom_data.value` | `rec.revenue` | 无 |
| `custom_data.content_name/ids` | `rec.offerId` 等（可选） | 无 |

`revenue/payout` 语义：发平台用 `value`=revenue（营收归因口径）；`payout`/`cost` 是结算/成本，不属于平台事件，不发。

#### TikTok `data[]` 映射

| 目标字段 | 值来源 | 义务 |
|---|---|---|
| `event` | `status → eventMap`（TikTok 名如 `CompletePayment`/`Purchase`/`Lead`） | 无；`rejected/trash` 不发 |
| `event_time` | `rec.createdAt` → Unix 秒 | 类型二义，实现期复验（§2.2） |
| `event_id` | 派生（§3.4） | 无 |
| `user.external_id` | 点击 `external_id` | **SHA256** |
| `user.ttclid` | 点击上下文（`ttclid` 别名槽） | **原样、不哈希** |
| `user.ip` | 点击上下文 `network.ip` | 无 |
| `user.user_agent` | 点击上下文 `client.userAgent` | 无 |
| `user.ttp` | `_ttp` cookie（若采集） | 无，可选 |
| `user.email/phone` | 今日无捕获 | 首版不送（R5） |
| `page.url` | `env.TRACKER_ORIGIN`/落地 url | web 必填 |
| `properties.value/currency/contents` | `rec.revenue`/`rec.currency`/`[offerId]` | 无 |

**fbclid/ttclid 一等捕获（本设计新增的最小数据要求）**：落地 URL 里的 `fbclid`/`ttclid` 需在点击时捕获并进点击上下文，且**必须在 X 天内可用**（转化可能延迟）。当前两条路：
1. **别名落地（M1 即用，零新列）**：运营在 source/campaign 别名里把 `fbclid`→`external_id`（单渠道）或 `fbclid`/`ttclid`→两个 `sub_id_N`；`integrations.clidField` 配「哪个槽位是 fbclid/ttclid」。缺点：opaque、易配错、单渠道限制。
2. **一等列（M2 可选）**：扩 `INBOUND_PARAMETER_KEYS` 加 `fbclid`/`ttclid`（同 `external_id` 一等位），零配置、显式。需要动 `shared/inbound-parameters.ts` + 别名 schema + AE 落点；作为 M2 增强项。
`_fbp`/`_ttp` 是**落地页 Cookie**（客户域、由 Meta/TikTok Pixel JS 种下）——本仓今日在落地页不跑任何脚本（`trackingSnippet` 只存不发，§1.2）。因此首版 **fbc（URL fbclid 派生）与 ttclid 必能送，fbp/ttp 依赖后续落地页脚本，首版留空**。

### 3.3 出站原语与 outbox 复用

**出站原语**：`sendPostbackRequests` 现在硬编码 `Content-Type: application/x-www-form-urlencoded` 且不支持自定义 header（除 `Idempotency-Key`）`[A]`。做**向后兼容**扩展：

- `PostbackRequest` 增可选 `contentType?: "application/json" | "application/x-www-form-urlencoded"`、`headers?: Record<string,string>`。默认值保持现行为（form），现有调用零改。
- JSON body：CAPI/TikTok 的 `data[]` 直接 JSON 序列化进 `body`；fetch 带 `Authorization: Bearer`/`Access-Token` 头。**token 只在运行时注入，不落库、不进 `body`、不进日志。**

**outbox 复用（新表，不掰 postback_outbox 的 CHECK）**：`postback_outbox.entity_type` 有 `CHECK (IN ('campaign_id','source_id','network_id'))` `[A]`；SQLite 改既有 CHECK 需表重建，与本仓「expand-only 迁移守卫」冲突。故**新建表**：

```
integration_outbox (
  id INTEGER PK AUTOINCREMENT,
  conversion_id TEXT NOT NULL,
  integration TEXT NOT NULL CHECK (integration IN ('facebook_capi','tiktok')),
  version INTEGER NOT NULL DEFAULT 0,          -- 复刻 outbound_version 语义
  event_id TEXT NOT NULL,                      -- 确定性去重键
  body_json TEXT NOT NULL,                     -- 完整 JSON payload（含已哈希 user_data、已格式化 fbc）
  auth_ref TEXT NOT NULL CHECK (auth_ref IN ('FB_CAPI_ACCESS_TOKEN','TIKTOK_EVENTS_ACCESS_TOKEN')),
  endpoint TEXT NOT NULL,                       -- https://graph.facebook.com/... / business-api.tiktok.com/...
  state/attempts/available_at/lease_token/lease_expires_at/last_status/last_error/delivered_at/created_at/updated_at 同 postback_outbox,
  UNIQUE (integration, conversion_id, version_id)
)
```

- **入队时机**：`writePostbackConversion` 同一 D1 batch 里追加「buildIntegrationOutboxStatements」——与转化落库同一原子提交，失败整批回滚（继承现模式）。
- **入队时物化 payload**：在 postback 请求里同步读点击上下文（`readClickContext` 直读 DO，或 `conversion_click_context`）把 `ip/ua/external_id/clid` **烘进 `body_json`**（denormalize），drain 时无需再解析上下文——解决「转化后台上下文解析是异步 job、可能尚未就绪」的时序缺口 `[A]`。上下文未就绪的策略：`client_user_agent` 是 Meta website 事件必需 → **缺上下文则该条先 `pending` 挂起**（复用 backoff），待 `drainConversionContexts` 就绪后重试；不可无 UA 硬发伪造值。
- **drain**：抽一个 `drainIntegrationOutbox`（租约/退避/MAX_ATTEMPTS=8 语义与 `postback-outbox.ts` 一致，可抽公共 drainer 或平行实现一份），Cron 每分钟与 `postback` 机会式 drain 各加一次调用；请求走扩展后的 `sendPostbackRequests`。
- **admin_logs 落痕**：复用 `postbackResultsToLogs`，`action` 建议加 `outbound_integration_fetch`（或沿用 `outbound_fetch` + metadata 记 `integration`），读端点沿用 `GET /api/admin/logs/s2s`。

### 3.4 幂等去重（event_id 生成规则 × conversion_id 幂等的关系）

- **conversion_id 幂等**（已存在 `[A]`）：conversions 唯一键 + outbox `ON CONFLICT DO NOTHING`；**全等重放 `changes=0` → 不产生任何新出站任务**。这是「同一笔转化重复上报不重复外发」的第一道闸。
- **event_id 生成**（新增，确定性）：

  ```
  event_id = hex( sha256( `${integration}:${conversion_id}:${normalized_status}` ) )   // 64 hex
  ```

  - **同一（conversion,status）重试** → 同 `event_id` → Meta/TikTok 各自 48h 去重窗口内二次投递被平台去重（重试安全）。
  - **状态迁移**（sale→rejected）→ `status` 变 → 新 `event_id` → 视为新的平台事件（正确语义：rejected 不是 Purchase 的重试）。
  - 与 outbox `(integration, conversion_id, version_id)` 唯一键对齐：`version_id`=该转化第几次外发版本（与 `outbound_version` 同源），保证 status 更新产生**新行**而非覆盖旧行；`event_id` 由行内容决定、行由版本唯一，两层不打架。
- **两个去重层次共存**：D1 内幂等靠 `conversion_id` + outbox 唯一键（防我方重复发）；平台侧去重靠 `event_id`+`event_name`（防盗猎/重试/像素双端）。`Idempotency-Key`（现出站已有 `conversion_id:target_index`）对 Meta/TikTok 不生效，保留给通用 POST 语义，不作为 CAPI 去重依赖。

### 3.5 每集成独立 kill switch 与失败可见性

- **kill switch**：`integrations.{name}.enabled`（默认 `false`）。**在两处都判**：入队前（不产生任务）+ drain 发送前（已入队但后来关闭的，不再外发，置 `failed`/`cancelled` 或挂起）。关闭 = 运行时开关，无需 deploy。
- **token 缺失即禁**：`enabled=true` 但对应 Worker secret 未设（`env.FB_CAPI_ACCESS_TOKEN` 空）→ 视同关闭并落一条 admin_logs 告警，防止「自以为在送其实 401」。
- **失败可见性**：
  1. `admin_logs`（category=postback，action 带 integration 标记）——沿用现读端点 / 管理端日志页；
  2. `integration_outbox` 的 `failed` 行可数（队列积压 / 失败分布）；
  3. Integrations 详情页新增「最近 N 条结果 + 失败原因」面板（读 admin_logs）；
  4. Workers 结构化日志 `console.warn({event:"integration_send_failed", integration, ...})` —— **绝不 log Authorization、body_json、user_data**（PII 与 token 双重红线）。

---

## 4. 里程碑与验收（≤3）

> 验收口径：mock 端点单测（undici `MockAgent` / 现测试栈的 fetch mock）+ e2e 桩（不发真实平台）。发布仍走 AGENTS.md 门禁（PR/preflight/ops 入口），本计划不含合并/部署。

### M1 —— 出站原语扩展 + 映射/哈希/凭据骨架（不产生真实外发）

- 交付：`PostbackRequest` 扩 contentType/headers（默认现行为）；`src/lib/capi-mapper.ts`（ConversionRecord+点击上下文→两平台 payload 的纯函数，含 SHA256 哈希、fbc 格式化、event_id 派生）；`integrations` settings schema（enabled 默认 false + eventMap + clidField）；Env 增两个 secret 类型位。
- 验收（mock）：
  1. `capi-mapper` 纯函数单测：`event_time` Unix 秒、`external_id`/邮箱归一化后 SHA256 hex、`fbclid→fb.1.<ms>.<fbclid>` 格式化、`event_id` 确定性（同输入重复、状态不同则不同）、Meta website 事件必含 `client_user_agent/action_source/event_source_url`、TikTok `user.ttclid` 原样、`rejected` 状态产出空 payload。
  2. `sendPostbackRequests` 扩展回归：默认 contentType 仍是 form；JSON+`Authorization` 头时 mock 收到 Bearer 头与正确 JSON body，resp 体不落 admin_logs。
  3. kill switch 单测：`enabled=false` → 零任务；token 缺失 → 零发送 + 一条 admin_logs。
  4. 既有 postback/outbox 测试全绿（回归，无行为漂移）。
- 回滚：纯新增文件 + 默认关闭开关；revert 提交即可，无数据面迁移。

### M2 —— integration_outbox 集成 + mock 端到端 + 管理端可见性

- 交付：`migrations/NNNN_integration_outbox.sql`（expand-only 新表）；`src/lib/integration-outbox.ts`（租约/退避 drain）；postback 入队钩子（同一 D1 batch）+ cron/机会式 drain 调用；Integrations 详情页（读回 admin_logs 最近 N 条 + outbox 失败计数）。
- 验收（mock + e2e 桩）：
  1. 单测：转化落库 → 同一 batch 生成 `integration_outbox` 行（body_json 已烘 ip/ua）；drain 成功 2xx→delivered、5xx→退避 pending、达 MAX_ATTEMPTS→failed；租约过期可被重认领；`entity` 重复 `event_id` 平台二次投递（mock 记账）不再计。
  2. 单测：写入失败（D1 不可用）→ 502 整批回滚，outbox 无行（继承现 502 语义）。
  3. e2e 桩：页面级——启用 Meta 集成（mock 端点）→ 模拟 postback → 详情页显示发送成功/失败原因；关闭 kill switch → 不再外发。
  4. 无真实平台请求（mock 全拦截）。
- 回滚：新表新文件，删除表 + revert 即回滚；未动 postback_outbox 与转化热路径语义。

### M3 —— 生产发布批 + 测试事件冒烟 + 回滚演练

- 交付：发布经由 `ops/run.mjs deploy prod --yes`（继承门禁）；配置走 `wrangler secret put`（FB/TikTok token + Pixel id 配置）。冒烟用**测试事件**：Meta `test_event_code`（Events Manager Test Events 标签页核对）/ TikTok `test_event_code`（Test Events 视图核对），不投会计入真实广告账户。
- 验收：
  1. 生产 health/版本最小只读核验通过（沿用 runbook 口径，不伪称跑全业务矩阵）。
  2. 测试事件在 FB Test Events 与 TikTok Test Events 视图可见、字段正确、去重后单事件单计数。
  3. kill switch 关闭→生产 10 分钟内停止外发（可从 admin_logs 时戳证明）。
  4. 回滚演练：`--yes` 回滚到上一版本 + kill switch 组合演练，录 runbook 证据（命令+退出码）。
- 回滚：kill switch（秒级）+ `wrangler secret delete`/token 轮换（泄露场景）+ 代码回滚（旧版本不读新表，安全）。

---

## 5. 粗略工作量（文件/模块级）

| 里程碑 | 文件/模块 | 估时 |
|---|---|---|
| M1 | `src/lib/capi-mapper.ts`（新：纯函数映射/哈希/event_id/fbc）、`src/lib/postback-outbound.ts`（PostbackRequest 扩展 + contentType/headers）、`src/lib/settings.ts`（`integrations` schema）、`src/types.ts`（Env 2 个 secret 类型位）、`src/lib/capi-mapper.test.ts` | 1.0–1.5 人日 |
| M2 | `migrations/NNNN_integration_outbox.sql`（新表）、`src/lib/integration-outbox.ts`（drain）、`src/lib/conversions.ts`（入队语句）、`src/routes/postback.ts`（入队钩子）、`src/cron.ts`（drain 调用）、`src/routes/integrations.ts`（读回 API，或复用 admin/logs）、`web/src/pages/`（Integrations 详情页）、对应 .test.ts + e2e 桩 | 2.0–3.0 人日 |
| M3 | 发布配置（wrangler secret / 本地 .dev.vars 占位）、runbook 增补（token 轮换/回滚）、测试事件冒烟脚本/清单 | 0.5–1.0 人日 |

合计 ≈ 3.5–5.5 人日（不含真实平台联调的等待与审批）。

## 6. 风险清单

- **R1 TikTok v2.0 base path 与 event_time 类型二义**（`未验证`）：v2.0 是否改 `/open_api/v2.0/...`、`event_time` 是 Unix 秒还是 ISO 串，来源冲突 → M1 实现前先到官方 Reference 复验，写死常量前取证。
- **R2 Meta 当前生产版本号滚动**：文档页现为 `v25.0`；实现期查 changelog，版本落后会导致 400/`(#4)` app not active。
- **R3 最终用户身份取错（数据正确性，P0 级）**：入站 postback 的 IP/UA 是**联盟服务器**的不是用户的；`client_user_agent`（Meta 必需）必须来自点击上下文，且上下文异步解析可能未就绪 → 缺上下文时挂起不硬发（§3.3）。
- **R4 PII 哈希义务与 token 泄露**：email/phone 必须哈希、`fbclid` 必须格式化、token 只进 header；任何把 body/admin_logs 落 PII 或 token 的实现都是红色缺陷（继承「不落响应体、url 只存 origin」纪律）。
- **R5 首版无邮箱/电话**：本仓无 CRM 字段捕获，CAPI 匹配率受限（只能靠 external_id/fbc/clid/ip/ua）→ 文档明示限制，后续接 CRM/表单字段再补。
- **R6 kill switch 与半装配**：所有 `enabled` 默认 false + `pixelId/eventSourceId/clidField` 缺省即不发；token 缺失视同关闭。
- **R7 单 Worker 单 Pixel**：secret 模式不支持多 Pixel 多 token；多账号场景需加密列+KEK 或 per-pixel secret 命名，见 §3.1 权衡，登记未做。
- **R8 outbox 吞吐**：Cron 每分钟 25 条/批（沿用现常量）；大流量转化延迟可能排队 > 退避窗口，首版按「正确性优先、可降延迟为 M 后优化」记。
- **R9 状态→事件名映射维护**：`eventMap` 由运营维护，误配会发错事件名（不影响数据正确性但污染报表）→ 详情页展示当前映射 + 空/非法映射不发送。

## 7. 范围边界（Google 转化导入等）

- 本计划**只**覆盖 Meta CAPI 与 TikTok Events API 两个 S2S 转化回传。Google 转化导入（Google Ads Offline Conversion / Enhanced Conversions）是 K1 的第三块，端点/字段/哈希义务不同（`gclid`/`wbraid`/`gbraid`、`conversionAction` 等），**另起计划**，不在本文映射表内；`integrations.google_import` 仅留 `enabled:false` 占位。
- 本计划不触碰成本同步（Facebook cost pull / TikTok cost API）、落地页脚本（`trackingSnippet` 的运行时激活留作 `_fbp`/`_ttp` 采集的后续前置）、以及任何报表口径。