# 全链路可观测性、统一身份与全渠道归因埋点规范（SSOT · v1）

> **日期**：2026-12-12（Asia/Shanghai）
> **状态**：**已生效（Phase 1B 同步实装）**
> **适用范围**：`keitaro-benchmark-cf`（Tracker） × `cloudflare-agent-feishu`（编排与飞书） × `dongtaiworkers-emdash` / `liveandletsfly-emdash` / `shopathouse-emdash`（EmDash 内容平面）
> **上位架构**：[`2026-12-12-tracker-v2-strangler-architecture.md`](2026-12-12-tracker-v2-strangler-architecture.md) · [`2026-12-12-phase1-cross-plane-wiring.md`](../plans/2026-12-12-phase1-cross-plane-wiring.md)

---

## 1. 全链路可追溯主轴（四大正交 ID，绝不混用）

为了实现“任意一条飞书指令、任意一次 AI 建议、任意一笔联盟佣金或任意一次慢 302 都能在 30 秒内追到全链路根因”，三平面严格区分四类正交标识符：

| 标识 | 格式 / 生成源 | 生命周期 | 唯一职责 | 严禁误用 |
|---|---|---|---|---|
| **`click_id`** | 统一 30 字符两段式 `<stable10hex>.<time9b36><rand10b36>`（`shared/click-id.ts` `newUnifiedClickId`），兼容历史 UUID / Crockford26 / ct3 | 点击 → LP → CTA → 联盟 Postback → CAPI → 续费/退款 | **唯一商业交易归因主键**；内外部全程同一串；前半段 `stable` 为 `request.cf` 稳定网络信号摘要（ASN/country/tz/colo/TLS/JA3/JA4），用于反作弊聚类 | 不作长期访客身份；不塞入 PII/IP/UA 明文 |
| **`session_id`** | `sid_<b36ts>_<rand>`（EmDash 站点匿名会话） | 单次或短期站内浏览会话 | 聚合 EmDash 站内 Pageview、滚动、图片曝光（`media_view`）、多卡 CTA 点击漏斗 | 不直接替代 `click_id` 发给联盟结算 |
| **`fp_hash`** | `h1:<32hex>`（单向截断 HMAC/SHA-256 摘要，客户端/边缘非可逆计算） | 按隐私策略与同意状态短期留存 | **硬件/浏览器环境去标识指纹摘要**：用于 Bot 集群识别、无 Cookie 跨页辅助防刷与异常流量打标 | **绝不存原始硬件特征明文（Canvas/Audio/WebGL 原串）**；拒绝同意或 GPC 生效时不采集；不取代 `click_id` |
| **`traceparent` / `agent_run_id` / `revision_id`** | W3C `00-<32hex traceId>-<16hex spanId>-<2hex flags>` + `X-Actor-Trace: <role>:<bot>:<agentRunId>` + UUID `revision_id` | 跨 Service Binding / AI Gateway / Workflow / D1 审计表 | **运维、性能与 AI 决策全链路串联键**：串联 飞书消息 → AI Gateway 日志 → Workers Traces → Tracker `entity_revisions` → 外部媒体回读 | 不把 `traceparent` 或 `X-Actor-Trace` 当作鉴权或资金授权凭据 |

---

## 2. Cloudflare 全模块可观测性最佳实践配置清单

依据 Cloudflare Workers Observability 与 AI Gateway 官方规范，三平面统一以下落盘与采样标准：

### 2.1 Workers Logs & Traces（`wrangler.jsonc` / `wrangler.toml`）
- **结构化 JSON 日志**：所有关键节点输出单行 JSON（含 `event`, `route`, `status`, `traceId`, `totalMs`, `stages`），禁止拼接自由文本；**强制开启 `redact_query_string: true`**，永不打印 `Authorization`、`token`、`key`、完整 Postback 原文或原始 PII。
- **采样分层（成本与排障平衡）**：
  - `observability.logs`：`enabled: true`, `invocation_logs: true`, `persist: true`；低流量试点期 `head_sampling_rate: 1`，放量后按流量曲线降至 `0.1–0.2`，慢请求/错误通过应用层结构化日志必打。
  - `observability.traces`：`enabled: true`, `persist: true`；高流量热路径（Tracker `/c/*`）保持 `head_sampling_rate: 0.01–0.05`，控制面/编排面（Agent Hub）可设 `0.2–1.0`。
  - `observability.issues`：`enabled: true`（聚合未捕获异常回归）。
