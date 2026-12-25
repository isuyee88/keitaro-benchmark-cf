# 下一代自主盈利跟踪与三平面融合架构决策书（v2.1 · Strangler Fig）

> [!NOTE]
> **架构演进补充（2026-12-25）**：Tracker 平面已完成 Issue #1899 的**双 Worker 物理拆分**（Worker A `keitaro-benchmark-cf` 数据面 + Worker B `keitaro-benchmark-admin` 控制面）、**`livecfg:v3` 单轨解耦共享块**、**`ipdb:flat:v4` 紧凑二进制 IPDB** 与 **`ClickEventSink` 异步落盘接缝**。最新物理拓扑、参数/Secret 归属与防错配清单见 [**`docs/dual-worker-hot-path-architecture.md`**](../../dual-worker-hot-path-architecture.md)。

> **日期**：2026-12-12（Asia/Shanghai）
> **状态**：**已审批拍板（现阶段实施主线）**（融合目标态蓝图 + 反方架构评审 + 用户拍板的 3 项业务边界）
> **配套演进方向**：[`2026-12-12-next-gen-tracker-design.md`](2026-12-12-next-gen-tracker-design.md)（作为中长期目标态与后续演进方向保留；执行节奏以本决策书的 Strangler Fig 五阶段门禁为准，不做一次性 Clean-Slate 分库重建，且严禁复用已被占用的 `keitaro-benchmark-v1-*` 资源）
> **基线证据**：Tracker `main` @ `1bc32360`（生产活跃 `gh-ffda1b18` / DB `1.68.0`）；Agent Hub 活跃 `c64c2963`；EmDash `dongtaiworkers-emdash` 活跃 `b1b465a5`；`keitaro-benchmark-v1` 活跃 `75f1f03d`（仍绑定 `tracker-api.isuyee.com` 与 v1 资源，禁止直接覆盖）。

---

## 1. 最终架构总纲与核心取舍

**核心路线：保唯一权威账本单写 + 分层绞杀换核（Modular Strangler Fig）**。

1. **绝不复用已被占用的 `keitaro-benchmark-v1-*` 资源**，也**不一次性分库大爆炸重建**；在现役权威库 `keitaro-benchmark-db` 上严格 `expand-only` 演进，保持单写权与 `|A − F| = 0` 原子事务（`src/lib/conversions.ts`）。
2. **复用并加固已有三平面资产**，而不是推倒重造第二套 Agent / 审批 / Binding：
   - **Tracker 平面** (`keitaro-benchmark-cf`)：唯一路由裁决、唯一归因与利润账本、对外标准 5 组 `/api/v1/*` 契约 + 最小权限作用域令牌。
   - **编排与飞书平面** (`cloudflare-agent-feishu`)：复用现有 `KEITARO` Service Binding、`LOADER` Code Mode、`ApprovalStore`、`ThinkWorkflow`、`ApprovalExecutionWorkflow`、`AI Gateway`，补齐安全与资金护栏。
   - **内容与着陆页平面** (`dongtaiworkers-emdash` / `liveandletsfly-emdash` / `shopathouse-emdash`)：专注内容渲染与公共页面边缘缓存，逐步收敛 `/go` 双账，与 Tracker 共享同一归因契约。
3. **严格遵守 8 条 P0 生产红线**：
   - 商业交易归属按点击生命周期固定，绝不靠版本随机百分比分账；
   - 公开回传默认同步 D1 原子落库 + outbox，Queue 仅负责出站派发；
   - 原始上下文、最小归因、交易/订阅关系三分离，防止长周期首单与续费丢失；
   - Flow 点击硬上限、Offer 转化 Cap、媒体日预算三本账独立仲裁；
   - 自动优化必须过**数据完整度与收益成熟度前置闸门**，且“媒体暂停”必须回读媒体确认；
   - Code Mode 沙箱只读分析 + 产计划，服务端确定性策略硬校验、资金原子预占、`APPROVAL_POLICY_MODE=enforce` 且 fail-closed；
   - 彻底移除任何“审核爬虫分流伪装页（Cloaking）”；AI Gateway 默认 `cf-aig-collect-log-payload: false`（留元数据/成本/证据引用，不存原始敏感正文）；
   - 前端先修数据层（预取键对齐 + Dashboard bootstrap 复用），再凭真实 RUM（CWV P75）与买手任务耗时对照决定是否换组件库。
