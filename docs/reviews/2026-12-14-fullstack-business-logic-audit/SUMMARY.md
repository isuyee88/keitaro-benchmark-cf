# Tracker 全栈架构、前后端与核心业务流程深度评审报告

- **核对日期**：2026-12-14（Asia/Shanghai）
- **基线 commit**：`4958223dd0cf8c25964791527150d09ebd23e238`（隔离工作树 `refactor-tracker-strangler`，含前置已归档计划与未提交候选切片）
- **观测口径**：源码静态与调用链精读（非生产流量抽样，线上样本量 `n = 0`，不区分冷热分组，不作为线上性能或部署达标证明）
- **对照权威规范**：[v2.1 Strangler Fig 实施决策书](../../superpowers/specs/2026-12-12-tracker-v2-strangler-architecture.md) · [可观测性、身份与归因规范](../../superpowers/specs/2026-12-12-observability-identity-and-attribution-telemetry.md) · [目标态演进蓝图](../../superpowers/specs/2026-12-12-next-gen-tracker-design.md) · [验收契约](../../acceptance-contract.md) · [仓库契约](../../../AGENTS.md)

> **评审定位**：本文档仅做事实核验、根因定位与改善设计，不包含任何未验证的“已达标”宣称。前后端具体分步改造方案分别归档于[后端单一事实源去重方案](../../superpowers/plans/2026-12-14-backend-single-source-remediation.md)与[前端与跨平面业务流程重构实施方案](../../superpowers/plans/2026-12-14-frontend-and-business-flow-remediation.md)，总进度台账维护于[Tracker 全项目渐进重构计划](../../superpowers/plans/2026-12-13-tracker-strangler-program.md)。

---

## 一、全仓量化基线与架构边界核查

通过可重复扫描脚本 [review-inventory.ps1](../../../ops/scripts/dev/review-inventory.ps1) 与 AST 重复结构扫描脚本 [review-backend-duplicates.mjs](../../../ops/scripts/dev/review-backend-duplicates.mjs) 核实：

