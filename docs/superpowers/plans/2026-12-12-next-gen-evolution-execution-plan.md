# Next-Gen v2 目标态演进实施计划与进展回写（2026-12-12）

> **日期**：2026-12-12（Asia/Shanghai）
> **上位蓝图**：[`2026-12-12-next-gen-tracker-design.md`](../specs/2026-12-12-next-gen-tracker-design.md)（目标态演进方向）
> **现阶段实施主线与红线**：[`2026-12-12-tracker-v2-strangler-architecture.md`](../specs/2026-12-12-tracker-v2-strangler-architecture.md) · [`2026-12-12-observability-identity-and-attribution-telemetry.md`](../specs/2026-12-12-observability-identity-and-attribution-telemetry.md)
> **分模块重构程序（SSOT）**：[`2026-12-13-tracker-strangler-program.md`](2026-12-13-tracker-strangler-program.md)（联盟/流量源/Offer/Flow/Campaign/Settings/契约穿透 各批次 + 全仓门禁清零清单；评审基线 `docs/reviews/2026-12-13-tracker-strangler/SUMMARY.md`）
> **实测证据基线**：[`docs/evidence/2026-12-12-phase3-perf-quota-baseline.md`](../../evidence/2026-12-12-phase3-perf-quota-baseline.md)（生产 `gh-22b6e657` / `gh-08bd08bd`，DB `1.69.0`）

---

## 1. 最小化核心指标验证回写（全部已取得生产实测证据）

| 核心目标 | 硬阈值 | 2026-12-12 生产实测结果 | 证据来源 | 状态 |
|---|---|---|---|---|
| **客户端 302 首跳 P95** | `< 150 ms`（挑战 `< 120 ms`） | 海外无代理 US 实测：`Warm-Fresh = 46.52 ms`，`Warm-Returning = 54.67 ms`（Worker P95 = `0 ms`）；单键冷读后 Cold Worker P95 `307 ms → 118 ms`（↓61.6%） | GHA Run `48983182350`（`gh-22b6e657`） | ✅ 已达标 |
| **点击链路热缓存命中率** | `> 98%` | 海外与 5 国可见 Edge CDP 实测稳态 **`100%`**（`memo / l1`，0 D1 / 0 KV） | Run `48983182350` + Edge CDP 5 国实测 | ✅ 已达标 |
| **Workers 额度消耗** | `≤ 2 req/click`（DO `≤ 1`） | Cloudflare GraphQL Analytics 账单实证：**`1.53 req/click`**，DO **`0.94 DO/click`**（0 errors） | CF GraphQL 4 分钟窗口核对 | ✅ 已达标 |
| **共享加密访客历史 `__trk_vh`** | 三平面同密钥加解密 + 隐私门控 | 三平面生产 Worker 已同步 `VISITOR_COOKIE_SECRET`，`p.isuyee.com/c/59` 正常下发并回放 `__trk_vh` | Run `48983182350` | ✅ 已达标 |
| **EmDash + Agents SDK 升级** | 升至最新稳定版 + 回归绿 | `agents` `0.33.0 → 0.36.0`，`@cloudflare/codemode` `0.5.6 → 0.5.7`，`emdash` `1.3.1 → 1.7.1` | `affiliate-cloudflare-stack` PR #76（已合入） | ✅ 已完成 |

---

## 2. 已落地实施回写（PR 清单）

### 2.1 Tracker 平面（`isuyee88/keitaro-benchmark-cf`）