- **跨 Worker W3C Trace 传播**：
  - Agent Hub（`src/observability/tracing.js` + `src/clients/keitaro.js`）与 EmDash（`go-endpoint.ts`）经 Service Binding 调用 Tracker 时，统一透传合法 `traceparent` 头（若上游未带则保持透明或由运行时注入）及 `X-Correlation-Id`；
  - Tracker `/api/v1/*` 从请求提取 `traceId`（解析 `traceparent` 第 2 段 32-hex），写入 `v1_api_telemetry` 事件与响应头 `X-Trace-Id`，与 `Server-Timing` 一并回传。

### 2.2 AI Gateway Custom Metadata（严格对齐平台硬限）
- **平台硬约束**：
  1. 单次请求 `cf-aig-metadata` **最多 5 个扁平键**；
  2. 值类型仅限 `string | number | boolean`（**禁止嵌套对象或数组**）；
  3. **禁止发送 `cf.` 开头保留键**（Cloudflare Access 会注入 `cf.user_id` 并可能挤掉第 5 个自定义键，因此建议固定用 **4 个高价值键** 留出 1 槽余量！）；
  4. **隐私默认**：全量出站默认 `'cf-aig-collect-log': 'true'` + **`'cf-aig-collect-log-payload': 'false'`**（留模型、路由、token 用量、费用、耗时与自定义元数据，不持久化原始 Prompt/响应正文；仅显式 `CF_AIG_COLLECT_PAYLOAD=true` 调试时开启）。
- **全平台统一 4 键标准（SSOT）**：
  - `role`：发起角色（如 `media_buyer` / `ceo` / `operations_manager`）
  - `task`：任务类型（如 `think` / `copy_brief` / `roi_diagnose` / `image_gen`）
  - `run_id`：本次 `agentRunId` / Workflow 实例 ID（与 Tracker `entity_revisions.actor_trace` 直接关联）
  - `app`：来源应用/站点（如 `cf-agent-hub` / `emdash-dt`）

### 2.3 Analytics Engine / D1 / DO / KV / Queues 观测红线
- **Analytics Engine (`CLICK_AE` / `CACHE_AE` / `RUM_AE`)**：严守**单索引（≤96 B）**与 **14 KiB 软预算 / 16 KiB 硬上限**；所有聚合查询披露 `_sample_interval` 加权语义，绝不拿 AE 替代 D1 做财务结算。
- **Workers 额度与性能硬指标（用户红线）**：
  - 客户端 302 首跳 **`P95 < 150ms`**（挑战 `120ms`）；
  - 路由/容量热路径缓存命中率 **`> 98%`**（`CACHE_AE` 分层披露 `memo/cache/kv/d1`）；
  - 除去后台管理请求外，点击链路 Cloudflare Workers 账单请求消耗 **`≤ 2 req/click`**（Edge Worker `fetch` 1 次 + 至多 1 次 DO 合并异步/硬限额调用；0 同步 D1 读、0 同步 AE SQL）。

---

## 3. 全渠道来源识别与转化归因矩阵（自然 / 搜索 / 付费）

无论是广告直打 Tracker `/c/*`，还是访客经 Google/Bing/社媒/直接输入进入 EmDash 内容站再点 `/go` 出站，均由同一纯函数分类器（`src/lib/traffic-channel.ts`）按**确定性优先级**识别渠道，避免两套口径打架：

