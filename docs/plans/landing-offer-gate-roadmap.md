# 着陆页 Offer 联动、规则 Preload、无 URL 密钥门禁与联盟同步实施路线图

> 关联主干：`main`（`e75e4ae7`）｜Phase 1 实施分支：`feat/offer-landing-sync-p1`

## 架构总原则（先对齐后编码）

1. **三层解耦，互不打架**：
   - **门禁层（Landing Gate）**：只负责鉴权（无 URL 密钥的一次性令牌 + `HttpOnly` 签名 Cookie），与后续展示什么 A/B 版本、是否 Preload 换内容完全无关。
   - **规则与内容层（Routing & Content）**：在右侧可缩放 `LandingRoutingPanel` 统一调度 `Preload`（同 URL 换内容/版本）、`Redirect`（直选 Offer）、`Action`、`Block` 与 `Referer` 开关。
   - **数据真源层（Offer & Network）**：`offers` 承载商品/联盟结构化信息；编辑器与发布态预编译入缓存，边缘访问保持 0 额外 D1 查询。
2. **性能与风控红线**：
   - 浏览器端仅使用 `<link rel="preconnect">`（第 1 跳联盟域 + 末跳官网域）与 `<link rel="dns-prefetch">`（中间跳），**严禁**对联盟追踪链接使用 `prefetch` / `fetch`。
   - 服务端链路探测仅在新建、链接变更或手动点击检测时触发，不定时全量扫链，避免污染联盟点击数。

---

## Phase 1：Offer 结构化扩展、链路探测与直跳/预连接基础能力

**目标**：建立结构化 Offer 数据模型、直跳 UUID 归因、链路探测告警与浏览器预连接基础。

| 步骤 | 原子任务 | 涉及文件 / 模块 | 验收标准 |
|---|---|---|---|
| **1.1** | **D1 迁移与共享契约** | `migrations/0088_offer_metadata_and_probe.sql`<br>`shared/offer-metadata.ts`<br>`shared/offer-metadata.test.ts` | 为 `offers` 增加 `metadata_json`、`outbound_mode`（`direct`/`redirect_302`）、`hide_referer`、`probe_status_json`、`on_dead_link`；Zod 校验通过。 |
| **1.2** | **Offer 编辑页扩展** | `web/src/pages/EntityEditor.tsx`<br>`web/src/components/OfferSpecsPanel.tsx` | Offer 编辑页支持商品标题、价格/原价、优惠码、评分、主图（接 R2 媒体库）、电商规格 KV 表（支持文本粘贴批量解析）及直跳/Referer/死链开关。 |
| **1.3** | **链路探测引擎与飞书告警** | `src/lib/offer-link-probe.ts`<br>`src/lib/offer-link-probe.test.ts`<br>`src/routes/admin-offers.ts` | 探测追踪链接 HTTP 状态、跳数、中间域名与官网域名；异常时发飞书告警并按 `on_dead_link` 自动暂停切备选 Offer。 |
| **1.4** | **着陆页直跳 UUID 与预连接注入** | `src/lib/landing-render-hooks.ts`<br>`src/routes/click.ts`（beacon 接收） | 着陆页 `<head>` 自动注入第 1 跳 & 末跳 `preconnect` + 中间跳 `dns-prefetch`；轻量脚本为访客生成/复用 `click_id` 拼入联盟直跳链接并以 `sendBeacon` 异步打点。 |
| **1.5** | **Phase 1 门禁回归** | `npx tsc` / `npm run lint` / `vitest` / `check:bundle` | 所有单测、bundle 体积预算（<200 kB gzip）与 302 P95 门禁通过并合入 `main`。 |

---

## Phase 2：Campaign 候选继承、Puck 内联与规则 Preload/A/B 联动

**目标**：减少重复配置——Campaign 定好 Offer 池后，着陆页与右侧规则直接下拉选取并自动内联渲染。