- [x] **PR #1289** — Phase 1 唯一利润账本多币种统一、`service_api_keys` 多作用域、写操作三件套幂等/Dry-Run/审计、5 组 `/api/v1/*` 契约与 `__trk_vh` 协议（已合入 `main`）
- [x] **PR #1290** — 点击热路径接入 `__trk_vh` 隐私门控 + `ops/scripts/ci/perf-quota-probe.mjs`（已合入 `main`）
- [x] **PR #1291** — Phase 3 架构硬门禁（ESLint + backend-gates G3 禁 `src/core/click-kernel/**` import D1）与 0-D1 纯函数点击内核 + Flagship 端口（已合入 `main`）
- [x] **PR #1292** — Phase 3 0 副作用异步影子评估适配器（`src/lib/click-kernel-shadow.ts`）与 `click.ts` `waitUntil` 接线（已合入 `main`）
- [x] **PR #1293** — Phase 3 单键编译快照 KV 存储层（`src/lib/click-kernel-store.ts`）与 Campaign 灰度门控（已合入 `main`）
- [x] **PR #1294** — 文档定位更正：明确 `2026-12-12-next-gen-tracker-design.md` 为目标态演进蓝图（已合入 `main`）
- [x] **PR #1295** — Phase 4 前端 `Dashboard` bootstrap 预取键单一真源与单次请求复用（已合入 `main`）
- [x] **PR #1296** — 修复 `perf-quota-probe.mjs` 缓存命中计数 + 新增 `three-plane-smoke.mjs` + `.github/workflows/overseas-perf-probe.yml`（已合入 `main`）
- [x] **PR #1297 / #1300** — 归档 2026-12-12 海外复测、CF Analytics 账单与 5 国可见 Edge CDP 实测证据（已合入 `main`）
- [x] **PR #1298 / #1299** — 单键冷读 `livecfg:v2:latest:<campaignId>` 与全站活跃 Campaign Cron 定时预热（已合入 `main` 并上线 `gh-08bd08bd`）
- [x] **PR #1301** — Phase 2 优化器接入 `ProfitDataQuality.safeForAutoOptimize` fail-closed 前置安全闸门（已合入 `main`）
- [x] **PR #1302** — Cloudflare Workers Versions 渐进式灰度放量（5/25/50/100）与 3 秒一键回滚工具 `ops/scripts/dev/cf-gradual-deploy.mjs`（已合入 `main`）
- [x] **PR #1303** — Next-Gen v2 `GET /api/v1/entities/:type` 与 `GET /api/v1/entities/:type/:id` 最小权限只读原子契约（已合入 `main`）
- [x] **PR #1304** — Next-Gen v2 目标态演进实施计划与进展回写（已合入 `main`）
- [x] **PR #1305** — Next-Gen v2 `PATCH /api/v1/entities/:type/:id` 原子写契约（`agent:operate` + `Idempotency-Key` + `X-Dry-Run` + 审计 + 定向缓存失效）（已合入 `main`）
- [x] **PR #1306** — Next-Gen v2 `POST /api/v1/entities/:type` 与 `DELETE /api/v1/entities/:type/:id`（`agent:delete` + `X-Approval-Id` 审批门禁）（已合入 `main`）
- [x] **PR #1307** — Phase 3 `0-D1 / 0-AE` `click-kernel` 纯核灰度接管执行路径（`CLICK_KERNEL_MODE=canary` + `CLICK_KERNEL_CANARY_CAMPAIGNS` + `CLICK_KERNEL_BLOCKED_OFFERS` 熔断）（已合入 `main`）
- [x] **PR #1308** — Next-Gen v2 L3b 四层配置治理 `GET/PUT /api/v1/runtime-config`（KV `config:runtime:v1` + 乐观锁 `expectedVersion` + `.strict()` 敏感键拒绝 + 审计）（已合入 `main`）
- [x] **PR #1309** — 回写 PR #1302–#1308 进展至演进实施计划（已合入 `main`）
- [x] **PR #1310** — 横切关注点收口：抽离 `finalizeIdempotentV1Outcome` 统一实体写操作幂等/冲突/审计/遥测响应（已合入 `main`）
- [x] **PR #1311** — `click-kernel` 单键快照编译器 SSOT 收口（`compileBundleFromLiveConfig`）与 `prewarmCampaignConfig` 预热写入 KV `bundle:v1:<epoch>:<campaignId>`（已合入 `main`）
- [x] **PR #1313** — 将 `handleCostIngest` 统一迁移至 `finalizeIdempotentV1Outcome` 横切响应封装（已合入 `main`）
- [x] **PR #1314** — 回写 PR #1308–#1313 与海外复测进展（已合入 `main`）
- [x] **PR #1316** — `click.ts` 接入 `trySelectFlowWithClickKernelFromKv`，支持 L0/KV 单键快照直读与 `kernel:canary:<source>` 埋点（已合入 `main`，替代 PR #1315）
- [x] **PR #1317 / #1318** — KV 单一入口架构治理（第一批 `runtime-settings` / `branding` / `landings` + 第二批 `landing-site/store` / `ip-reputation-build` 收敛至 `src/infra/cache`，已合入 `main`）
- [x] **PR #1321** — KV 单一入口第四批（`ip-dbs.ts` + `ip-reputation-build.ts` 收敛至 `src/infra/cache`，已合入 `main`）
- [x] **PR #1322** — 回写 PR #1311–#1321 演进进展（已合入 `main`）
- [x] **PR #1312** — 将 `runtime-config-handlers.ts` 迁移至 `finalizeIdempotentV1Outcome`（已合入 `main`）
- [x] **PR #1319 / #1321** — KV 单一入口第三/四批（`runtime-snapshot-repair.ts` 17 处、`ip-dbs.ts` + `ip-reputation-build.ts` 收敛至 `src/infra/cache`，已合入 `main`）
- [x] **PR #1324** — 回写 PR #1321–#1323 与海外 Run `49004655495` 实测证据（已合入 `main`）
- [x] **PR #1320** — W2 写入端点 Zod 边界校验正式清零（`exports.ts` + `ip-dbs.ts` 收敛至声明式 Zod Schema，`check-backend-gates` **W2: `2 -> 0`**，已合入 `main`）
- [x] **PR #1326** — Next-Gen v2 `POST /api/v1/bundles/:campaignId/publish` 与 `GET /api/v1/health/canary`（已合入 `main`）
- [x] **PR #1328** — 回写 PR #1312/#1319/#1325–#1327 演进进展（已合入 `main`）
- [x] **PR #1327** — Next-Gen v2 `GET /api/v1/logs/:stream` 日志流查询契约（已合入 `main`）
- [x] **PR #1332** — 回写 PR #1320/#1326/#1328 与 `W2=0` 里程碑（已合入 `main`）
- [x] **PR #1325** — Next-Gen v2 §4.2 `POST /api/v1/revisions/:revisionId/rollback`（一键撤销写操作，已合入 `main`）
- [x] **PR #1333** — 抽离 `src/lib/click-route-helpers.ts` 单一真源辅助模块（已合入 `main`）
- [x] **PR #1334** — 回写 PR #1327/#1332 与队列进展（已合入 `main`）
- [x] **PR #1331** — 抽离 `src/lib/click-telemetry.ts` 单一真源遥测模块（已合入 `main`）
- [x] **PR #1335** — `cf-gradual-deploy.mjs` 新增金丝雀 SLO 自动门禁 `evaluateCanaryReadiness`（已合入 `main`）
- [x] **PR #1337** — 回写 PR #1325/#1333/#1334 与全部 12+ V1 标准接口落地进展（已合入 `main`）
- [x] **PR #1323 / #1329** — KV 单一入口第五/六批彻底清零（`ip-reputation-lookup.ts` `readKvTextStatus`、`listKvKeys`/`readKvTextStrict`/`writeKvTextStrict` 清除全仓全部直接 KV binding 调用，**`check-backend-gates.mjs --strict` 正式通过：`errors=0, warns=0, W1=0, W2=0`**，已合入 `main`）
- [x] **PR #1338** — 回写 PR #1331/#1335/#1337 进展（已合入 `main`）
- [x] **PR #1339** — 回写 PR #1323/#1329 合入与 `--strict` `W1=0/W2=0` 双清零里程碑（已合入 `main`）
- [x] **PR #1330** — `wrangler.jsonc` 正式启用隔离靶场 Campaign `59` 的 Phase 3 `click-kernel` canary 模式（已合入 `main` 并上线生产 `gh-bba52ebd`）
- [x] **PR #1336** — `POST /api/v1/events/emdash-cta` 契约对齐（已合入 `main`）
- [x] **PR #1340** — 回写 `PR #1330` 线上金丝雀与 Run `49023924848` 海外实测（已合入 `main`）
- [x] **PR #1342 / #1343** — `ip-reputation-lookup.ts` 抽离 `readAsnMemoizedJson` 单一真源并全量收敛 `readKvTextStatus`（`max-lines <= 400`、`W1=0, W2=0`，已合入 `main`）
- [x] **PR #1341** — 打通 `resolveBundleEpochFromConfigReads` 传入 `click.ts`，Campaign `59` 命中预编译 `bundle:v1:<epoch>:<campaignId>`（已合入 `main` 并上线生产 `gh-0a8b83e1`）
- [x] **PR #1344** — 回写 `PR #1336`/`#1340`–`#1343` 与 Run `49028420998` 实测证据（已合入 `main`）
- [x] **PR #1345 / #1346 / #1347 / #1350 / #1351 / #1352 / #1354 / #1357** — 拆解高复杂度热点函数并清零正则/未使用变量告警（`runtime-snapshot-repair.ts`、`click-input.ts`、`offer-capacity-cache.ts`、`click-url.ts`、`click-request-context.ts`、`click-response.ts`、`runtime-settings.ts`、`auth.ts`、`attribution.ts`、`click-api.ts`、`clicks.ts` 均已合入 `main`，`check-backend-gates.mjs --strict` 维持 `errors=0, warns=0`，保留全部 inbound parameter aliases）
- [x] **PR #1349 / #1355 / #1356 / #1358 / #1359 / #1360** — 拆解 `live-click-config.ts`、`capi.ts`、`exports.ts`、`admin-rollup.ts`、`cost.ts`、`conversions.ts`、`postback.ts`、`progression-rollup-diagnostic.ts`（**已全部合入 `main`**，#1356 上线 `gh-0b4902df`，本轮 #1349/#1355/#1358/#1359/#1360 批量合入至 `gh-7b5a7867`）
- [x] **PR #1362** — **A8 落地**：Cloudflare Flagship (`cf-track` / `env.FLAGS`) 生产接线（`wrangler.jsonc` 声明 `flagship` binding 含 `previews`、`src/types.ts` 补 `Env.FLAGS`、`src/core/click-kernel/flags.ts` 新增 `FlagshipBindingLike` 端口、`click-kernel-canary.ts` 接入 `resolveRuntimeClickKernelFlags/createFlagshipProvider`、`click.ts` 传 host/country 定向并埋点 `flagSource`；验证 `eslint 0`、`typecheck 0`、`vitest 137/137`、`--strict 0/0`、dry-run `env.FLAGS (0a29bf26…) Flagship`）**已合入 `main` 并随 `gh-7b5a7867` 上线**
- [x] **PR #1370** — 追加清理 `src/routes/conversions.ts` 残留告警（`/:id/history` complexity 17、`parseConversionTimeAndCursor` complexity 20）：抽离 `parseHistoryParams`/`loadConversionHistory`/`parseContextSnapshotIso`/`parseConversionCursor`，**eslint messages=0、typecheck exit 0、vitest 26/26**，400/404/502 契约与入参语义不变
- [x] **PR #1372** — 控制字符清洗单一真源：新增 `src/lib/control-chars.ts::stripControlChars`（char-code 循环），`dimensions.ts` 6 处 `no-control-regex` 全部收敛、`runtime-settings.ts` 删除本地重复实现改共享 import，**eslint messages=0、typecheck exit 0、vitest 35/35**（点击热路径清洗语义一致）
- [x] **PR #1374** — 扩展控制字符 SSOT：`control-chars.ts` 新增 `hasControlChar`（入站校验 boolean 判定），`lib/attribution.ts` 清理 `no-control-regex`、`routes/postback.ts` 删除重复本地实现改共享 import；**eslint messages=0、typecheck exit 0、vitest 85/85**
- [x] **PR #1376** — 拆解 `lib/ct3.ts` `verify`（complexity 34 → 0）：抽离 `normalizeCt3Separator`/`splitCt3Token`/`matchesSecrets`/`isValidCt3PayloadShape`/`decodeCt3Payload`，签名/密钥轮换/TTL 与 null 收敛语义完全保留；**eslint messages=0、typecheck exit 0、vitest 10/10**
- [x] **PR #1378** — 拆解 `lib/branding.ts` `parseAsset`（complexity 17 → 0）：抽出 `hasValidKindAndMime`/`hasValidData`（+`base64DecodedSize`）/`hasValidMeta` 三守卫，损坏/超限/错型一律 fail-open null 语义不变；**eslint messages=0、typecheck exit 0、vitest 20/20**
- [x] **PR #1380** — 拆解 `lib/postback-outbox.ts`（525 行超 `max-lines=400` + `drainPostbackOutbox` 29 + 每行投递箭头 42）：投递管线抽到新模块 `lib/postback-outbox-execute.ts`（`conversionMacroContext`/`deferMacroUnresolved`/`retryDelayMs`/`deliverOutboxRow` → `failNetworkReference`/`deferBudgetExhausted`/`guardNewerDelivery`/`resolveMacroTarget`/`isRetryableResult`/`settleFailure`/`finishSend`），入口文件回落到 257 行并加 `resolveOutboxScope`/`clampBudgetMs`/`clampTimeoutMs`/`clampMaxItems`/`summarizeDrainResults`；**eslint messages=0（两文件）、typecheck exit 0、vitest 24/24（outbox）+ 111/111（conversions + postback routes）**；TDD 先红后绿：`clampMaxItems` 曾把 `undefined` 误判为 0 → 默认领取上限归零导致 15 例失败，已修复（回归守护生效）
- [x] **PR #1383** — 拆解 `lib/runtime-versions.ts` 手写 HTML 词法器 `hasCta`（complexity 52 → 0）：抽 `skipHtmlComment`/`skipDeclaration`(+`skipMarkupPreamble`)/`readTagName`/`parseAttributeValue`/`parseAttributes`/`skipRawText`(+`advancePastRawTextSection`)/`skipClosingTag`/`isOfferAnchor`(+`anchorActivatesCta`) 与 `RAW_TEXT_TAGS`/`VOID_ELEMENTS`/`INERT_CONTEXTS` 常量；注释/声明/原始文本/void 元素/重复 href 拒绝/inert 栈守卫/未闭合=false 全语义保留；**eslint messages=0、typecheck exit 0、vitest 59/59**（含正反例矩阵）
- [x] **PR #1385** — 拆解 `lib/bot-evidence.ts` `evaluateBotEvidence`（complexity 45 → 0）：抽 `collectRequestEvidence`（原生 CF 分数/TLS/HTTP10/RTT/无头启发式）、`collectListEvidence`（+`matchesDatacenterAsn`，UA/IP/ASN 名单与「同源只计一次」组织名规则）、`applyTrustExclusion`（信任 ASN/IP 抑制名单证据、verified 豁免）；纯函数不抛错、理由顺序与分数公式保留；**eslint messages=0、typecheck exit 0、vitest 33/33**
- [x] **PR #1387** — 拆解 `lib/progression-rollup-query.ts` `decodeGroup`（complexity 32）+ `decodeRollupGroups`（18）：抽 `readGroupDimensions`/`readGroupCounts`/`validLandingGroupInvariants`/`validOfferGroupInvariants`/`rollupEnvelopeValid`/`readRollupStatistics`/`hasFiniteClickRatio`/`accumulateTotals`；invalid→source_invalid_response 与 group_overflow 语义不变；**eslint messages=0、typecheck exit 0、vitest 172/172**（rollup-query + rollup-store + diagnostic）
- [x] **PR #1389** — 拆解 `routes/system-status.ts` `GET /`（complexity 36 + `aeOk` no-useless-assignment）：抽 `checkAeClicks`（AE 远程探针失败只降级该组件）、`buildCounters`/`buildEntities`/`buildStatusComponents`（载荷组装），并删除已无用的 `environmentOK`；输出形状/组件状态/24h AE 语义不变；**eslint messages=0、typecheck exit 0、vitest 4/4**
- [x] **PR #1391** — 拆解 `routes/settings.ts` `GET /`（19）+ `PUT /:key`（41 → 0）：GET 抽 `postbackSection`/`logMaskedKeyAccess`；PUT 抽 `parseSaveRequest`（400 校验）/`shouldPreserveUaCatalog`/`prepareBotCatalogValue`/`persistConditionalSetting`/`persistSettingWithGuards`（412/409 乐观锁 + 写穿 + live-config bump）/`assertBotRevisionUnchanged`/`recordSettingAudit`；400/409/412/502 契约、if-match 修订、uaRules 保留、IP 名单归一与审计语义不变；**eslint messages=0、typecheck exit 0、vitest 30/30**
- [x] **PR #1393** — 拆解 `routes/tracking-links.ts` `POST /`（max-lines 148 + complexity 39 → 0）：抽 `parseCreateRequest`（JSON/zod/outbound 宏 400）、`resolveActiveCampaign`（404）、`resolveBoundFlow`（400/404）、`resolveOfferId`（400/404 + runnable-target 兜底）、`resolveSigningOrigin`（域名绑定/http 回退）；Campaign/Flow/Offer/token/签发 origin 语义与 400/404/409 契约不变；**eslint messages=0、typecheck exit 0、vitest 93/93**
- [x] **PR #1395** — 拆解 `lib/flow-click-ledger-store.ts`：`publishFlowClickHour`（98 行/complexity 19）+ `readFlowClickHistory`（88 行/38）→ 0：抽 `buildSnapshotInsert`/`buildCountInserts`/`verifyPublicationOutcome` 与 `buildHistoryParams`/`loadHistoryRows`/`decodeHistoryCoverage`（单批 coverage+aggregate 语义不变）；receipt 字段、failure code 与 available/partial/unavailable 状态不变；**eslint messages=0、typecheck exit 0、vitest 62/62**
- [x] **PR #1397** — 拆解 `lib/flow-click-ledger-schedule.ts` `runFlowClickLedger`（113 行/complexity 36 → 0）：抽 `resolveScheduleOptions`/`makeDeadlineBounded`/`loadCampaignPage`/`recentHours`/`loadMissingHours`/`rollCampaignHours`；游标轮转、deadline 分批、近期+缺失小时发现、published/failed 记账不变；`invalid_options`/`binding_missing`/`schedule_unavailable` 保留；**eslint messages=0、typecheck exit 0、vitest 76/76（ledger 全 5 套）**
- [x] **PR #1399** — 拆解 `lib/ip-reputation-lookup.ts`（402 eslint 行超 400 → **0 告警**）：代际指针与 memo 唯一真源抽到新模块 `lib/ip-reputation-generation.ts`（readGeneration/SWR/readGenerationMeta/fetchGenerationFromKv/generationKey/边缘 TTL）；lookup 保持 `resetIpReputationGenerationMemo` + `IpdbPart/IpdbSource/IpdbOutcome/ObserveIpdbRead` re-export（既有导入者零改动），fail-open null / 24h memo / 热路径 SWR / cache_api-before-KV 契约逐字保留；**eslint errors=0（两文件）、lookup 457→362 物理行、typecheck exit 0、vitest 73/73**
- [ ] **下一批零告警靶区（排程中，每个逻辑簇一 PR + 回归单测 + 保留全部入参别名）**：暂无排队项——上一轮起从零告警清单全线清零；下一步回到主线波形（A1 Agent Hub DO v6 部署 / EMDASH+AGENT SDK 升级评估，按 Round 58 方向仍以 tracker 重构优先）
- [x] **PR #1363** — C1 工具 `ops/scripts/ci/flagship-cutover-probe.mjs`（线上校验 `Server-Timing kernel:canary:<bundle>:<flag>`，`node --test 7/7`，`--expect-flag-source`/`--json-out`）**已合入 `main`**，并于 **2026-12-13 生产实测 `gh-7b5a7867` 验证 C1 通过**（详见下）
- [x] **Flagship (`cf-track` / `env.FLAGS`) 接入核查结论（2026-12-13）**：经代码核实，`PR #1291` 仅在 `src/core/click-kernel/flags.ts` 落地了 `FlagshipProviderPort` 抽象端口与 `resolveClickKernelFlags` 解析器（以及 `click-kernel.test.ts` 桩单测），**尚未**在 `wrangler.jsonc` 声明 `flagship` binding（`env.FLAGS`，`cf-track` ID `0a29bf26-ab16-48b5-8143-da4c7a57c94d`），也未在 `src/types.ts`、`src/lib/click-kernel-canary.ts` 与 `src/routes/click.ts` 完成生产适配器接线（目前仍使用静态 `env.CLICK_KERNEL_*` 变量）；已补充列入下方 **A8 / C1** 计划并将在下一批 PR 立即补齐。
- [x] **海外复测最新证据（Run `49028420998`，`gh-0a8b83e1` + Campaign `59` 预编译单键直读实盘启用，2026-12-12，n=205）**：`https://p.isuyee.com/c/59` 实测 `Server-Timing` 命中 **`kernel:canary:kv;dur=0`**、`Warm-Fresh P95 = 37.05 ms`、`Warm-Returning (__trk_vh) P95 = 33.01 ms`、`Warm 综合 P95 = 35.12 ms`（`Worker P95 = 0 ms`）、缓存命中 **`100%`**（**0 D1 / 0 DO**、平均 **`1 req/click`**）。

