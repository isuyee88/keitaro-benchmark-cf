# 前端架构收敛与跨平面业务流程重构实施方案

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` or `superpowers:subagent-driven-development`. 本方案定位为**规划与实施指导**，每批须先写失败对照（RED），再做最小实现（GREEN），严禁以“样式统一”或“代码瘦身”为由删减功能、降级权限守卫或丢失历史链接。

**Goal:** 收敛前端服务端缓存键、组件意图体系、巨型页面模块（`EntityEditor.tsx` / `MantineEntityList.tsx`）与 33 个业务页面的状态边界，并打通六大跨平面业务流程（点击路由、转化入账、配置发布、报表分析、管理生命周期、受控灰度）的端到端单一事实源。

**Architecture:**
- **前端数据流**：TanStack Query v5 `queryOptions` + 唯一 `queryKeys` 工厂，使页面 `useQuery`、`prefetchRouteData` 与写后 `refreshEntityCache` 消费同一键与会话身份隔离规则；本地 UI 草稿与脏追踪独立于服务端缓存。
- **前端表现层**：保留 Mantine 9 + `--tc-*` CSS Token，通过 `MANTINE_THEME` 声明标准动作意图（`primary` / `default` / `danger` / `icon`）与共享壳（`PageHeader`、`LogToolbar`、`TcDataTable`、`Modal`），淘汰页面内混用 `.tc-btn` 与内联 `style` 覆盖。
- **跨平面业务流**：UI → `shared/` DTO 契约 → Hono 路由适配器 → 无副作用应用用例 → D1/KV/DO/AE 端口，严格保持单库单写与原子提交边界。

**Spec & Audit:** [全栈深度评审报告](../../reviews/2026-12-14-fullstack-business-logic-audit/SUMMARY.md) · [后端单一事实源去重方案](2026-12-14-backend-single-source-remediation.md) · [Tracker 全项目渐进重构计划](2026-12-13-tracker-strangler-program.md) · [验收契约](../../acceptance-contract.md)

---

## 全局硬约束与停机条件

1. **零功能丢失**：保留全部 `data-testid` 契约、URL 深链与书签参数、表格列序/列宽持久化键、浏览器前进/后退历史快照、权限 fail-closed 守卫与离线/只读存储降级行为。
2. **禁止并行状态**：派生状态不复制进第二份 `useState`；已保存服务端事实与表单未提交草稿严格分离；不新增 `_v2` 页面或平行组件树。
3. **身份与缓存隔离**：涉及 `offers`、`campaigns`、`settings`、`users` 的查询键必须保留会话身份隔离或权限前置条件，不得为提升预取命中率而删除 `identity` 或 `revision`。
4. **匿名页与首屏预算**：`Login`、`NotFound` 与首屏壳保持按需懒加载，不把管理端重型模块或 Mantine 全量表单拉入未登录入口 chunk；保留首帧防闪脚本与内容哈希 CSP（禁 `unsafe-inline`）。
5. **证据边界**：任何浏览器验收须明确基线 commit、视口（`375px` / `1440px`）、深浅色、中英文、请求数与命令退出码；截图和本地模拟不冒充真实边缘 RUM 或生产性能。

---

## 一、前端核心问题域与目标接口设计（`FE-P0` – `FE-P2`）

### FE-P0（P0）：查询键唯一事实源与预取收口

**已核实问题点：**
1. [prefetch.ts:193-201](../../../web/src/lib/prefetch.ts#L193-L201) 在 `/maintenance/logs` 悬停时生成临时 `crypto.randomUUID()` 作为 `revision`，而 [Logs.tsx:61](../../../web/src/pages/maintenance/Logs.tsx#L61) 挂载时调用 `newWindow()` 重新生成 UUID，导致悬停预取 **100% 未命中**。
2. [prefetch.ts:216-222](../../../web/src/lib/prefetch.ts#L216-L222) 将 8 个实体列表写入 `["prefetch-entity-list", entity]`，而 [MantineEntityList.tsx:567-613](../../../web/src/components/MantineEntityList.tsx#L567-L613) 查询 `["entities", name, "mantine", {...}]`，全仓无任何消费者读取 `prefetch-entity-list`。
3. [EntityEditor.tsx:1460-1467, 1524](../../../web/src/pages/EntityEditor.tsx#L1460-L1467) 在 `refreshEntityCache` 之外散落独立 `qc.invalidateQueries` 调用。
4. [Integrations.tsx:127-160](../../../web/src/pages/Integrations.tsx#L127-L160) 绕过 TanStack Query，使用 `useState` + `useEffect` + `setTimeout(..., 0)` 拉取 `/api/admin/integrations/capi`。
5. [Dashboard.tsx:379-488](../../../web/src/pages/Dashboard.tsx#L379-L488) 同时声明 `bootstrapQuery` 与 6 个独立降级 `useQuery`，并用 `useEffect` 回灌 `["dash", "campaigns"]`。

**目标接口（新增 `web/src/lib/query-keys.ts`）：**

```ts
export const queryKeys = {
  dashboard: {
    bootstrap: (params: DashboardBootstrapKeyParams) => dashboardBootstrapQueryKey(params),
    campaigns: () => ["dash", "campaigns"] as const,
  },
  entities: {
    list: (name: EntityName, params: EntityListKeyParams) => ["entities", name, "mantine", params] as const,
    detail: (name: EntityName, id: string, identity?: string) =>
      identity ? (["entity", name, id, identity] as const) : (["entity", name, id] as const),
    // 设计示意：实际实现未新增该工厂，tracking-link-base 由 refreshEntityCache 的 ["campaign"] 前缀统一失效。
    campaignTrackingBase: (campaignId: string) => ["campaign", campaignId, "tracking-link-base"] as const,
    campaignFlows: (campaignId: string) => ["entities", "flows", "campaign", campaignId] as const,
  },
  logs: {
    clicksPrefix: (since: string, until: string | undefined) => ["clicks", since, until, [], 25, undefined, 0, null] as const,
    conversionsPrefix: (since: string, until: string | undefined) => ["conversions", since, until, [], 25, undefined, 0, null] as const,
    maintenanceWindow: (tab: "rollup" | "system", snapshot: number, page: number) => [tab, "maintenance", snapshot, page] as const,
    s2sDefault: () => s2sLogsDefaultQueryKey(),
  },
  integrations: {
    capiStatus: () => ["integrations", "capi"] as const,
  },
} as const;
```

**改善步骤：**
1. **建立键工厂与固定初始窗口契约**：新建 `web/src/lib/query-keys.ts`，先为 `Logs.tsx`、实体列表与 `Integrations.tsx` 编写悬停→点击请求数对比测试（RED：当前会发出 2 次重复 GET）。
2. **修复 `prefetch.ts` 失配**：
   - `/maintenance/logs` 预取改用只预加载 JS chunk，或由 `Logs.tsx` 与 `prefetch.ts` 共享固定窗口边界（去除悬停时的随机 `revision`）；
   - 删除无人消费的 `["prefetch-entity-list", entity]`，改用 `preloadRouteChunk` + 与 `MantineEntityList` 默认筛选等价的 `queryKeys.entities.list`（对需要会话身份隔离的 `offers` 显式传入当前 `sessionIdentity()`）。
3. **统一写后失效**（R18 实际实现）：删除被 `refreshEntityCache` 的 `["campaign"]` 前缀覆盖的冗余 `tracking-link-base` 失效；`sources` 复用、`flows` 关联（association）与 `networks` postback key 改走 `refreshEntityCache`（网络 postback key 额外显式 active refetch）；未新增 `extra` 参数。
4. **迁移 `Integrations.tsx` 与收敛 `Dashboard.tsx`**：`Integrations.tsx` 改用 `useQuery(capiStatus)` + `useMutation`；`Dashboard.tsx` 用 `initialData` / `select` 消费 `bootstrapQuery` 的 `campaigns`，移除 `useEffect` 缓存回灌。

---

### FE-P1（P1）：设计系统单轨化（Mantine 9 + Token 唯一源）

**已核实问题点：**
1. [styles.css:299-368](../../../web/src/styles.css#L299-L368) 的 `.tc-btn*`（205 处）与 [mantine-theme.ts:33](../../../web/src/lib/mantine-theme.ts#L33) 的 `<Button>`（65 处）并存，[MantineEntityList.tsx:2090-2102](../../../web/src/components/MantineEntityList.tsx#L2090-L2102) 同时混用 `className="tc-btn tc-btn-primary"` 和内联 `style`。
2. [styles.css:231-252](../../../web/src/styles.css#L231-L252) 与 `web/src/lib/theme.ts` 的 `ACCENT_VALUES` 双处维护主色 Hex 值。
3. [Modal.tsx:61-62](../../../web/src/components/Modal.tsx#L61-L62) 关闭 `trapFocus={false}` / `returnFocus={false}` 改由 `useDialogLayer` 接管，需明确焦点与嵌套弹层契约。

**目标接口与步骤：**
1. **扩展 `MANTINE_THEME` 动作语义**：在 [mantine-theme.ts](../../../web/src/lib/mantine-theme.ts) 定义 `Button` 与 `ActionIcon` 的 `varsResolver` / `data-intent="primary|secondary|danger|icon"` 样式映射，使业务页只传语义属性（`variant="filled" color="green"` / `variant="default"` / `variant="light" color="red"`），不再叠写 `.tc-btn` 与内联 `style`。
2. **抽取 `PageHeader` 共享布局（`web/src/components/PageHeader.tsx`）**：统一 `page-title`、帮助链接、右侧动作槽与移动端换行契约，率先在 `SettingsShell.tsx`、`Integrations.tsx`、`Users.tsx`、`Trends.tsx` 落地。
3. **色值单源校验增强（N5b）**：保留首帧脚本与 CSP 哈希；补充静态校验脚本或 Vitest 断言 `styles.css` `[data-accent]` 块与 `theme.ts` `ACCENT_VALUES` 逐字一致，并收敛冗余变量引用。
4. **弹层焦点回归**：对 `Modal.tsx` 与 `useDialogLayer` 补充嵌套弹层（如 `EntityEditor` 内嵌 `FlowAttachDialog` / `ConfirmDialog`）的键盘 Tab 闭环与 Escape 回退测试后，再决定是否恢复 Mantine 原生焦点管理。

---

### FE-P2（P1）：巨型组件与重复面板拆分

#### 1. 拆分 `EntityEditor.tsx`（3,709 行）

| 拆分目标模块 | 职责边界 | 从 `EntityEditor.tsx` 剥离的内容 |
| --- | --- | --- |
| `web/src/lib/use-entity-dirty-guard.ts` | 表单 + Flow 子树脏状态追踪、提交快照与离开拦截 | `:1014-1033, :1087-1100` 的 `cleanMirror`、`pendingClean`、`flowPayloadCleanRef`、`useBlocker` |
| `web/src/components/EntityEditorLayout.tsx` | 通用页头、权限拒绝态、保存/删除/取消页脚、确认弹窗 | `:2305-2360` 的 `footer`、`offers-read-denied` 与确认框 |
| `web/src/pages/entities/CampaignEditorWorkspace.tsx` | Campaign 表单 tabs、关联 Flows 表、Tracking 预览、MAB | Campaign 专属分支、`:1460-1546` 的关联突变 |
| `web/src/pages/entities/FlowEditorWorkspace.tsx` | Flow schema 模式、落地页/Offer 池、Bot UA、监控草稿与恢复 | Flow 专属状态机（`schemaRows`/`landingPool`/`offerPool`/`monitoringDrafts`） |
| `web/src/pages/entities/OfferEditorWorkspace.tsx` | Offer 设置/Values、容量状态、权限读写隔离 | `offersReadable`/`offersWritable` 守卫与 Offer 子表单 |
| `web/src/pages/entities/LandingEditorWorkspace.tsx` | Landing ZIP 上传/预览、外链重定向校验、路由面板、模拟器 | `zipQ`/`upload` 与 Landing 专属面板 |
| `web/src/pages/entities/StandardEntityWorkspace.tsx` | `sources`、`networks`、`domains`、`groups` 标准配置编辑器 | `PAGE_EDITOR_ENTITIES` 公共配置渲染与对应连接器面板 |

#### 2. 拆分 `MantineEntityList.tsx`（2,932 行）

| 拆分目标模块 | 职责边界 | 保留契约 |
| --- | --- | --- |
| `web/src/lib/use-entity-list-query.ts` | URL 参数解析、防抖搜索、分页、排序、筛选与 `listQueryKey` | 与 `queryKeys.entities.list` 完全同源；保留 `scopeActionable` 防抖门控 |
| `web/src/components/EntityBulkActionBar.tsx` | 行选状态、批量改组/启停/克隆/删除与 `unresolved` 对账阻断 | 保留 500 条分片提交与 `409` 引用冲突详情展示 |
| `web/src/components/OfferCsvImportButton.tsx` | Offer CSV 文件选择、dry-run 预览弹窗与分片确认导入 | 保留 `offers-import-csv` / `offers-csv-input` `data-testid` |
| `web/src/components/MantineEntityList.tsx`（瘦身壳） | 组合以上 hooks 与 `TcDataTable`，只负责列装配与展示 | 列顺序与宽度的 `localStorage` 持久化键保持不变 |

#### 3. 合并连接器面板公共壳

- 新建 `web/src/components/ConnectorPanelShell.tsx`：抽取 [SourceCostConnectorPanel.tsx](../../../web/src/components/SourceCostConnectorPanel.tsx#L345-L418) 与 [NetworkConnectorPanel.tsx](../../../web/src/components/NetworkConnectorPanel.tsx#L337-L410) 共用的 `draft` 草稿覆写、`StoredCredentialBadge`、4 按钮动作栏（Save / Preview / Sync & Apply / Balance）与结果横幅；流量源（`secretRef`/`usernameRef`/`currency`）与联盟网络（`offersUrl`/`conversionsUrl`/`updatePolicy`）各自只传表单字段插槽与 mutation 配置。

---

## 二、33 个业务页面模块分批重构清单（`FE-P3`）

按 `web/src/pages/` 实际 33 个 TSX 模块（另含共享列表 `MantineEntityList` 与路由别名）分 7 批渐进重构，每批对应独立可回退 PR：

| 批次 | 页面模块（33 个全覆盖） | 重点重构动作与保留边界 | 必过验收用例（375px & 1440px） |
| --- | --- | --- | --- |
| **Batch 1：外观与应用壳（6）** | `AppearanceSettings.tsx`、`SettingsShell.tsx`、`SettingsPage.tsx`、`BrandingSettings.tsx`、`Login.tsx`、`NotFound.tsx` | `AppearanceSettings` 已完成 `A1`；`SettingsShell` 接入 `PageHeader` 与 Mantine `Button`；`SettingsPage` 保留 `audit` 独立查询守卫；`Login` / `NotFound` 保持零管理端依赖与轻量首屏包 | `e2e/theme.spec.ts`、`e2e/shell.spec.ts`、存储只读同步、登出重登、404 深链、匿名页无管理 API 请求 |
| **Batch 2：数据工作台（5）** | `ClickLog.tsx`、`ConversionLog.tsx`、`maintenance/Logs.tsx`、`maintenance/S2SLogs.tsx`、`reports/ExportedReports.tsx` | `ClickLog` 与 `ConversionLog` 已共享 `LogToolbar`（`A2`）；继续将列选择/导出状态抽为 `useLogExport`；修复 `Logs.tsx` 预取 `revision` 失配并统一 `Modal` 清理确认；`S2SLogs.tsx` 对齐共享分页与筛选工具栏 | `e2e/click-log.spec.ts`、`e2e/conversion-log.spec.ts`、`e2e/log-query-lifecycle.spec.ts`、游标/刷新/返回历史不丢筛选与快照 |
| **Batch 3：实体工作台（1 + 8 路由）** | `EntityEditor.tsx`（及共享列表 `MantineEntityList.tsx`，展开 `campaigns`、`offers`、`flows`、`landings`、`sources`、`networks`、`domains`、`groups`） | 按 `FE-P2` 拆分为 5 个域工作区与 3 个列表组件；`StandardEntityWorkspace` 集成 `ConnectorPanelShell`；写后失效全部走 `refreshEntityCache` | 8 个实体各自的新建→编辑→克隆→批量启停/改组→归档/恢复→重开验证、未保存离开拦截、`409` 冲突提示 |
| **Batch 4：数据分析（3）** | `Dashboard.tsx`、`CreateReport.tsx`、`Trends.tsx` | `Dashboard` 精简 7 查询瀑布，复用 `queryKeys.dashboard`；`CreateReport` 与 `Trends` 共享日期/筛选工具栏与 `TcDataTable` 动作按钮；统一多币种提示与空/部分态展示 | 看板、自定义报表、趋势同数据集聚合口径一致；URL 状态与浏览器前进/后退；无控制台错误与横滚 |
| **Batch 5：交易与集成（5）** | `maintenance/ImportConversions.tsx`、`settings/ConversionTypes.tsx`、`Integrations.tsx`、`IntegrationDetail.tsx`、`settings/CustomMetrics.tsx` | `Integrations` 迁移至 TanStack Query；`ImportConversions` 保留同步单飞锁与代数（`generation`）续传机制，仅替换外层按钮/表格表现层；`ConversionTypes` / `CustomMetrics` 统一 Mantine `Modal` 表单校验 | CSV 干跑预览→分片续传→中断恢复；CAPI 保存/测试/同步；负值退款与同 `tid` 幂等展示 |
| **Batch 6：身份与系统配置（7）** | `Users.tsx`、`users/ApiKeysModal.tsx`、`settings/MainSettings.tsx`、`settings/PrivacySettings.tsx`、`settings/BotSettings.tsx`、`settings/GeoDbs.tsx`、`maintenance/GeoProfiles.tsx` | 统一 Mantine 表单控件与 `PageHeader`；`Users` 与 `ApiKeysModal` 保持密钥仅创建时回显一次、最后管理员保护；`PrivacySettings` / `BotSettings` / `GeoDbs` 保留服务端 fail-closed 授权与锁冲突 409 提示 | 权限切换与 403 拦截、API Key 生成/吊销不回显明文、地库更新锁冲突提示、时区/币种保存即生效 |
| **Batch 7：运维、审计与审批（6）** | `maintenance/Archive.tsx`、`settings/Monitoring.tsx`、`settings/SystemSettings.tsx`、`settings/SettingsAudit.tsx`、`settings/AlarmRulesSection.tsx`、`settings/OptimizationProposalsSection.tsx` | 统一危险操作二次确认（`ConfirmDialog`）与状态徽标；`OptimizationProposalsSection` 保留审批过期/目标变化阻断语义；`Archive` 保留全局清理后的 `refreshEntityCache(qc)` 全量失效 | 归档恢复与清理、监控 RUM 读回、审计列表独立权限、告警规则 CRUD 与提案审批并发冲突拒绝 |

---

## 三、跨平面核心业务流程重构实施步骤（`BF-1` – `BF-6`）

### BF-1（P0）：点击接入、纯决策与副作用分离

1. **抽离路由数据源端口（`B09`）**：新增 `src/lib/routing-config-port.ts`，定义 `RoutingConfigPort.load(campaignId, readMode)`，分别封装 D1 `LiveConfig` adapter 与 KV 旧快照 adapter，消除 [click.ts:558-602](../../../src/routes/click.ts#L558-L602) 中的数据源判别逻辑。
2. **统一常规轮换与纯决策用例（`B01`、`B10`）**：
   - 将 [click-flow-select.ts](../../../src/lib/click-flow-select.ts) 升级为唯一的 `selectRegularFlow<T>` 所有者，[evaluator.ts](../../../src/core/click-kernel/evaluator.ts) 与路由层直接调用；
   - 将 [click.ts:1439-1686](../../../src/routes/click.ts#L1439-L1686) 的 `selectFlow` 拆为纯函数用例 `evaluateClickDecision`（接收预加载配置、计数与输入，返回候选 Flow、原因与是否需要绑定/预留）和真实请求适配器 `executeRealClickEffects`（执行 DO `selectVisitorFlow`、`reserveFlowClick`/`releaseFlowClick`、跨 Campaign 转走退还与 AE 写入）。
3. **收敛 v2 交付运行时底座**：抽取 `src/lib/delivery-runtime-core.ts` 统一 [independent-runtime.ts](../../../src/lib/independent-runtime.ts) 与 [landing-delivery-runtime.ts](../../../src/lib/landing-delivery-runtime.ts) 的关联 Flow 查询、目标可用性校验、宏白名单校验与 AE 进度上报；抽取 `src/lib/landing-macro-contract.ts`（`B03`）统一宏语法与安全转义边界。
4. **验证门禁**：复用并扩展 `click.test.ts`、`click-cap-refund.test.ts`、`click-transfer.test.ts`、`click-delivery.test.ts`、`simulate.test.ts`、`click-kernel-canary.test.ts` 与 `click-kernel-shadow.test.ts`，确保相同种子路由结果一致、模拟/影子 0 副作用、转走与失败 100% 退还名额。

### BF-2（P0）：转化入账、批量导入与对账事务统一

1. **抽取原子事务组装器（`B02`）**：在 [conversions.ts](../../../src/lib/conversions.ts) 实现 `executeConversionCommit(db, plan)`，固定 `[primary, outbox?, ...capacity, contextJob, attribution, persisted]` 批处理顺序，返回命名结果位点，消除 `batch.at(-1)` / `batch.at(-2)` 隐式下标。
2. **保留双策略接口**：`writeConversion`（导入 `DO NOTHING`）与 `writePostbackConversion`（回传同 `networkScope` 状态迁移与版本递增）仅传入各自的 `primary` 语句与结果解析器。
3. **跨端契约对齐**：确保前端 `ImportConversions.tsx` 分片提交（≤200 行）、`ConversionLog.tsx` 状态历史抽屉与后端 `conversions` / `conversion_status_history` 字段定义在 `shared/` 下单一来源。

### BF-3（P0）：四层配置缓存、发布与精准失效闭环

1. **统一本地读/单飞/栅栏底座（`B11`、`N7`）**：让 [live-config-cache.ts](../../../src/lib/live-config-cache.ts) 与 [offer-capacity-cache.ts](../../../src/lib/offer-capacity-cache.ts) 复用已加 pending flight 栅栏的 `TieredCache` / `CachedReader`，替换各自手写的 `Map` + `memoSwrRefreshInFlight` + `inFlight`。
2. **保留域一致性策略**：`live-config` 保留全局版本 + Campaign `epoch` 检验；`offer-capacity` 保留高水位 `>= 90%` 缩短 TTL 且禁 SWR 策略；`CachedReader` 仅提供统一机制，不替业务做失效授权。
3. **写端发布收口**：在 [admin.ts](../../../src/routes/admin.ts) 与 [flow-drafts.ts](../../../src/lib/flow-drafts.ts) 抽取 `publishConfigChanges(env, entityName, changedIds)`，统一 KV 投影同步、epoch/version 递增、Host 策略缓存清理及失败日志结构。

### BF-4（P1）：统计报表、V1 端口与前后端查询对齐

1. **统一 D1 转化汇总 SQL**：将 [report.ts:293-312](../../../src/lib/report.ts#L293-L312) 的 `conversionsSummarySql` 与 [v1-ports.ts:167-183](../../../src/lib/v1-ports.ts#L167-L183) 的 `buildD1SummarySql` 收敛为同一 SQL 构建器（参数化是否包含 `revenue_rebill`、`until` 与 `campaignId`），保证管理端与 `/api/v1/overview` 财务口径同源。
2. **统一 AE 数值解析**：提取 `src/lib/progression-values.ts`（`B06`）替代 4 处重复的 `record`/`numeric` 函数。
3. **前后端缓存键对齐**：落地 `FE-P0` 的 `queryKeys` 工厂，使 Dashboard、CreateReport、Trends 与日志页预取、刷新、前进/后退缓存行为可预测。

### BF-5（P1）：管理生命周期与外部连接器标准化

1. **应用服务下沉**：将 [admin.ts](../../../src/routes/admin.ts) 中的对象创建/更新/批量启停/归档恢复管线抽为应用服务，统一校验、生命周期冲突守卫（`409 references`）、D1 bookmark 会话传递与缓存发布。
2. **连接器内外同构**：后端落地 `src/modules/connector-shared/`（`B08`）统一 JSON 读取、数值清洗与 `preserveLastSync`；前端落地 `ConnectorPanelShell` 统一流量源与联盟网络面板交互。

### BF-6（P0）：环境基线修复与 Cloudflare 受控渐进发布

1. **修复 Windows `workerd` 基线（`N1`）**：逐一排查并修复 `alarm-rules-store.test.ts`、`conversion-history-workerd.test.ts`、`offer-capacity-d1.test.ts`、`assets-navigation.test.ts`、`click-offer-values-workerd.test.ts`、`click-attribution-workerd.test.ts`、`click-context-workerd.test.ts` 在本地 `workerd` 的 D1/DO 初始化失败，使全量 `npm run test` 达到 `exit 0`。
2. **受控渐进发布接线（`N2b`）**：将 [cf-gradual-deploy.mjs](../../../ops/scripts/dev/cf-gradual-deploy.mjs) 的分组对照证据校验、[perf-quota-probe.mjs](../../../ops/scripts/ci/perf-quota-probe.mjs) 的 `x-cf-version-id` 采集与 [release-record.mjs](../../../ops/scripts/ci/release-record.mjs) 的过渡期灰度状态接入唯一受控入口 [local-deploy.mjs](../../../ops/scripts/dev/local-deploy.mjs)，完成 `versions-progressive.mjs` 调用方清点与互斥锁演练前，禁止绕行放量。

---

## 四、统一验收矩阵与当前规划 TODO

### 验证与交付门禁（每批执行）

- **前端切片**：`npm run typecheck` + 目标 ESLint/Prettier + 相关 Vitest + Playwright `npm run test:e2e -- <spec> --workers=1 --retries=0`（同时覆盖 `375px` 与 `1440px`、深浅色、中英文、键盘操作与网络请求数对照）。
- **后端切片**：先写 RED 对照断言 → 最小修改转 GREEN → 运行直接测试与全部调用方套件 + `npm run typecheck` + `npm run lint` + `git diff --check`。
- **文档与结构扫描**：每次重构合入后重跑 `pwsh -File ops/scripts/dev/review-inventory.ps1` 与 `node ops/scripts/dev/review-backend-duplicates.mjs` 核验重复点净减少且未引入新平行实现。

### 规划待办队列（投影至总计划运行队列）

- [x] **FE-P0a**（R15，2026-12-14，分支 `refactor-fe-p0a-query-keys`，代码提交 `e3dd9eaa` + 评审修复 `653a55a6`，PR #1496，基线本地 main `5d07d6a3`）：新建 `web/src/lib/query-keys.ts` 工厂（含 `session.me`、s2s、maintenance）；`prefetch.ts` 移除 `/reports/clicks`、`/reports/conversions`、`/maintenance/logs` 的无法命中数据预取（保留 chunk 预载与 `revision`），8 个实体列表改为 `defaultEntityListQueryParams` 精确对齐 Mantine 默认首屏键（offers/campaigns 带 `sessionIdentity`，campaigns `flowCounts` 读取同一列状态；offers 预取需已缓存读权限，queryFn 复核身份），有查询串的深链只预加载 chunk；offers 详情预取补身份键与权限守卫；S2S 默认筛选收敛到 `shared/postback-log.ts`；ClickLog/ConversionLog/Logs/S2SLogs/MantineEntityList/EntityEditor 接入工厂。验证：新增测试先失败（exit 1），相关 Vitest 8 套 88/88、`npm run typecheck` exit 0、`npm run lint` exit 0（188 warnings、0 errors）、Prettier/`git diff --check` exit 0、`npm run build` + `check:bundle` exit 0（entry gzip 149.75/200 kB）。独立评审无 Critical，Important 4 项已处理；未做 Playwright 悬停→点击请求数对照，留作浏览器验收。
- [x] **FE-P0b1**（R16，2026-12-14/15 Asia/Shanghai，分支 `refactor-fe-p0b-integrations`，代码提交 `7cdc57da` + 评审修复 `ceacee20` + 浏览器失败路径测试 `4b4200f2`，PR #1499，基于 FE-P0a `ed0ceb78`）：`Integrations.tsx` 迁至 TanStack Query（`useQuery(queryKeys.integrations.capiStatus())` + save/test/dispatch `useMutation`）；新增 `web/src/lib/integrations-capi.ts` 集中 CAPI 类型/空草稿/状态归一化/API，保留按平台 busy/notice、草稿覆盖、加载/错误/禁用条件、data-testid 与 token 不提交；PUT 响应缺 google token/logs 时通过 `normalizeCapiStatus(response, previous, platform)` 保留既有缓存与其它平台配置，避免保存后错误降级。验证：RED 先失败（exit 1）；相关 Vitest 7 套 70/70、`npm run typecheck` exit 0、`npm run lint` exit 0（186 warnings、0 errors）、`npm run build` + `check:bundle` exit 0（entry gzip 149.74/200 kB）、Playwright `e2e/integrations-capi.spec.ts` 6/6 exit 0（含新增加载失败/保存失败草稿保留）。独立复核无 Critical；I1（PUT 缺 token/logs 覆盖缓存）已修复并加单测；组件级 hook 测试受仓库无 DOM 测试渲染器限制，以纯状态单测 + Playwright 集成用例覆盖，剩余 UI hook 测试缺口记录。
- [x] **FE-P0b2**（R17，2026-12-16 Asia/Shanghai，分支 `refactor-fe-p0b2-dashboard`，基于 `3ace3a02` 合并主线 `1bbb887f`，提交 `3f720da4` + `8bc38471`，PR #1581）：`Dashboard.tsx` 查询键全部接入 `queryKeys` 工厂（bootstrap/campaigns/summary/series/compareSeries/recent/panel/all）；提取 `web/src/lib/dashboard-query-policy.ts`（`dashboardStandalonePlan` 决定各 section 独立降级查询、`resolveBootstrapSection`），替换内联 `useStandalone*` 条件并配 10 个先红后绿单测；移除 `useEffect` 回灌 `setQueryData(["dash","campaigns"])`，campaigns 查询以 bootstrap rows 为 `initialData` 并归一化 `CampaignOption[]`；`entity-cache.ts` 失效与 `useIsFetching` 改用工厂键；dashboard-clock e2e 补 `/api/rum` mock。验证：RED exit 1；相关 Vitest 7 套 86/86；typecheck exit 0；full lint exit 0（207 warnings、0 errors）；build + bundle exit 0（entry gzip 162.56/200 kB）；Playwright dashboard-state/clock/recent-fields 18 例 15 通过、3 失败（既有：baseline `1bbb887f` 同 3 例失败）；独立评审无 Critical；I1 已补 e2e 断言（第二次 bootstrap include_campaigns=0 且下拉保留非当前 Campaign，1/1 exit 0），M3/M4 已补键测试与注释；M1/M2 为既有问题登记后续。
- [x] **FE-P0b3**（R18，2026-12-16 Asia/Shanghai，分支 `refactor-fe-p0b3-identity`，基线 `origin/main` `8ab37dbd`）：新增 `readEntityDetail`/`writeEntityDetail`（offers 缺 `identity` 写入抛错）与 `queryKeys.entities.relationList`（offers 列表/详情键带 `sessionIdentity`，queryFn 复核身份）；`EntityEditor` 的 campaign 自动命名与详情预览改 identity-aware 读；`RelationSelect` 列表/详情键与创建写缓存接入工厂；失效收口：campaign 保存删除冗余 `tracking-link-base` 失效（`refreshEntityCache` 已覆盖 `["campaign"]` 前缀，单测证明）、source 复用改 `refreshEntityCache("sources",[id])`、flow association 改 `refreshEntityCache("flows")`、networks postback key 改 `refreshEntityCache + 显式 active refetch`。验证：RED 3 例先失败 exit 1；相关 Vitest 5 套 52/52（entity-cache/query-keys/prefetch/dashboard-query-policy/integrations-capi）；typecheck exit 0；full lint exit 0（210 warnings、0 errors）；build+bundle exit 0；`e2e/offer-permissions.spec.ts` 35 例 33 通过/2 失败（2 个既有失败在 `origin/main` `8ab37dbd` 同样复现；RUM 遥测从写计数排除后 24 个相关失败转绿）。
- [x] **FE-P1a**（R19，2026-12-16 Asia/Shanghai，分支 `refactor-fe-p1-page-header`，基线 `origin/main` `f4967f30`，合并主线 `dc043650`；提交 `c1e5be3e` + `2e7d5e2b` + `ca6b8465`，PR #1595）：抽取 `web/src/components/PageHeader.tsx`（`page-title` + 帮助 + 行内控件 + 右侧动作槽，允许页面覆盖行/标题/动作槽布局类，保留唯一 `h1.page-title` 契约），落地 `SettingsShell`/`Integrations`/`Users`/`Trends`，删除 4 页共 7 处内联标题行；N5b 把 `ACCENT_VALUES` 的 accent/link/focusRing 与 styles.css 四主题 × 三 accent 逐字等值断言，新增 `darkHc` 覆盖并修正 blue dark-hc `#4cc3ea/#8ac2ff` 漂移，`conditional-format` dark-hc 对比度门禁同步。验证：RED exit 1；Vitest 7 套 176/176；typecheck exit 0；full lint（已提交 HEAD + DESIGN_GATE_BASE）exit 0（210 warnings、0 errors）；build+bundle exit 0；Playwright peripheral `trends-toolbar` 6 + `shell` 47（53 例首轮 44 通过，8 例瞬时超时复跑通过，`shell 375px` topbar 基线同败）、core `integrations-capi` 6/6、audit `design-system-audit` 4/5（mobile-320 超时复跑通过）及行为用例 `settings` Users member 1/1、`a11y-contrast` 帮助链接 1/1、`shell-i18n` Integrations 2/2、`i18n-core` follow-up 2/2、`settings-responsive` main/system/branding 3/3。独立评审无 Critical：I1/I2 已补跑 core/audit/peripheral 行为用例，I3 已记录最终 SHA 与 design-gate 修复，M1/M2/M3 已修，M4/M5 记录为既有/有意。
- [x] **FE-P1b**（R20，2026-12-16 Asia/Shanghai，分支 `refactor-fe-p1b-actions`，基线 `origin/main` `c96c5675`，合并主线 `38dfee49`；提交 `5b4e6511`/`20449c49`/`c69f2839`，PR #1600）：`mantine-theme.ts` 收口动作意图——`tcButtonVars` 覆盖 primary（默认 filled / `color=green`，保留 `action-primary`）、secondary（`variant=default`）、danger 实底（`filled+red`）与柔和（`light+red`，hover 90/10 混合保 AA）；新增 `tcActionIconVars` 并注册 `ActionIcon`（`default` / `light|default+red`，`subtle` 零影响）；`SettingsShell`/`SettingsPage`/`BrandingSettings`/`Integrations`/`Users`/`Trends` 共 12 处迁至 Mantine `Button`/`ActionIcon` 语义属性（`.tc-btn` 行 155→143；`Login` 保持零 Mantine 依赖）；新增 `action-intents.test.ts` 15 例（映射/接线/12 处控件属性守卫）。验证：RED 13 失败/2 通过 exit 1；Vitest 7 套 168/168；typecheck exit 0；full lint（已提交 HEAD + DESIGN_GATE_BASE）exit 0（211 warnings、0 errors）；build+bundle exit 0；Playwright core `integrations-capi` 6/6、peripheral `settings` 定向 13 例 10 通过（1 例复跑通过；2 例基线同败）、audit `a11y-contrast` 定向 16/16（含 Settings Save 四主题 axe 与 computed、/campaigns 四主题、logs dark/dark-hc）、`settings-responsive` 3/3、`trends-toolbar` 6/6、`i18n-core` 2/2、`shell-i18n` 2/2、`design-system-audit` 5/5。评审无 Critical：I1 hover AA 已修并加守卫，I2 全局 remap 已声明并补 dark/dark-hc axe，I3 守卫加强，M1/M2/M4/M5 记录或修正。
- [x] **FE-P1c**（R21，2026-12-16 Asia/Shanghai，分支 `refactor-fe-p1c-flow-actions`，基线 `origin/main` `2b131864`，PR #1606，合并 `1d57a163`）：Flow 批次 3 组件 25 处手写按钮迁至 Mantine 语义动作——`FlowMonitoringPanel`（11：任务 add/run/edit/delete、reload latest、retry ×2、cancel/save、history prev/next；delete=`light+red`）、`FlowFavouriteInsert`（10：触发、`<Button component={Link} to>` 打开已插入 Flow、Done/Insert primary、Cancel/Check/Search/Retry/分页）、`FlowAttachDialog`（4：Cancel/Done、Attach primary、Search submit、Retry）；footer/`closeDisabled`/`closeIntent`/`submitting.current` 守卫保持；`.tc-btn` 生产行 143→118；`action-intents.test.ts` 扩到 19 例（3 文件级守卫 + 1 Modal 守卫、32 个控件 marker + 4 个 Modal 守卫断言、整文件禁止原生 `<button>` 残留）。验证：RED 3 个新守卫失败 exit 1；Vitest 2 套 53/53；typecheck exit 0；full lint（已提交 HEAD + DESIGN_GATE_BASE）exit 0（211 warnings、0 errors）；build+bundle exit 0；Playwright core `flow-association-cache` 6/6、peripheral `flow-attach` 3/3 + `flow-favourite-insert` 5（4/1）+ `flow-monitoring` 16（13/3，4 失败基线 `2b131864` 同败）、audit `overlay-contract` FlowAttachDialog 1/1。评审无 Critical：I1 守卫加强；I2 已记录 Button 与旧 `.tc-btn` 的尺寸/字重/动效/disabled 差异（沿用 R20 M1）及“Flow 界面仅 token 级四主题证据、未做界面级 axe/截图”的边界。
- [x] **FE-P1d**（R22，2026-12-16 Asia/Shanghai，分支 `refactor-fe-p1d-settings-actions`，基线 `origin/main` `e8ded514`，PR #1611）：设置批次 5 组件 17 处迁至 Mantine 语义动作——`CustomMetrics`（4：Add new primary、Add rule default、Cancel、Save primary）、`ConversionTypes`（3）、`GeoProfiles`（4：Retry、Create primary、Cancel、submit Save）、`ApiKeysModal`（4：Close/Copy default、Create primary、Revoke `light+red`）、`BotSettings`（2：add/remove default，保留 aria-label 与 `shrink-0`）；`.tc-btn` 生产行 118→101；`action-intents.test.ts` 扩到 24 例（+5 文件守卫、17 marker）。验证：RED 5 个新守卫失败 exit 1；Vitest 24/24；typecheck exit 0；full lint（已提交 HEAD + DESIGN_GATE_BASE）exit 0（213 warnings、0 errors）；build+bundle exit 0；Playwright peripheral `api-keys` 6/6 + `settings.spec` 定向 7/7、core `conversion-type-source` + `country-contract` 7 通过/1 失败（country-contract 基线 `e8ded514` 同败）。
- [ ] **FE-P1e**（下一轮）：继续迁移剩余 101 行 `.tc-btn`（reports/logs 批次：CreateReport、FilterDialog、Logs、ClickLog、ConversionLog、ImportConversions、Dashboard/DashboardPreferences、ExportedReports 等），逐批加 `action-intents` 守卫并跑双视口 e2e；全部清零后删除 `styles.css` 的 `.tc-btn*` 块；`Login` 公开页保持轻量，单独评估。
- [ ] **FE-P2a**：拆分 `MantineEntityList.tsx`（`useEntityListQuery` + `EntityBulkActionBar` + `OfferCsvImportButton`）与合并 `ConnectorPanelShell.tsx`。
- [ ] **FE-P2b**：按域拆分 `EntityEditor.tsx`（`useEntityDirtyGuard` + `EntityEditorLayout` + 5 个实体工作区）。
- [ ] **FE-P3**：按 Batch 1–7 逐批完成 33 个页面模块迁移与双视口浏览器对照验收。
- [ ] **BF-1–BF-6**：协同推进后端 `B04 → B05–B07 → B01/B03 → B02 → B08–B11`、`N1` 基线恢复与 `N2b` 受控发布门禁接线。