| 步骤 | 原子任务 | 涉及文件 / 模块 | 验收标准 |
|---|---|---|---|
| **2.1** | **Campaign 绑定候选 Offer 池** | `migrations/0089_campaign_offer_pool.sql`<br>`web/src/pages/EntityEditor.tsx` | Campaign 支持绑定 1~N 个主推/候选 Offer；查询着陆页关联 Offer 时自动置顶该池内 Offer。 |
| **2.2** | **Puck 积木直选 Offer 与发布态预编译** | `web/src/components/puck-block-sections-a.tsx`<br>`web/src/components/puck-block-sections-b.tsx`<br>`src/lib/landing-modular-compile.ts` | `offer_box`/`hero`/`top_list`/`comparison_table`/`versus_box` 支持下拉绑定 Offer（一键填充或动态占位符）；保存着陆页或 Offer 变更时预编译入缓存。 |
| **2.3** | **右侧规则面板 Preload 与 Offer 直选** | `web/src/components/LandingRoutingPanel.tsx`<br>`shared/landing-routing.ts`<br>`src/lib/landing-routing-eval.ts` | 规则变体支持 `Preload`（选已有着陆页或版本，URL 不变直接换内容并内联 Offer）、`Redirect`（下拉选 Offer）、`Action`、`Block`、`No Offer` 与 `Referer` 开关。 |
| **2.4** | **E2E 全链路验收** | `e2e/landing-rich-editor.spec.ts` | Playwright 验证 Offer 下拉填充、规则 Preload 切换与 A/B 权重分流。 |

---

## Phase 3：无 URL 密钥 HMAC 一次性门禁 + Cookie 会话

**目标**：彻底防止 Spy 抓取 URL 复用，同时不干扰浏览器预加载、A/B 切换与规则 Preload。

| 步骤 | 原子任务 | 涉及文件 / 模块 | 验收标准 |
|---|---|---|---|
| **3.1** | **门禁策略与一次核销核心库** | `migrations/0090_landing_gate_policy.sql`<br>`src/lib/landing-hmac-gate.ts`<br>`src/lib/landing-hmac-gate.test.ts` | 复用 `crypto.subtle` HMAC-SHA256 签发短效令牌；DO/KV 原子核销 `jti`；`HEAD`、Bot UA 与 `Purpose: prefetch` 预加载不消耗 `jti`。 |
| **3.2** | **零 URL 密钥传递通道** | `src/routes/traffic-entry.ts`<br>`src/lib/landing-gate-handoff.ts` | 同域 302 走响应头一次性 `Set-Cookie`；跨域走极速自动提交 `POST` Body 跳板并跳转干净 GET URL，密钥全程不进 URL。 |
| **3.3** | **边缘统一守卫与内容层解耦** | `src/routes/landing-serve.ts`<br>`web/src/pages/EntityEditor.tsx` | 门禁验证 `__lp_sess` `HttpOnly` Cookie 放行并透传 `click_id`；支持按页开关门禁及配置拦截动作（403 / Safe Page / 兜底跳转）。 |
| **3.4** | **安全与防重放单测** | `src/lib/landing-hmac-gate.test.ts` | 覆盖单次消费、二次重放拦截、预加载不误消、Preload/AB 切换会话保持。 |

---

## Phase 4：联盟模块自动同步（PartnerBoost & Impact）

**目标**：联盟账号配置 `API URL + API Key` 后自动安全同步 Offer，且不覆盖人工精修的电商规格。

| 步骤 | 原子任务 | 涉及文件 / 模块 | 验收标准 |
|---|---|---|---|
| **4.1** | **联盟同步配置表与加密凭据** | `migrations/0091_network_sync_config.sql`<br>`src/lib/network-secrets.ts`<br>`web/src/pages/EntityEditor.tsx` | `networks` 增加 `sync_adapter`、`api_url`、`api_key_encrypted`（前端脱敏）、`sync_enabled`、同步状态与最近日志。 |
| **4.2** | **PartnerBoost & Impact 适配器** | `src/lib/network-sync/partnerboost.ts`<br>`src/lib/network-sync/impact.ts`<br>`src/lib/network-sync/sync-engine.ts` | 按 `(network_id, external_offer_id)` 幂等 Upsert；锁定保留人工覆盖的中文标题、电商规格与 R2 主图。 |
| **4.3** | **熔断保护与定时/手动触发** | `src/routes/admin-networks-sync.ts`<br>`src/cron/network-offer-sync.ts` | API 报错或异常空列表时触发熔断（绝不误暂停在跑 Offer）并发飞书告警；支持后台手动“立即同步”与 Cron 定时任务。 |
| **4.4** | **Mock 联调与回归测试** | `src/lib/network-sync/sync-engine.test.ts` | 覆盖分页拉取、空列表熔断、人工规格保留与状态同步。 |