### 2.2 编排与内容平面（`isuyee88/affiliate-cloudflare-stack`）

- [x] **PR #74** — Agent Hub 最小权限 `/api/v1/*` 客户端、Phase 2 安全基线（B2 两档新建策略、统一日敞口护栏、AI Gateway `cf-aig-collect-log-payload: false`）、W3C `traceparent` 与 EmDash `/go` 桥接 + `__trk_vh`（已合入 `main`，重复草稿 PR #75 已关闭）
- [x] **PR #76** — 升级 Cloudflare Agents SDK `0.36.0`、`@cloudflare/codemode` `0.5.7` 与 `dongtaiworkers` `emdash` `1.7.1`（44/44 + 23/23 回归通过，已合入 `main`）
- [x] 生产 Secrets 同步：已在 D1 `service_api_keys` 签发 4 把最小权限密钥并写入 `cloudflare-agent-feishu`（`TRACKER_KEY_AGENT_READ/OPERATE/DELETE`）与 `dongtaiworkers-emdash`（`TRACKER_KEY_EMDASH_BRIDGE`），三平面同步 `VISITOR_COOKIE_SECRET`。

---

## 3. 后续演进 Todo 清单（按优先级分波推进）

### Wave A · 三平面线上部署与原子契约收口（当前进行中）
- [ ] A1：补齐 `cloudflare-agent-feishu` `wrangler.toml` 历史 DO migration `v6`（`TeamTaskStore` / `WorkbenchSessionStore`）声明并完成 Agent Hub 与 `dongtaiworkers-emdash` 最新 `main` 部署上线
- [ ] A2：在生产执行 `ops/scripts/ci/three-plane-smoke.mjs`（含 `/api/v1/capabilities` W3C `traceparent` + EmDash `/go` 并发零串号）并归档全绿证据
- [x] A3：落地 `PATCH /api/v1/entities/:type/:id` 标准原子写契约（PR #1305 已合入 `main`）
- [x] A4：落地 `POST /api/v1/entities/:type` 与 `DELETE /api/v1/entities/:type/:id`（`agent:delete` 强制审批凭据门禁，PR #1306 已合入 `main`）
- [x] A5：落地 L3b 四层配置治理 `GET/PUT /api/v1/runtime-config`（乐观锁 `expectedVersion` + 白名单 `.strict()` + 审计，PR #1308 已合入 `main`）
- [x] A6：收敛 `/api/v1/*` 全部幂等写端点横切响应封装 `finalizeIdempotentV1Outcome`（PR #1310/#1312/#1313 已合入）、`click-kernel` 单键快照编译器及 KV 直读（PR #1311/#1316/#1341 已合入），**并全量合入 §4.2 全部 12+ 标准原子接口**（`bundles/:campaignId/publish`、`health/canary`、`logs/:stream`、`revisions/:revisionId/rollback`、`events/emdash-cta` PR #1325–#1327/#1336 已全部合入 `main`）
- [x] A7：推进 `check-backend-gates.mjs` W1/W2 架构治理（**W1=0、W2=0 正式双清零！** PR #1317/#1318/#1319/#1320/#1321/#1323/#1329 已全部合入 `main`，`check-backend-gates.mjs --strict` 通过 `errors=0, warns=0`）
- [x] A8：补齐 **Cloudflare Flagship (`cf-track`, `0a29bf26-ab16-48b5-8143-da4c7a57c94d`)** 生产接线（PR #1362 已合入 `main` 并上线 `gh-7b5a7867`）——`wrangler.jsonc`（含 `previews`）声明 `flagship` binding (`FLAGS`)、`Env.FLAGS` 类型、`FlagshipBindingLike` 端口、`resolveRuntimeClickKernelFlags/createFlagshipProvider` 适配器与 `click.ts` 定向上下文/埋点；0 部署秒级灰度白名单、A/B 分桶与紧急熔断 `blockedOfferIds` 全部经 `env.FLAGS`（`env.CLICK_KERNEL_*` 为 fail-safe fallback）
- [x] **C1-Flagship 实测（2026-12-13，`gh-7b5a7867`，URL `https://p.isuyee.com/c/59`，n=20 暖样本）**：`flagship-cutover-probe --expect-flag-source flagship` → **`observed 100%`（flagship=20, fallback=0, missing-span=0），verdict PASS**；`Server-Timing` 已由切核前基线 `kernel:canary:kv;dur=0`（2026-12-13 00:xx，`docs/evidence/2026-12-13-flagship-cutover-baseline.pre.json`，n=15，`gh-0b4902df`）演变为 **`kernel:canary:memo|kv:flagship;dur=0`**，证明 `cf-track` 秒级开关与 A/B 分桶已真实接管点击热路径（非 fallback）。**post-rollout 终验（`gh-da025e39` 全量批次上线后，n=25）：`flagship=25/fallback=0/missing=0 → PASS`（`docs/evidence/2026-12-13-flagship-cutover-postrollout.json`），C1 完成。**
  - ⚠️ **已过时 → 指向 2026-12-13 晚更正（PR #1419）**：上方 `flagship=…PASS` 是**误标**。Dashboard 核实（用户截图 173/173 Errors；`cf-track` 仅有空的 Boolean flag `keitaro`）：代码请求 `click-kernel-routing` 而该 flag 不存在，SDK 对缺失 flag 原样回传我们传入的 defaultValue（=env 兜底 `CLICK_KERNEL_MODE=canary`+`59`），旧实现把「返回默认值」误判为 `source:"flagship"`——**点击热路径行为全部来自 env 兜底，Flagship 实际未接管**。PR #1419 修复：port 改 `getObjectDetails` + 哨兵判定（缺失/失败 → 诚实 `fallback`），并支持 `CLICK_KERNEL_FLAG_KEY` env 覆盖；修复后探针将如实报 `fallback`，直至在 Dashboard 新建下述 JSON flag。
  - ✅ **真实多国实测（2026-12-13 21:15，Clash 远程 API 切节点 + 真实请求；证据 `docs/evidence/2026-12-13-clash-multicountry-click.json`）**：用户在 Dashboard 已建 JSON flag `runtime-tunables` + `click-kernel-routing`（2 个 json、enabled，CF API 复核 app `cf-track`/`0a29bf26…`）。经 Clash（Mihomo，controller `127.0.0.1:9097`，TUN auto-route，mode 切 global→rule 测后恢复）从 **HK/HKG、JP/NRT、SG/SIN、DE/FRA、UK/LHR、US/PHX 6 国真实出口 IP** 请求 `https://p.isuyee.com/c/59`：**全部 `kernel:canary:kv:flagship;dur=0`**——诚实判定 + 真实 JSON flag 均已生效，来源为真 `flagship`（非 fallback）；`cfg-src:l1;dur=0`（colo-local L1）、`d1-live-config;dur=7–42ms`（各国冷 colo 首击）、`state-tier:tracked`、`unique-src:cookie-only`、`ipdb;dur=0–6`、`outbound-subid;dur=0`。Dashboard `click-kernel-routing` 的 ERROR 将随新求值占比下降。