4. **全程贯穿的三项工程硬纪律（用户补充强化）**：
   - **单一事实源（SSOT）**：能力声明、指标/维度枚举、错误码、写操作头规范与埋点事件 Schema 只定义一次（收敛在共享契约/领域模块），路由、客户端、监控与文档全部消费同一真源，杜绝多处硬编码漂移。
   - **端口与适配器（Hexagonal / Ports & Adapters）**：核心业务规则与编排只依赖最小抽象端口接口（如 `AnalyticsPort`、`CostIngestPort`、`TelemetryPort`），Hono 路由、D1、KV、AE、外部平台连接器与 RPC 均为可替换适配器，确保 Phase 3 换核与单元测试零侵入解耦。
   - **关键节点与性能验证前置埋点**：在每个新接口与关键业务节点（鉴权、查询/回源、质量闸门裁决、幂等校验、原子写入、外部写回读）默认内建轻量埋点（标准 `Server-Timing` + 结构化无敏感观测事件，含阶段耗时 ms、命中/重放态、质量阻断码与 `actorTrace`），确保 Phase 2/3/4 的性能与盈利验收有可核验的一手数据，绝不事后补洞。
   - **最小化点击性能与 Workers 额度红线（硬验收底线）**：
     - 客户端 302 首跳 **`P95 < 150ms`**（挑战目标 `120ms`，地区 × 路径 × 冷热分组验收）；
     - 热路径缓存命中率 **`> 98%`**（区分 L0 内存 / L1 Cache API / KV / D1 回源并由埋点实证，不允许合并统计）；
     - 除去后台管理请求外，点击链路 Cloudflare Workers 额度消耗严格控制在 **`≤ 2 req/click`**（按[跨仓验收方案 §3](../plans/2026-12-12-phase1-cross-plane-wiring.md)核对实际计费入站；DO、KV、D1 与缓存分层另报，严禁以耗时推算账单）。

---

## 2. 用户已拍板的 3 项业务边界（不可擅自更改）

| # | 业务边界 | 已确认规则 |
|---|---|---|
| **B1** | **Phase 2 首个闭环靶场** | **PropellerAds**（流量源） × **Impact 或 PartnerBoost**（联盟） × **`dongtaiworkers-emdash` (`em.isuyee.com`)**（内容/落地页） × **1 个可控预算隔离 Campaign**（配对照组）。 |
| **B2** | **自动建 Campaign 启停策略** | **两档制**：① 常规规则新建默认保持 **`paused`**，推飞书战报卡供一键启投；② 仅命中**白名单模板 / 已验证盈利克隆**且**剩余账户日新增敞口充足**时，允许自动 `active` 并立即推战报（所有低效 Zone/PubID 自动暂停含媒体回读；所有删除类操作一律强制飞书精确审批）。 |
| **B3** | **存量 PR 与旧目标处置** | **只合并 Phase 0 止血必需项**（`#1284` RUM AE 协议修复）；`#1281`、`#1285`、`#1287` 及旧目标 `#1148/#881/#1185` 暂停增量修补，全部研发精力集中到本 5 阶段主线。 |

---

## 3. Phase 0 现场核查基线（2026-12-12 实测事实）

1. **生产 `capture` 授权状态**：`progression_capture_deployments` 中存在唯一活跃生产记录 `a7723137`（`vid=0ab7dad7` / `gh-ffda1b18`，`verified_at=2026-12-11T22:22:31Z`，`revoked_at=NULL`）；部署 `48882765418` 失败回退后生产授权已恢复至 `ffda1b18`。
2. **线上实际规模（模拟生产库）**：`campaigns=6`, `offers=9`, `flows=86`, `sources=27`, `networks=48`, `conversions=83`, `zone_conv_hourly=0`, `external_api_keys=0`。
3. **三平面域名与绑定真相**：
   - `keitaro-benchmark-cf`：`p.isuyee.com`, `diy.isuyee.com`, `t3.isuyee.com`, `top.isuyee.com`, `diy.suyee.org`, `p.isenmy.com`；
   - `keitaro-benchmark-v1`：`tracker-api.isuyee.com`（活跃，绑 v1 D1/KV/R2/Queue，禁止挪用）；
   - `cf-tracking`：`t.isuyee.com`, `go.chuanfly.com`, `go2.suyee.org`, `go2.isenmy.com`（待 Phase 4 淘汰）；
   - `cloudflare-agent-feishu`：`agent.isuyee.com`, `feishu.isuyee.com`（线上变量当前为 `APPROVAL_POLICY_MODE=shadow`、`AGENT_CORE=legacy`、`TRACKING_BASE=https://t.isuyee.com`、`APPROVAL_MAX_AUTO_DAILY_BUDGET=500`）。