| 优先级 | 识别信号（确定性规则） | 归类 `channel` | `sourceId` 默认值 | 归因与成本口径 |
|---:|---|---|---|---|
| **1** | 显式付费点击令牌（`gclid` / `gbraid` / `wbraid` / `msclkid`）或 `utm_medium ∈ {cpc, ppc, paidsearch, sem}` | `paid_search` | 对应付费渠道 ID 或 `paid_search` | 必归属付费广告花费账本；支持并行追踪（Parallel Tracking） |
| **2** | 显式社媒广告令牌（`fbclid` / `ttclid` / `li_fat_id`）或 `utm_medium ∈ {paid_social, paidsocial, social_ads}` | `paid_social` | 对应渠道 ID 或 `paid_social` | 付费账本 + CAPI 回传（校验同意与 `fbc`/`fbp`/`ttclid`） |
| **3** | Push/Native/Pop 付费流量（经 Tracker 付费 Campaign `/c/:alias` 进入，或 `utm_medium ∈ {push, native, pop, display, cpm, banner, paid}`） | `paid_push_native` | 对应 Source ID（如 PropellerAds） | 付费账本 + `(platform, accountId, externalCampaignId, zoneId)` 强绑定 |
| **4** | `utm_medium ∈ {email, newsletter}` | `email` | `emdash_email` | 非付费自有渠道，成本 = 0 |
| **5** | Referrer 域名命中主流搜索引擎白名单（Google / Bing / Yahoo / DuckDuckGo / Baidu / Yandex / Sogou / Brave / Ecosia / Perplexity / ChatGPT Search）且无付费标记 | `organic_search` | `emdash_organic_search` | 自然搜索 SEO 流量，额外记录 `searchEngine`（如 `google` / `bing` / `perplexity`） |
| **6** | Referrer 域名命中社媒/社区白名单（Reddit / X / Twitter / Facebook / Instagram / TikTok / YouTube / LinkedIn / Pinterest / Quora / Zhihu / Xiaohongshu / Bilibili）且无付费标记 | `organic_social` | `emdash_organic_social` | 自然社媒流量，记录来源域 |
| **7** | 非同源外部 Referrer（且非搜索/社媒） | `referral` | `emdash_referral` | 外部引荐流量 |
| **8** | 无 Referrer 或站内跳转且无外部来源标记 | `direct` | `emdash_direct` | 直接访问 / 书签流量 |

---

## 4. EmDash 内容站 × 着陆页 × 指纹 × Click ID 协同埋点契约

1. **页面浏览层（EmDash 边缘 100% 公共缓存，零性能损耗）**：
   - `AffTrackingScript.astro`（`tracking.js`）在客户端完成：
     - 读取或初始化匿名 `session_id`（`aff_sid`）；
     - 首次入站时提取并锁定着陆页归因上下文（`utm_*`、`gclid`/`fbclid`/`ttclid`/`msclkid`、首次外部 `referrer`、`ab_exp`/`ab_arm`），存入 30 天首次/会话存储；
     - 在用户同意且未触发 GPC/DNT 拒收时，计算不可逆截断硬件/环境摘要 `fp_hash`（格式 `h1:<32hex>`，仅在站内反作弊与出站桥接使用，绝不外发给联盟 URL）；
     - `pageview` 与 `media_view` 异步走 `sendBeacon('/api/aff-event')`，不阻塞渲染与交互（守住 CWV `LCP ≤ 2.5s`、`INP ≤ 200ms`）。
2. **出站转化桥接层（EmDash `/go` → Tracker `POST /api/v1/events/emdash-go`）**：
   - 用户点击 CTA 跳转 `/go?offer_id=...&placement=...&session_id=...&fp_hash=...&ab_exp=...&ab_arm=...&utm_source=...&utm_medium=...&gclid=...`；
   - EmDash `/go` 经 `env.TRACKER` Service Binding（携带 `emdash:bridge` Key + `traceparent`）请求 Tracker：
     - **付费转入场景**（已带合法统一 `click_id`）：Tracker 原样保留该 `click_id`，避免重复造点击与二次计费；
     - **自然/搜索/直访场景**（无入站 `click_id`）：Tracker 用 `newUnifiedClickId(stableNetworkSignals(request.cf))` 签发统一两段式 30 字符 `click_id`，自动经 `classifyTrafficChannel` 标定 `organic_search` / `organic_social` / `referral` / `direct` 与 `searchEngine`，写入最小 DO 归因 + `CLICK_AE`（`sub_id_1..3` 保留业务子槽，`sub_id_4=ab_exp`，`sub_id_5=ab_arm`，`context` 携带 `channel`/`searchEngine`/`sessionId`/`fpHash`）；
   - EmDash 返回 `302 Location: <redirectUrl>` + `Cache-Control: private, no-store, max-age=0` + `Vary: Cookie, Accept-Encoding` + `Server-Timing`，零双账、零串号、失败自动回退本地跳转。
3. **联盟回传与利润对账闭环**：
   - 联盟 Postback 携带同一 30 字符 `click_id` 回到 Tracker `/api/postback`，Tracker 经 `CLICK_CONTEXT_DO`（7–90 天）+ `conversion_attribution`（长期续费兜底）精准定位到原 `campaignId` / `offerId` / `landingId`（EmDash 文章 ID） / `sourceId`（付费来源或 `emdash_organic_search` 等），实现**付费投放利润与自然 SEO/内容站收益在同一本账里分渠道核算、互不污染**。