- [x] **D-2 Flagship 运行时调参（已交付并闭环验证 ✅，2026-12-14）**：`src/lib/runtime-tunables.ts`——**每层一个规范参数名**（内容层 `configCacheTtlSeconds`、选择器层 `configSelectorMemoMs/SwrSeconds`、容量层 `capacityHighWatermarkTtlSeconds`、IPDB 层 `ipdbGenerationTtlSeconds/ipdbBucketCacheTtlSeconds`、边缘层 `contentKvCacheTtlSeconds/selectorEdgeTtlSeconds`、流量点击层 `flowClickCountTtlMs`、L0 `l0TtlMs`），Flagship 优先、env 同名兜底、5s memo+单飞、热路径 `preloadRuntimeTunables` 不阻塞 302；已接入 `liveConfigCacheTtlSeconds/capacityCacheTtlMs` 等 getter。**闭环证据（`docs/evidence/2026-12-14-flagship-ttl-closed-loop.json`）**：CF Flagship API 把 `configCacheTtlSeconds` 改 88 → Clash 真实请求 `cfg-ttl:88`；还原 300 → `cfg-ttl:300`（新 isolate 首触会先显示 env 3600，memo 落定后即旗标值；~5-8s 传播）。根因链已全部修复：`#1419` 诚实判定、`#1422` cfg-ttl span、**`#1434` getObjectDetails context `{}`（undefined 被 Flagship schema 拒收 → 永久 env 兜底）**、`#1436` tun-debug 可观测性。两个 JSON flag 已由用户/API 就位（`click-kernel-routing` 真源 flagship，多国实测见 D-C1 更正行）。