4. **已定位的 3 处立刻可修的架构断层**：
   - **断层 A（鉴权过宽）**：`external_api_keys` 仅允许单一 `read:overview` scope，致使 Hub 的 `keitaro.js` 被迫使用共享 `ADMIN_JWT_SECRET` 自签超级管理员 JWT。
   - **断层 B（多币种口径分裂）**：`src/lib/report-metrics.ts` 已用 `COALESCE(revenue_account, revenue)`，但 `src/lib/report.ts`（`conversionsSummarySql`）、`src/lib/reconciliation.ts`（`I1`）与 `src/lib/capi.ts` 仍直接消费原币 `revenue`/`payout`，且缺汇率时未向调用方显式标明 `fxComplete=false`。
   - **断层 C（优化器缺生产数据源）**：`zone_conv_hourly` 表已有但生产库为 0 行，仓内无生产写入方；`optimizer-engine.ts` 只改 Tracker 黑名单，且未检查成本覆盖度与收益成熟度。

---

## 4. 五阶段实施总览与验收门禁

| 阶段 | 核心交付 | 硬验收标准（不通过不进下一阶段） |
|---|---|---|
| **Phase 0（止血与基线）** | 合入 PR #1284（RUM 修复）；落地本决策书与 Phase 1 实施计划；封存旧 PR 干扰 | #1284 合入且生产 RUM 真实回读非空；三平面线上基线登记完备 |
| **Phase 1（唯一账本 + 三平面最小契约）** | ① 扩展 `external_api_keys` 多作用域（`agent:read` / `agent:operate` / `agent:delete`）+ 写操作三件套（`Idempotency-Key`/`X-Dry-Run`/`X-Actor-Trace`）+ `revisions`；② 统一多币种汇总/报表/CAPI/对账口径 + 显式 `fxComplete` & `costCoverage` & `maturityStatus`；③ 开放 `/api/v1/capabilities`、`/api/v1/analytics/query`、`/api/v1/costs/ingest`、`/api/v1/entities/:type`、`/api/v1/audit/:runId`；④ 改造 Hub `keitaro.js` 切最小权限 key & EmDash `/go` 桥接首站试点 | 同一多币种+续费+退款样本在 Web / `/api/v1/analytics/query` / 飞书三处误差 = 0；`agent:read` 调写接口必 403；并发两访客走 EmDash `/go` 归因绝不串号 |
| **Phase 2（单切片自主盈利实盘）** | PropellerAds × (Impact/PB) × `dongtaiworkers-emdash` × 1 隔离 Campaign；Hub 强制 `APPROVAL_POLICY_MODE=enforce` + fail-closed + 账户日总敞口护栏 + 媒体回读确认 + B2 两档建计划；先 7 天影子/回放，再有限预算实盘 + 对照组 | 未批准删除 = 0；超时重复加预算 = 0；媒体未停报成功 = 0；对照组验证自动化成熟净贡献 ≥ 人工基准 |
| **Phase 3（点击热路径模块化换核）** | 单键编译快照路由内核（ESLint 硬禁热路径 import D1）+ Flagship (`cf-track`) 熔断/业务开关 + 0 副作用影子评估 → 按 Campaign 切新点击 + 接入 `lalf`/`sah` EmDash 站 + 合格流量真 A/B Test | 地区 × 路径 × 冷热各 ≥200 样本实测 302 客户端 P95 < 150ms（挑战 120ms）；切换/回退期间 `|A − F| = 0` |
| **Phase 4（前端对照实验 & 资产收口）** | 修 `prefetch.ts` + `Dashboard` bootstrap 复用，跑 A/B/C 前端对照（RUM LCP/INP/CLS + 买手核心任务耗时）定夺是否换 UI；全量技能切离 `cftracking.js` 后退役 `t.isuyee.com`；仅当 D1 容量/并发达红线时独立新建资源迁库 | 数据驱动决策，无拍脑袋换栈；零存量功能/别名回归 |