| 维度 | 实测数据（2026-12-14） | 架构健康度结论 |
| --- | --- | --- |
| Git 跟踪规模 | `tracked = 2,110` 路径；扫描源码/脚本/配置 `1,595` 文件 | 资产与迁移链集中，具备按业务域渐进切分条件 |
| 后端非测试 TS | `315` 文件，`2,317` 函数；跨文件同名函数 `80` 组、精确函数体 `31` 组、高相似结构 `130` 对 | **核心业务算法与边界原语存在多处并行实现**，需区分“真重复”与“有意策略差异” |
| D1 访问边界 | 非测试 `src/` 中直接调用 `.prepare(` 仅存在于 [src/infra/db/index.ts](../../../src/infra/db/index.ts#L57) 与 `src/lib/testing/*` | D1 访问门面收敛良好；但仍有 4 处本地 `primary(db)` 包装函数与 `dbSession` 重复 |
| 缓存访问边界 | 命名 Cache API `caches.open("livecfg-v1")` 收敛在 `live-config-cache.ts` 与 `livecfg-cache-store.ts` | 底层存储访问较集中，但**上层 memo/SWR/singleflight 状态机在 3 处各自维护** |
| 前端 TSX 规模 | `122` TSX 文件（含 `33` 个 `pages/` 模块）；`294` 处 `<button`、`65` 处 `<Button`、`205` 处 `tc-btn` | **UI 组件体系与服务端状态层处于半迁移双轨态**，存在查询键失配与巨型页面组件 |

---

## 二、后端六大核心业务流程深度评审

### 流程 1（F-CLICK / P0）：点击接入 → 规则过滤 → Flow/Offer 路由 → 交付与归因

- **涉及核心文件**：[src/routes/click.ts](../../../src/routes/click.ts#L1-L2892)（2,892 行）、[src/routes/click-api.ts](../../../src/routes/click-api.ts#L1-L307)、[src/routes/cta.ts](../../../src/routes/cta.ts#L1-L185)、[src/routes/simulate.ts](../../../src/routes/simulate.ts#L1-L151)、[src/core/click-kernel/evaluator.ts](../../../src/core/click-kernel/evaluator.ts#L49-L258)、[src/lib/click-flow-select.ts](../../../src/lib/click-flow-select.ts#L33-L72)、[src/lib/independent-runtime.ts](../../../src/lib/independent-runtime.ts#L75-L499)、[src/lib/landing-delivery-runtime.ts](../../../src/lib/landing-delivery-runtime.ts#L85-L649)。
- **已核实的业务问题点**：
  1. **入口路由编排过载与关注点混杂**：[click.ts](../../../src/routes/click.ts#L550-L1979) 单文件长达 2,892 行，把请求归一化、黑/白名单拦截、Cookie 唯一性短路、IP 信誉异步/同步分流、配置读取、金丝雀分支、常规选流、DO 访客绑定、DO 硬容量预留/退还、跨 Campaign 转发、Landing/Offer 响应构建、Analytics Engine 采样写入和 ClickContext DO 捕获全部耦合在闭包内。
  2. **常规 Flow 轮换双实现**：[click-flow-select.ts](../../../src/lib/click-flow-select.ts#L44-L65) 的 `pickWeighted`/`pickRandom` 与 [evaluator.ts](../../../src/core/click-kernel/evaluator.ts#L49-L98) 的 `sortByPosition`/`pickWeightedItem`/`selectRegularFlow` 各自实现排序与轮换逻辑，而 [click.ts](../../../src/routes/click.ts#L1595-L1600) 又在路由内手写 `sequential`/`random`/`weighted` 三分支分发。
  3. **纯决策与真实副作用未彻底解耦**：`selectFlow`（[click.ts](../../../src/routes/click.ts#L1439-L1686)）在计算候选的同时直接执行 DO 访客绑定（`selectVisitorFlow` at `:1633`）与 DO 容量预留（`flowCapReached` at `:1657`），导致模拟（`simulate.ts`）与影子对比（`click-kernel-shadow.ts`）必须依赖 `dryRun` 标志和旁路参数（`observedCounts`、`reselected`）来规避副作用。
  4. **v2 交付运行时双套实现**：[independent-runtime.ts](../../../src/lib/independent-runtime.ts#L94-L251) 与 [landing-delivery-runtime.ts](../../../src/lib/landing-delivery-runtime.ts#L112-L588) 各自实现 `currentFlow` 关联查询（`:94` vs `:331`）、目标可用性查询 `eligibleIds`/`eligible`（`:114` vs `:356`）、加权抽签 `weighted`（`:127` vs `:381`）、宏白名单校验 `checkedMacros`/`macrosChecked`（`:150` vs `:391`）和进度观测 `observe`/`observeLanding`（`:205` vs `:545`）。两者在 `paired` 组合绑定与 `independent` 池分配上存在有意业务差异，但通用运行时底座被复制了两遍。
  5. **路由数据源选择散落入口层**：[click.ts](../../../src/routes/click.ts#L558-L602) 在有 `env.DB` 时走 `readLiveClickConfigCached`，无 `env.DB` 时回退 `loadCampaignConfig`/`loadCampaignFlows`/`loadOffer`（[click-legacy-snapshots.ts](../../../src/lib/click-legacy-snapshots.ts#L37-L67)），数据源切换逻辑直接写在路由主流程中。

### 流程 2（F-CONV / P0）：转化回传与 CSV 批量导入 → 账本 → 归因 → 容量 → 出站发件箱

- **涉及核心文件**：[src/routes/postback.ts](../../../src/routes/postback.ts#L250-L569)、[src/lib/import-conversions.ts](../../../src/lib/import-conversions.ts#L57-L150)、[src/lib/conversions.ts](../../../src/lib/conversions.ts#L123-L540)、[src/lib/postback-outbox.ts](../../../src/lib/postback-outbox.ts#L60-L150)、[src/lib/offer-capacity.ts](../../../src/lib/offer-capacity.ts#L47-L133)。
- **已核实的业务问题点**：
  1. **D1 原子批处理组装重复与位置耦合**：[writeConversion](../../../src/lib/conversions.ts#L344-L370)（导入路径）与 [writePostbackConversion](../../../src/lib/conversions.ts#L498-L540)（回传路径）重复构建 `outbox`、`offerCapacityCounterStatements`、`conversionContextJobStatement`、`attributionUpsertStatement`、`persistedStatement`，并通过 `batch.at(-1)`、`batch.at(-2)` 隐式索引读取读回与归因变更结果。任何新增或调整 batch 语句的操作都极易破坏索引位置。
  2. **跨日未来转化容量桶边界**：[offerCapacityCounterStatements](../../../src/lib/conversions.ts#L266-L341) 注释已记录：当今日桶已被占用且先写入一条未来民事日的转化时，该未来日在其当日 00:00 至首笔新写入或每日 UTC 04:17 `reconcileCapacityCounters`（[cron.ts](../../../src/cron.ts#L250)）之间会按 0 计。这是已知可自愈边界，重构时不得破坏其单调不回退（`#633`）与负值退款兼容（`#346`）语义。
  3. **必须保留的有意策略差异**：导入使用 `INSERT ... WHERE NOT conflict ON CONFLICT(conversion_id) DO NOTHING`（重复 `conversion_id` 跳过）；回传使用同 `networkScope` 下的合法状态迁移更新与 `outbound_version` 递增。两者共享事务组装底座，但**绝不能合并状态迁移策略**。

### 流程 3（F-CACHE / P0）：四层配置缓存、写后发布与精准失效

- **涉及核心文件**：[src/lib/live-config-cache.ts](../../../src/lib/live-config-cache.ts#L139-L900)、[src/lib/offer-capacity-cache.ts](../../../src/lib/offer-capacity-cache.ts#L90-L298)、[src/lib/tiered-cache.ts](../../../src/lib/tiered-cache.ts)、[src/lib/read-cached.ts](../../../src/lib/read-cached.ts)、[src/routes/admin.ts](../../../src/routes/admin.ts#L150-L245, L568-L580)、[src/lib/flow-drafts.ts](../../../src/lib/flow-drafts.ts#L131-L200)、[src/lib/flow-runtime-mutation.ts](../../../src/lib/flow-runtime-mutation.ts#L69-L144)。
- **已核实的业务问题点**：
  1. **缓存原语与业务缓存各自为政**：虽然仓库已抽象 [CachedReader](../../../src/lib/read-cached.ts) 与 [TieredCache](../../../src/lib/tiered-cache.ts)，但生产代码中 `CachedReader` 仅用于 `landingTier`（[live-config-cache.ts](../../../src/lib/live-config-cache.ts#L149)）。`live-config` 主配置（`:139-172`）与 `offer-capacity-cache`（[offer-capacity-cache.ts](../../../src/lib/offer-capacity-cache.ts#L90-L125)）各自维护独立的 `Map`、TTL 判定、SWR 后台刷新 singleflight 和冷回源 `inFlight`。
  2. **高水位容量与普通路由缓存一致性策略混杂**：`offer-capacity-cache` 在用量 `>= 90%` 时触发高水位收窄 TTL 且禁用 SWR（[offer-capacity-cache.ts](../../../src/lib/offer-capacity-cache.ts#L218-L242)），这是强一致业务策略；而 `live-config` 依赖全局版本 + Campaign 级 `epoch` 令牌（`livecfg:v1:epoch:<campaignId>`）。两者应共享底层读/单飞/写栅栏机制，但保留各自的一致性策略对象。
  3. **写端同步与失效链路分散**：[admin.ts](../../../src/routes/admin.ts#L150-L169, L236-L243, L568-L579) 在单行创建/更新、批量状态变更、归档恢复和 [flow-drafts.ts](../../../src/lib/flow-drafts.ts) 中分别编排 `syncOfferCache`（写 KV 投影）、`invalidateConfigForEntity`/`invalidateConfigForEntities`（写 epoch/version）和 `invalidateHostPolicyCache`。一旦批量失效异常，仅打 `console.warn` 降级，缺少统一的“发布收据 + 补偿重试”出口。

### 流程 4（F-REPORT / P1）：实时报表、趋势聚合、V1 统计端口与每日对账

- **涉及核心文件**：[src/routes/report.ts](../../../src/routes/report.ts#L66-L140)、[src/routes/dashboard.ts](../../../src/routes/dashboard.ts#L18-L140)、[src/lib/report.ts](../../../src/lib/report.ts#L280-L500)、[src/lib/report-metrics.ts](../../../src/lib/report-metrics.ts#L74-L140)、[src/lib/stats-summary.ts](../../../src/lib/stats-summary.ts#L58-L140)、[src/lib/v1-ports.ts](../../../src/lib/v1-ports.ts#L167-L233)、[src/lib/reconciliation.ts](../../../src/lib/reconciliation.ts#L101-L140)、[src/lib/rollup.ts](../../../src/lib/rollup.ts#L74-L120)。
- **已核实的业务问题点**：
  1. **D1 转化汇总 SQL 存在两份拷贝**：[conversionsSummarySql](../../../src/lib/report.ts#L293-L312) 与 [buildD1SummarySql](../../../src/lib/v1-ports.ts#L167-L183) 编写了几乎完全相同的 `COUNT(*) / conversions / rejected / rebills / revenue / payout / unconverted_count` SQL 模板（仅 `report.ts` 多一列 `revenue_rebill`）。未来若调整转化类型口径或汇率回落表达式，极易导致管理端报表与 `/api/v1/overview` 统计口径漂移。
  2. **AE 响应数值与对象归一化散落 4 处**：`record()` 与 `numeric()` 在 `progression-query.ts:32-44`、`progression-report.ts:68-79`、`progression-landing-metrics.ts:81-93`、`progression-rollup-query.ts:55` 完全重复，另有 `flow-click-ledger-query.ts:54` 的 `ledgerNumber` 同构重复。
  3. **对账范围的固有边界需明确**：[reconciliation.ts](../../../src/lib/reconciliation.ts#L104-L140) 的 I1 不变量验证的是 `conversions` 原始行与 `conversionsSummarySql` 聚合 CASE 的映射一致性（防 SQL 口径漂移），而非外部联盟账单对账；I3 受限于 Analytics Engine 默认 90 天保留期（`AE_RETENTION_DAYS = 90`），超窗只能 `skipped`。

### 流程 5（F-ADMIN / P1）：管理端 CRUD、对象生命周期守卫、安全原语与外部连接器

- **涉及核心文件**：[src/app.ts](../../../src/app.ts#L241-L276)、[src/routes/admin.ts](../../../src/routes/admin.ts#L1-L1825)、[src/lib/entities.ts](../../../src/lib/entities.ts#L1-L1425)、[src/lib/v1-write-guard.ts](../../../src/lib/v1-write-guard.ts#L140-L175)、[src/modules/sources/connector/routes.ts](../../../src/modules/sources/connector/routes.ts#L75-L214)、[src/modules/networks/connector/routes.ts](../../../src/modules/networks/connector/routes.ts#L41-L260)。
- **已核实的业务问题点**：
  1. **管理端路由承载过多领域生命周期编排**：[admin.ts](../../../src/routes/admin.ts#L186-L620) 在路由层内联处理 `landings` 外链重定向校验、`campaigns` 激活前目标就绪度守卫、`groups` 跨 6 张表引用计数拦截、批量 500 条分片循环以及缓存发布。应下沉为应用层用例（Application Use Cases），使单行写与批量写共享同一领域服务。
  2. **连接器HTTP边界与状态保留重复**：流量源连接器（[sources/connector/routes.ts](../../../src/modules/sources/connector/routes.ts#L75-L149)）与联盟网络连接器（[networks/connector/routes.ts](../../../src/modules/networks/connector/routes.ts#L41-L224)）各自实现 `readJson`、`preserveLastSync`、字符串裁剪与同步策略解析。
  3. **密码学/编码与输出转义原语分散**：如[后端单一事实源去重方案](../../superpowers/plans/2026-12-14-backend-single-source-remediation.md) B03–B07 详述，SHA-256、恒定时间比较、Base64URL、canonical JSON（`v1-write-guard.ts:158`、`click-context-store.ts:18`、`runtime-versions.ts:51`、`runtime-delivery-versions.ts:131`）以及 HTML/JS 字符串转义（`click-response.ts:57-73`、`landing-alias.ts:83-99`、`redirection-middleware.ts:135-151`）存在多份实现。

### 流程 6（F-CRON / P2）：定时任务调度、出站队列与异步修复

- **涉及核心文件**：[src/cron.ts](../../../src/cron.ts#L1-L531)、[src/lib/postback-outbox.ts](../../../src/lib/postback-outbox.ts#L60-L150)、[src/lib/conversion-context.ts](../../../src/lib/conversion-context.ts#L33-L130)、[src/lib/flow-runtime-mutation.ts](../../../src/lib/flow-runtime-mutation.ts#L69-L144)。
- **已核实的业务问题点**：
  1. **队列门控与超时隔离覆盖不均**：[cron.ts](../../../src/cron.ts#L64-L76) 已通过 `queueHasLiveWork` 为 `conversion_context_jobs`、`postback_outbox`、`monitoring_tasks` 和 `flow_runtime_mutations` 提供空队列 0 扫描跳过；但 `runWithTimeout`（`:43`）仅包裹了部分子任务（如 `live-config-prewarm` at `:193`），未对全部外部 I/O 子任务形成统一的预算与结构化心跳汇总。
  2. **租约与退避原语分散**：`postback-outbox.ts`（`:128-147`）、`conversion-context.ts`（`:45-63`）与 `flow-runtime-mutation.ts`（`:69-144`）各自编写 D1 `UPDATE ... RETURNING` 租约抢占与世代递增逻辑，需在文档中明确各自的状态机边界，避免误合并导致出站乱序或快照覆盖。

---

## 三、前端架构、状态管理与 33 个业务页面深度评审

### FE-1（P0）：预取（Prefetch）与页面实际 QueryKey 失配导致无效请求

对照 [web/src/lib/prefetch.ts](../../../web/src/lib/prefetch.ts#L88-L223) 与各业务页面实际 `useQuery` 调用，核实出 **3 处确定性的缓存键失配**：

1. **运维日志页 `/maintenance/logs` 悬停预取必定未命中**：[prefetch.ts](../../../web/src/lib/prefetch.ts#L193-L201) 在悬停时生成临时 `const revision = crypto.randomUUID()` 并预取 `["rollup-status", "maintenance", revision, ...]` 和 `["system-admin-logs", "maintenance", revision, ...]`；而 [Logs.tsx](../../../web/src/pages/maintenance/Logs.tsx#L61) 挂载时调用 `newWindow()` 生成全新的 `crypto.randomUUID()`，导致预取结果永远无法被页面复用，每次悬停+点击都会发出双倍请求。
2. **实体列表页 `/campaigns` 等 8 个路由预取键与消费键完全不同**：[prefetch.ts](../../../web/src/lib/prefetch.ts#L216-L222) 将列表写入 `["prefetch-entity-list", entity]`，而 [MantineEntityList.tsx](../../../web/src/components/MantineEntityList.tsx#L569-L613) 查询 `["entities", name, "mantine", { search, state, ... }]`，全仓无任何组件读取 `["prefetch-entity-list", ...]`。
3. **点击/转化日志首屏预取前缀与挂载 `revision` 机制不一致**：[prefetch.ts](../../../web/src/lib/prefetch.ts#L94-L103) 构建 8 元组前缀 key，而 [ClickLog.tsx](../../../web/src/pages/ClickLog.tsx#L110) 与 [ConversionLog.tsx](../../../web/src/pages/ConversionLog.tsx#L113) 尾部携带每次挂载生成的 `log.revision`（且转化日志含 `contextSnapshotIso`），TanStack Query 默认精确匹配会导致挂载时重新发起查询。

### FE-2（P1）：巨型页面组件与混合状态模型（EntityEditor & MantineEntityList）

1. **[EntityEditor.tsx](../../../web/src/pages/EntityEditor.tsx)（3,709 行）**：
   - 在单个组件内集中管理 8 种实体（`campaigns|offers|flows|landings|sources|networks|domains|groups`）、4 种布局分支（`campaign|landing|fullpage|page` + 历史 `modal` 兜底）、30+ 个 `useState`（`:1014-1099`）、双重脏状态镜像（`cleanMirror` + `pendingClean` + `flowPayloadCleanRef` + `pendingPayloadClean`）以及 10+ 个 `useQuery`/`useMutation`。
   - 写后缓存刷新主要走 [refreshEntityCache](../../../web/src/lib/entity-cache.ts#L5-L49)，但 [EntityEditor.tsx](../../../web/src/pages/EntityEditor.tsx#L1460-L1467, L1524) 仍额外散落多处手动 `qc.invalidateQueries` 调用，形成双处失效维护点。
2. **[MantineEntityList.tsx](../../../web/src/components/MantineEntityList.tsx)（2,932 行）**：
   - 同时承担 URL 筛选状态机、工作台统计聚合（`statsQ`）、多表关联选项目录（`sourcesQ`/`groupsQ`/`networksQ`）、批量操作（批量改组、启停、克隆、删除）、Offer CSV 导入（`:2106-2124`）以及表格渲染。

### FE-3（P1）：设计系统双轨冲突与样式层叠覆盖

1. **按钮系统三层混用**：
   - [styles.css](../../../web/src/styles.css#L299-L368) 定义 `.tc-btn`（固定高 `36.8px`、圆角 `6px`）、`.tc-btn-primary`、`.tc-btn-danger`、`.tc-icon-btn`（全仓 `205` 处命中）；
   - [mantine-theme.ts](../../../web/src/lib/mantine-theme.ts#L33) 定义 Mantine `Button` 默认 `size: "sm"`、`radius: "sm"`（全仓 `65` 处 `<Button`）；
   - [MantineEntityList.tsx](../../../web/src/components/MantineEntityList.tsx#L2090-L2102) 同时给 `<Button>` 挂载 `className="tc-btn tc-btn-primary"` 与内联 `style={{ background: "var(--tc-primary)", ... }}`，导致主题系统无法统一控制主操作外观。
2. **弹窗与焦点管理双轨**：
   - [Modal.tsx](../../../web/src/components/Modal.tsx#L35-L76) 封装 `@mantine/core` `Modal`，但显式关闭了 `trapFocus={false}` 与 `returnFocus={false}`（`:61-62`），改由自研 `useDialogLayer`（`dialog-layer.ts`）管理层级与 Escape 关闭。16 个业务弹窗依赖该包装器，而部分新组件直接使用 Mantine 原生组件，需统一焦点与键盘可访问性契约。
3. **CSS 主题变量与 JS 色值表双处维护**：
   - [styles.css](../../../web/src/styles.css#L231-L252) 手写 `[data-accent="green"/"violet"]` 及其 `dark`/`dark-hc` 覆盖块，与 `web/src/lib/theme.ts` 中的 `ACCENT_VALUES` 构成双处色值定义（已有 `token-layers.test.ts` 与 `conditional-format.test.ts` 守卫等值，但新增主色仍需改两处）。

### FE-4（P1）：页面数据获取模式不统一与冗余编排

1. **[Integrations.tsx](../../../web/src/pages/Integrations.tsx#L127-L160) 绕过 TanStack Query**：使用原生 `useState` + `useEffect` + `setTimeout(..., 0)` 调用 `apiFetch`，未接入全局 `QueryClient` 缓存、请求取消（`AbortSignal`）与统一重试策略。
2. **[Dashboard.tsx](../../../web/src/pages/Dashboard.tsx#L379-L488) 7 查询瀑布与副作用同步**：单页同时声明 `bootstrapQuery` 与 6 个独立降级 `useQuery`，并通过 `useEffect`（`:412-416`）把 `bootstrapData.campaigns` 写入 `["dash", "campaigns"]` 缓存。
3. **连接器面板重复**：[SourceCostConnectorPanel.tsx](../../../web/src/components/SourceCostConnectorPanel.tsx#L345-L418) 与 [NetworkConnectorPanel.tsx](../../../web/src/components/NetworkConnectorPanel.tsx#L337-L410) 复制了表单草稿状态、凭证状态条、操作按钮栏与结果横幅结构。

---

## 四、行业对标与工程方法论落地标准

| 关注域 | 行业规范 / 官方最佳实践 | Tracker 落地约束 |
| --- | --- | --- |
| **架构分层与单一事实源** | Hexagonal Architecture（Ports & Adapters）、DDD 限界上下文、Strangler Fig 渐进替换（[Martin Fowler](https://martinfowler.com/bliki/StranglerFigApplication.html)） | 领域规则只保留一个纯函数/用例所有者；HTTP 路由、D1、KV、DO、AE 仅作边界适配器；迁移期旧入口改为薄委托，严禁 `_v2`/`_copy` 平行逻辑 |
| **Cloudflare 边缘存储一致性** | [Workers KV 最终一致性](https://developers.cloudflare.com/kv/concepts/how-kv-works/)（最小 `cacheTtl` 30s）、[Cache API 命名隔离](https://developers.cloudflare.com/workers/reference/how-the-cache-works/)（`caches.open`）、[D1 Batch 原子事务与 Read Replication Sessions](https://developers.cloudflare.com/d1/best-practices/read-replication/)、[DO SQLite 存储](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) | KV/Cache 仅作可重建读投影，绝不作为停用、隐私同意或硬容量授权的唯一依据；转化+归因+容量+发件箱保持单次 `executeBatch` 原子提交；跨 isolate/colo 失效依赖显式版本/代次令牌与读回验证 |
| **前端状态与服务端缓存** | [React 状态结构单一化 & `useSyncExternalStore`](https://react.dev/learn/choosing-the-state-structure)、[TanStack Query v5 `queryOptions` 与精确失效](https://tanstack.com/query/latest/docs/framework/react/guides/query-keys) | 派生状态不存第二份 `useState`；全应用建立唯一 `queryKeys` 工厂，页面 `useQuery` 与 `prefetchRouteData` 共享同一 `queryOptions` 描述；写后失效统一收口到 `refreshEntityCache` |
| **UI 组件与可访问性** | [Mantine 9 Theme `defaultProps` & CSS Variables Resolver](https://mantine.dev/styles/css-variables/)、[W3C WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/)、[Core Web Vitals](https://web.dev/articles/vitals) | 页面只表达动作意图（主/次/危险/图标），不再混用 `.tc-btn` + `<Button>` + 内联 `style`；保留首帧防闪脚本与内容哈希 CSP；键盘焦点、触控目标与移动/桌面视口逐批实测 |
| **渐进发布与发布门禁** | [Google SRE 金丝雀发布](https://sre.google/workbook/canarying-releases/)、[Cloudflare Workers 渐进部署](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/) | 严格区分离线预览、单版本 100% 正式收据与分流观察期；每阶段绑定部署 ID、观测窗口、地区×路径×冷热分组和相对对照预算；未接通唯一受控入口前禁止绕行放量 |

---

## 五、规划与实施文档导航

1. **[后端单一事实源与业务规则去重实施计划](../../superpowers/plans/2026-12-14-backend-single-source-remediation.md)**：覆盖后端 `B00–B12` 的问题证据、目标 TypeScript 接口签名、必须保留的策略差异、5 批实施顺序、测试矩阵与回滚条件。
2. **[前端架构收敛与跨平面业务流程重构实施方案](../../superpowers/plans/2026-12-14-frontend-and-business-flow-remediation.md)**：覆盖前端 `FE-P0–FE-P3`（含全部 33 个页面模块的逐批重构步骤、目标接口、状态与查询收口）及 6 大跨平面业务流程（`BF-1–BF-6`）的端到端重构步骤与验收门禁。
3. **[Tracker 全项目渐进重构计划](../../superpowers/plans/2026-12-13-tracker-strangler-program.md)**：维护全局 R0–R9 切片依赖、已验证进度表与单一轮次 TODO 队列。