### Wave B · Phase 2 单切片自主盈利实盘（PropellerAds × Impact/PB × `em.isuyee.com`）
- [ ] B1：在生产启用 1 个隔离靶场 Campaign（配对照组），在 Agent Hub 将 `APPROVAL_POLICY_MODE` 切至 `enforce` 且 fail-closed
- [ ] B2：跑满 7 天影子/回放对账（未批准删除 = 0、超时重复加预算 = 0、媒体暂停回读确认 = 100%）后切有限预算实盘

### Wave C · Phase 3/4 渐进式灰度与前端对照收口
- [x] C1：**A8 + Flagship 秒级 A/B 全链路完成**——Flagship 实测 PASS（`gh-7b5a7867` n=20 与 `gh-da025e39` post-rollout n=25 均 flagship=100%，证据 `docs/evidence/2026-12-13-flagship-cutover-postrollout.json`）、`cf-gradual-deploy.mjs` 5/25/50/100 阶梯 dry-run 与 `evaluateCanaryReadiness` PASS（`docs/evidence/2026-12-13-cf-gradual-rollout-ladder.v1.json`）；`click-kernel` 新内核随全量批次 `gh-da025e39` 上线即进入既有 auto-deploy/Flagship 稳定服务（部署 infra 已知问题见 `#1196`）。
- [ ] C2：基于生产 RUM（LCP / INP / CLS P75）与买手任务耗时对照决定是否启动前端轻量 UI Kit 原型门禁（`/dev/kit`）
- [ ] C3：全量技能切离老 `cf-tracking`（`t.isuyee.com`）后归档退役旧 Worker 与冗余脚本