---

## 5. 全站共享加密访客历史 Cookie 协议（`__trk_vh` · 302 0-DO 快速判重与三平面共享）

为满足**除去后台请求外 `≤ 2 req/click`** 与 **302 首跳 `P95 < 150ms`**，同时让追踪端（Tracker）、内容端（EmDash）与编排端（Agent Hub）都能在边缘零 I/O 解码访客近期访问过的 Campaign / Offer / Landing 轨迹，定义全站统一的加密第一方 Cookie 协议：

### 5.1 协议格式与密码学契约（SSOT：`shared/visitor-history-cookie.ts`）
- **Cookie 名称**：`__trk_vh`
- **编码格式**：`vh1.<16字符base64url IV>.<base64url密文+16B GCM Tag>`（总长硬上限 `≤ 1024 B`，5 条记录实测 `~240–360 B`，远低于 RFC 6265 4096 B 限制）。
- **加密算法**：WebCrypto **HKDF-SHA256**（salt=`"trk-vh-salt-v1"`, info=`"trk-vh-aes-gcm-v1"`）派生 **AES-256-GCM** 密钥，随机 12 字节 IV，128-bit 认证标签，**AAD 绑定 `"trk-vh:v1:" + domainScope`**（防跨环境/跨根域重放）。
- **密钥轮换**：支持 `VISITOR_COOKIE_SECRET`（当前写+读）与 `VISITOR_COOKIE_SECRET_PREVIOUS`（仅读回退），双密钥零停机轮换；密钥仅存 Cloudflare Worker Secrets，三平面共享同值。
- **明文载荷（严格零 PII / 零 IP / 零 UA）**：
  ```json
  {
    "v": 1,
    "vid": "<16hex匿名访客ID>",
    "h": [
      ["<campaignId>", "<offerId>", "<landingId>", 1765520000]
    ]
  }
  ```
  - 最多保留最近 **5 条**（`MAX_HISTORY_ENTRIES = 5`），按 `(campaignId, offerId, landingId)` 做 LRU 更新时间戳并置顶，超过 5 条淘汰最旧；单个 ID 字段限 `≤ 64` 可打印 ASCII，避免 Cookie 膨胀。

### 5.2 同根域共享与跨根域边界
- **同可注册父域共享**：对同一父域下的子域（如 `p.isuyee.com`、`em.isuyee.com`、`diy.isuyee.com`、`t3.isuyee.com`、`top.isuyee.com`），通过 `resolveSharedCookieDomain(hostname, sharedRoots)` 统一输出：
  `__trk_vh=vh1.<...>; Domain=.isuyee.com; Path=/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax`
  使追踪端与内容端 100% 读写同一套全站 Cookie。
- **跨不同根域（eTLD+1）边界**：`diy.suyee.org`、`p.isenmy.com`、`liveandletsfly.info` 受浏览器同源模型限制不可共享 `.isuyee.com` Cookie，它们使用**同一套 `vh1` 加解密协议与字段契约**在各自根域签发独立 Cookie；跨根域跳转时仅通过签名出站参数传递单次上下文。

### 5.3 302 快速去重、公共缓存隔离与隐私红线
1. **302 快速判重省 DO 额度**：`hasRecentVisit(state, { campaignId, offerId, landingId, ttlSeconds, nowSec })` 在边缘 `< 0.5ms` 完成判断——若 Cookie 已证明该访客在窗口内访问过同一目标，可直接判定为非唯一（0 DO 调用）；仅在 Cookie 缺失/过期/首次访问时按策略回落服务端 `UniqueShard` DO，**财务计数与硬 Cap 永远不依赖可被客户端清除的 Cookie**。
2. **绝不污染 EmDash 公共边缘缓存**：仅在 `Cache-Control: private, no-store, max-age=0` 的写/跳转端点（Tracker `/c/*`、EmDash `/go`）下发 `Set-Cookie: __trk_vh=...`；EmDash 内容文章页继续 100% 吃公共页面缓存，绝不输出 `Set-Cookie`。
3. **隐私与同意优先**：当 `privacy.allowCollectingData === false` 或 `Sec-GPC: 1` / `tc_consent=denied` 时，禁止下发或更新 `__trk_vh`。