### Wave D · 缓存管理重构（**2026-12-13 用户定案：全项目重构的最高优先批次，未改变整体方向**）
> 完整方案：`docs/superpowers/plans/2026-12-13-cache-management-refactor.md`（demo = `.agents/worktrees/ip-reputation-hotpath-opt/tmp/dsh-diag-2026-12-13/cache-swr-demo.test.ts`）。
> 优先级说明（用户 2026-12-13）：缓存管理只是**提到最高优先**，仍是同一「整个项目重构」目标的子批；Wave D 收尾后回到 tracker/std 平面其余靶区。
> 目标：统一读 port + TTL/键 SSOT + 真 SWR 全覆盖（内容 memo / Landing / offer-capacity 现均为「过期即同步回源、无 SWR 旧值」，demo C/D/F 已证实）。
- [x] D-P1：内容 memo 真 SWR（PR #1403 已合入）——`memoGet` 返回 `hit|stale`（SWR 窗 = selector SWR），`readLiveClickConfigCached`/`readLandingHtmlCached` 窗口内返回旧值 + `scheduleSwrRefresh` 单飞后台刷新；冷回源与 SWR 复用同一 `fillFresh`/`fillLandingFresh`（cache_api→kv→singleflight D1，杜绝两份回源路径）
- [x] D-P2：offer-capacity memo 真 SWR（PR #1403 已合入）——`capacityFreshness` 统一 hit/stale/out；**高水位（≥90%）条目不放行 SWR**（近满精准止停语义保留，既有高水位测试仍断言 20s 时回源 d1）；memo 过期窗口内返回旧值 + 单飞后台刷新
- [x] D-P3：统一读 port + telemetry（PR #1406 已合入）——`TieredCache` 扩展 `TieredReadOptions{ttlMs?,swrMs?,onRead?,defer?}`（按读覆盖 env 驱动 TTL / 回读状态回报 / SWR 后台刷新可挂 waitUntil，向后兼容）；新增 `src/lib/read-cached.ts` `CachedReader<T>` 统一 L0 读 port（`read` 一次完成 hit/SWR 旧值/单飞回源 + `recordCacheOutcome("read-cached",…,memo|memo_swr|memo_miss)`；`set/invalidate` 服务写端失效）；`cache-telemetry` 增补 `read-cached` 层；**消费者迁移（第一批：Landing memo 已完成并合入，PR #1408）**——`landingMemo` Map 换成模块级 `landingTier`（CachedReader，maxEntries 200），`readLandingHtmlCached` 走 `landingTier.read`，4 处全局 clear 改 `invalidateAll()`，observe('memo',hit|stale|miss)/onSource 契约保持；eslint 0 / typecheck 0 / vitest 212/212（live-config 68 + l1 20 + click 热路径）；**待续：live-config 内容 memo 与 offer-capacity（高水位动态 TTL 需延展）改走 port**
- [x] D-P3（增量+反馈，PR #1410）：port 增加 `invalidateWhere(predicate)`（定向失效，D-P5 写端失效用）；`TieredCache` 默认时钟改 `Date.now`（对齐既有 savedAt 语义/伪造时钟契约）；**§7.1 报告**：live-config 内容 memo 迁移本轮尝试后因与 #630 代次修订守卫/定向前缀失效/伪造时钟契约纠缠 → **回退**（12 例失败），需为 port 增加 epoch-revision 守卫后随 D-P5 一并处理；offer-capacity（高水位动态 TTL）同类评估；Landing 迁移（#1408）保持生效
- [x] D-P4：TTL/键 SSOT 审计收敛（PR #1412 已合入，首轮收敛）——全仓 grep `CACHE_TTL`/`expirationTtl`/`max-age` 审计：`CACHE_TTL`（`lib/cache.ts` 经 `infra/cache` 门面再导出）已确认为分层缓存单一真源（合格）；**发现并修复 3 处重复 L0 常量**（`infra/cache KV_L0_*` / `edge-cache EDGE_L0_*` / `click-kernel-store BUNDLE_L0_*` 均为 15000ms/256）→ 收敛为 `tiered-cache.ts` 唯一真源 `CACHE_L0_TTL_MS`/`CACHE_L0_MAX_ENTRIES`；其余硬编码 `expirationTtl`/`max-age`（flow-click-counts/tracking-links/report/stats/livecfg-serve/branding/site-routes）均属各层独立作用域（报表/kernel 快照/静态资产），非 config-content TTL，**不并入**；`click-kernel-store DEFAULT_BUNDLE_TTL_SECONDS=3600` 为与 `CLICK_CONFIG_CACHE_TTL` 对齐的缺省参数，已记录；eslint 0 / typecheck 0 / vitest 35/35
- [x] D-P5（prep，PR #1410）：写端失效闭环前置——`CachedReader/TieredCache.invalidateWhere`（编辑/定向失效按 key 精确清 L0）+ `set` Push-on-Write 已有 + 往返测试（read-cached.test.ts invalidateWhere case）；正式闭环（bump epoch/version + 各写路径显式 invalidate + 「编辑即失效 + 新读命中」契约测试）随 D-P5 主体进行
- [x] D-验：固化 `cache-swr-contract.test.ts`（PR #1415 已合入，10/10）——临时 demo 固化为常驻回归契约：A TieredCache（hit/SWR 旧值+后台刷新/超窗 miss/单飞）、B 版本选择器 SWR（defer）、C config 内容 memo（过期返回旧值 + 后台任务完成 + **热路径零同步回源**，L1 补鲜）、D Landing memo（同上）、E IPDB generation SWR + bucket memo、F offer-capacity（低用量 SWR 旧值 / **高水位不放行旧值回源 D1**）；`--strict` PASS；生产命中率/Falgship 无部署对照已验证（`2026-12-13-cache-swr-quick-compare.json`）

> **待机靶区（tracker/std 平面，每逻辑簇一 PR + 回归，进行中）**：✅ `campaign-lifecycle.ts prepareCampaignActivation`（130 行/44 → **0**，PR #1417，118/118）；✅ `conversion-context.ts drainConversionContexts`（118 行/42 → **0**，PR #1423，17/17，claim 的 lease_token 贯通修复）；✅ `postback-outbound.ts`（文件 447 行 + resolveMacroValue 17 / isS2SPostback 20 / buildPostbackRequests 30 → **0**，PR #1425，70/70；宏解析单源拆分至 `postback-macros.ts`，DEFERRED 宏再导出保持 outbox 导入不变）、`clicks.ts`（clickDetailQuery 18 + 内联 34 → 既有项已清零；✅ `parseClicksListPagination` **20 → 0**，PR #1428，26/26，拆 parseLimitParam/parseSortParam/parseOffsetParam）、`simulate.ts(26)`（✅ 已清零，PR #1430，24/24，抽 clickDecisionSnapshot/buildSimulateResult 去 ?./?? 复杂度计数）、`users.ts(96 行/26)`（✅ 已清零，PR #1432，11/11：PUT 拆 parseUserId/loadEditableUser/lastAdminGuard/sanitizePermissionsSafely/applyUserUpdate/buildUserUpdateAudit；文件 >400 行 → API-keys 域拆分至 `user-api-keys.ts`，registerUserApiKeyRoutes 同实例注册路径/行为不变，apiKeysTableAvailable 单源导出）。**六个命名靶区全部清零 ✅**；剩余全仓复杂度/max-lines 余项持续排摸。

> **全仓复杂度/max-lines 余项清理基线（2026-12-14，`eslint src` 全量 41 文件）**：✅ `auth.ts requireAdmin`(20→0, #1435)、✅ `jwt.ts verifyJwt`(29→0, #1438)、✅ `flow-bot-ua.ts parsePattern`(19→0, #1439)、✅ `clicks.ts`(#1428)、✅ `simulate.ts`(#1430)、✅ `users.ts`(#1432)、✅ **`cron.ts scheduled`(409行/76 + 文件473 → 0, #1441：拆 `lib/cron-jobs.ts` 逐任务执行体 + `lib/cron-job-hourly.ts` 小时档；`runWithTimeout/queueHasLiveWork` 单源再导出；reconciliationDue 调度层单次计算共享)**；后续：`clicks.ts` 内联 34、`conversion-log.ts`(90行/27+21)、`campaign-config.ts buildCampaignConfig`(31)、`flow-config.ts toFlowConfig`(24) 等。
