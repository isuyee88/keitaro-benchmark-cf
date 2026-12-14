# 下一代边缘流量跟踪与自主盈利平台架构设计（目标态演进蓝图 · Next-Gen v2）

> 🧭 **文档定位（目标态演进方向）**：本文件定义本项目的**中长期目标态架构与后续演进方向**（双平面物理边界、四层配置治理、12 个标准原子接口、精选内核复用与瘦身目标）。
> **当前落地节奏与安全红线**：不采用一次性 Clean-Slate 分库大爆炸重建，而是以 [`2026-12-12-tracker-v2-strangler-architecture.md`](2026-12-12-tracker-v2-strangler-architecture.md)（v2.1 Strangler Fig 决策书）为**现阶段实施主线与门禁基线**，通过 Phase 0–4 分阶段渐进演进，逐步向本蓝图收敛。
> **特别约束**：文中原草案提及的 `keitaro-benchmark-v1-*` 资源已被现役 `keitaro-benchmark-v1` Worker 占用，**严禁直接复用或覆盖**；后续若需独立迁库/新建资源，须另行独立命名与审批。

> **日期**：2026-12-12（定位修订：2026-12-12）
> **状态**：**生效中 — 后续演进方向与目标态蓝图**（当前执行节奏服从 v2.1 Strangler Fig 决策书）
> **定位**：面向自有联盟买量团队的**极致盈利武器**（非多租户商业 SaaS）

---

## 1. 愿景、问题根因与全局收口战略

### 1.1 为什么要 Clean-Slate 分层重建（而不是在 29 万行旧仓继续打补丁）

截至 2026-12-12 全仓实测，现役 `keitaro-benchmark-cf` 总计 **1,505 文件 / 292,578 行**（`src/` 业务 6.0 万行 + 单测 7.6 万行，`web/src/` 业务 4.6 万行 + 单测 1.2 万行，`ops/` 5.8 万行，`e2e/` 3.0 万行，83 条历史 SQL 迁移）。经过 39 轮增量修复与全平台 12 维度审计（`#1185` / `#1148` / `#881`），暴露出四类增量修补无法根治的结构债：

1. **三平面断层（核心矛盾）**：账号里已经在线上稳定运行着 **编排平面 `cloudflare-agent-feishu`**（6 角色飞书 Bot + 14 Skills + AI Gateway `agent-gateway` + ApprovalStore DO）与 **内容平面 `dongtaiworkers-emdash`**（Astro + EmDash + R2 媒体 + 边缘页缓存），但它们连的仍是上一代老旧的 `cf-tracking`（`t.isuyee.com`），而正在重构的 `keitaro-benchmark-cf`（`p.isuyee.com`）既没实现三平面约定的 `/api/v1/*` 契约，又重复自研了一整套着陆页编辑器、ZIP 托管、通知与提案系统。
2. **热路径与存储结构债**：点击路径并存 `legacy / v2 / independent / paired / progression` 多套兼容分支（2.05 万行），存在同步 D1 主库读、AE SQL 同步读、3600s 容量缓存陈旧、65,536 稀疏分片及 D1 10 GB 硬顶风险。
3. **运维与前端膨胀反噬**：`ops/` 下 2.85 万行本地发布收据/stage/floor 链屡次自卡自动部署；前端 Mantine 9（307 KB CSS）+ 存量 `.tc-*` 双轨样式 + 3,709 行 `EntityEditor.tsx` / 2,932 行 `MantineEntityList.tsx` 导致首页/日志慢且反复冲突。
4. **资金口径与自动化未闭环**：缺 `status` 误记收入、`rebill` 恒为 0、多币种混算、外部花费与内部 Campaign 映射断链；智能优化停留在“静态提案”，未形成“自主止损扩量 + 不可逆删改强审批”闭环。

### 1.2 全局收口战略与量化目标

**战略**：**不动已经跑稳的 `cloudflare-agent-feishu` 与 `dongtaiworkers-emdash` 底座，在 `keitaro-benchmark-cf` 的 `v2/clean-slate` 分支对 Tracker 做 Clean-Slate 极简换核**，原生实现三平面统一契约，彻底淘汰老 `cf-tracking`，并与 EmDash、Agent/飞书、AI Gateway、外部连接器收口为唯一盈利闭环。

| 维度 | 现役基线（2026-12-12） | v2 硬验收指标 |
|---|---|---|
| 全仓代码规模 | 292,578 行（纯业务 11.4 万行） | 纯业务 **3.5–4.5 万行**；全仓（含单测与极简 ops）**≤ 9 万行**（瘦身 ~70%） |
| 302 重定向延迟 | AE `d7` P95 ~403ms / 冷击 ~728ms | 热路径 **0 同步 D1 / 0 同步 AE SQL**；边缘耗时 **< 30ms**，客户端首跳 **P95 < 120ms** |
| 容量/停用 Offer 失效 | 最坏陈旧 3600s | **≤ 15s** 全球止流；高水位 Cap 走 DO 原子预留（0 超发） |
| 资金与报表口径 | 4 方向同时偏（缺 status/rebill/多币种/成本断链） | `\|A − F\| = 0` 原子对账；多币种实时汇率换算；`rebill`/退款/外部花费强映射 100% 入利润账本 |
| 管理端性能 | 首页/日志 >1s；Mantine CSS 307 KB；Recharts 391 KB | 首屏 JS+CSS **< 80 KB gzip**；Lighthouse **> 95**；核心导航点击命中预取 **< 150ms** |
| 发布与运维 | 269 个 `ops/` 脚本（5.76 万行），频繁卡壳 | **≤ 15 个脚本（≤ 3,000 行）**；原生 Cloudflare Versions + Flagship 灰度，**3 秒回滚** |

### 1.3 精选复用 vs 彻底淘汰清单（不丢已有心血，不背历史包袱）

- **精选抽取复用（4 块经审计验证为领先的纯内核）**：
  1. **三值过滤引擎**（~70 算子，严格 `match / no_match / unavailable`，`IS_NOT` 语义完备）；
  2. **DO 原子容量与去重分片核心逻辑**（精简重写为固定 64–256 亲和分片）；
  3. **凭据加密层**（AES-256-GCM + HKDF 双密钥轮换）与 **S2S 出站幂等队列算法**；
  4. **单函数派生指标引擎**（CR / EPC / ROI / Profit 尾行按 `Σ分子/Σ分母` 重算）。
- **彻底剥离/淘汰**：
  - 自研 LP 托管/ZIP 解压/HTML 编辑器/站点路由 → **全部交由已部署的 EmDash 平台**；
  - `legacy / v2 / independent / paired` 多轨点击分支 → **统一为唯一编译快照路由引擎**；
  - 多租户/复杂 RBAC/自研审批前端/重型通知中心 → **自用单团队 + 飞书 6 Bot 矩阵承接**；
  - 5.7 万行本地发布收据/stage/floor 链 → **Cloudflare 原生 Versions + Gradual Deployments + 金丝雀校验**。

### 1.4 复用现有 Cloudflare 账号资源（做减法收敛，不新建重复命名空间）

经只读核实账号现状（已有 42 个 Worker、13 个 D1、49 个 KV），v2 优先规范化复用以下已存在且近空/专用的基础设施：

| 资源类型 | 复用已有名称 / ID | 用途 |
|---|---|---|
| D1 数据库 | `keitaro-benchmark-v1-prod` (`51fcc122-620d-4e6e-935e-646a899fae18`，当前 290 KB 近空) | v2 干净利润账本与实体配置权威库（与老库 `keitaro-benchmark-db` 物理隔离，灰度双跑零污染） |
| D1 预览库 | `keitaro-benchmark-preview-db` (`c3ce21fc-e04f-4e53-aac8-dd92465918b`) | 分支 Preview 与 CI 远端联调 |
| KV 命名空间 | `keitaro-benchmark-v1-cache` (`a7d0e30a67b14ee18be576266d4f6ce0`) | 单键编译路由快照 `bundle:<id>`、版本指针 `epoch:<id>`、热配置 `config:runtime:v1`、OAL 配额守卫 |
| R2 存储桶 | `keitaro-benchmark-v1-archive` | >90 天历史冷归档、大导出文件、发布与灰度对账报告 |
| Queues | `keitaro-benchmark-events` (`2efd5745...`) + DLQ `keitaro-benchmark-events-dlq` (`980be608...`) | 异步转化入账、S2S 出站、CAPI 回传、成本入账与缓存失效通知 |
| Flagship App | `cf-track` (`0a29bf26-ab16-48b5-8143-da4c7a57c94d`) | 秒级全球开关、精细灰度路由、紧急熔断、AI 动态模型路由覆盖 |
| AI Gateway | `agent-gateway`（已开 Authenticated Gateway + 限流 + 日志） | 全平台 LLM 唯一入口（`/compat` 动态路由 + 5 字段 `cf-aig-metadata` 溯源） |
| 既有协作 Worker | `cloudflare-agent-feishu`（飞书编排） / `dongtaiworkers-emdash`（EmDash 内容与着陆页） | 通过 Cloudflare Service Binding 内网零延迟互联 |

---

## 2. 总体架构与仓库拓扑（方案 C：双平面边界 + 单 Worker 灰度起步）

### 2.1 四平面全景交互图

```text
                       ┌─────────────────────────────────────────────────┐
                       │         飞书 6 Bot 矩阵 (feishu.isuyee.com)      │
                       │  · L1 自动执行战报(带一键撤销) / L2 删改强审批    │
                       │  · L3 群内自然语言问答 / 早晚盈亏简报             │
                       └────────────────────▲──────────┬─────────────────┘
                                            │ 卡片/消息 │ Webhook 回调(验签)
                       ┌────────────────────┴──────────▼─────────────────┐
                       │ 编排平面 · cloudflare-agent-feishu (已有升级)    │
                       │  · Agents SDK (DO SQLite 记忆 + scheduleEvery)  │
                       │  · Code Mode 沙箱 (env.LOADER, 严格只读+出计划)  │
                       │  · 通用 DynamicExecutionWorkflow (耐久+审批+回滚)│
                       │  · AI Gateway `agent-gateway` (/compat 动态路由) │
                       └────────┬───────────────────────┬───────────┬────┘
              Service Binding   │                       │           │ Service Binding
         `TRACKER_SERVICE` RPC  │          MCP / Worker │           │ `EMDASH_SERVICE`
                                ▼                       ▼           ▼
  ┌──────────────────────────────────────────┐  ┌──────────────┐  ┌─────────────────────────┐
  │ 流量与利润平面 · keitaro-benchmark-cf v2  │  │ 外部连接器层  │  │ 内容与着陆页平面 · EmDash  │
  │                                          │  │ Connector    │  │ dongtaiworkers-emdash 等 │
  │ [Edge Plane · 热路径 0 D1]               │  │ · 流量平台(5) │  │ · Astro + D1 + R2(MEDIA) │
  │  · /c/:alias | 自定义域 | /cta/:t | /pb  │  │ · 联盟平台(5) │  │ · 着陆页 / 测评内容站     │
  │  · Flagship(cf-track) 灰度与熔断闸门      │◄─┤ · SPY/OAL    │  │ · 可视化编辑 / 模板库     │
  │  · 单键编译快照 + 亲和 DO + AE 异步遥测    │  │ · CAPI 回传   │  │ · 无重复路由规则引擎      │
  │  · 边缘 HTMLRewriter 注入 CTA 签名与宏    │◄─┼──────────────┼──┤ · 经 Service Binding 供 │
  │                                          │  └──────────────┘  │   Edge 透传或 /go 联动    │
  │ [Control & Profit Plane]                 │                    └─────────────────────────┘
  │  · Hono + Zod + /api/v1/* (12 原子接口)  │
  │  · 利润账本 D1(v1-prod) + Queue 原子写    │
  │  · 增量 Rollup + R2 冷归档 + 极轻 Web 台  │
  └──────────────────────────────────────────┘
```

### 2.2 为什么采用“方案 C（单 Worker 灰度起步 + 双平面物理模块隔离）”

- Cloudflare 原生 **Gradual Deployments（按版本百分比切流）** 作用于同一个 Worker 服务名（`keitaro-benchmark-cf`）。
- 仓库内物理隔离为独立 workspace packages，通过 ESLint 边界规则**硬性禁止 `packages/edge` import 任何 D1 / Control / Agent 模块**；初期打包为单一 Worker 发布到 `keitaro-benchmark-cf` 做 `1% → 10% → 50% → 100%` 零风险灰度切换；全量切换稳定后，若需要为控制面单独开启 **Smart Placement**，仅需加一个 20 行的 `wrangler.control.jsonc` 即可零业务改动拆为物理双 Worker。

### 2.3 目标 Monorepo 目录结构（预估纯业务 3.5–4.5 万行）

```text
keitaro-benchmark-cf/ (branch: v2/clean-slate)
├── packages/
│   ├── contracts/              # 唯一共享真源：Zod Schema、运行时配置解析、12 个 API 契约、连接器接口、DynamicPlan Schema
│   ├── core-filter/            # 复用内核：三值过滤引擎 (~70 算子) + 确定性分桶 + 派生指标公式
│   ├── edge/                   # 数据面（严禁 import D1）：302 路由、中间页、EmDash HTMLRewriter、CTA 签发、DO 客户端、AE 写入
│   ├── control/                # 控制与利润面（Hono + Zod）：/api/v1/*、快照编译器、利润账本、Queue 消费者、增量 Rollup、Workflows
│   ├── connectors/             # 外部连接器统一协议实现：Traffic(5) / Affiliate(5) / Spy(OAL) / CAPI / 外部执行臂适配器
│   └── durable/                # 仅 3 个亲和 DO：CapShard、UniqueShard、ClickContextShard
├── apps/
│   ├── worker/                 # 极薄入口：组合 edge + control + queue + cron + RPC Entrypoint + DO 导出
│   └── web/                    # 极轻管理端 SPA：React 19 + Tailwind v4 + shadcn/ui + TanStack Table + Zod（4 核心复合件 + 5 页面）
├── migrations/                 # 干净全新 D1 迁移链（从 0001_v2_init.sql 起步，expand-only）
├── ops/                        # ≤15 个精简脚本（≤3,000 行）：配置同步器、金丝雀对账、Cloudflare Versions 灰度与回滚、架构门禁
└── docs/                       # 常青契约与设计文档
```

---

## 3. 承重墙 1：四层参数与配置规划（单一真源，杜绝配置漂移）

沿用并升级你在 `agent-runtime-config.md` 中验证成功的治理思想，结合 **Flagship (`cf-track`)**，定死 4 层唯一归属，**禁止跨层重复声明**：

| 层级 | 载体 | 生效方式 | 归属参数 | 硬约束 |
|---|---|---|---|---|
| **L1 · 静态拓扑** | `wrangler.jsonc` | 需部署 | Worker 名、自定义域名、D1/KV/R2/DO/Queue/Workflow/Service Binding/`flagship` ID、Cron | 严禁放密钥与高频业务阈值 |
| **L2 · 密钥凭据** | Cloudflare `Secrets`（本地 `.dev.vars`） | `wrangler secret put` 即时生效 | `ADMIN_JWT_SECRET`、`CLICK_SIGNING_SECRET`(+`_PREVIOUS`)、`POSTBACK_KEY`、`ENCRYPTION_MASTER_KEY`、`TRACKING_ADMIN_TOKEN`、`CF_AIG_TOKEN`、飞书与外部平台密钥 | **纵深防御**：任何含 `KEY\|TOKEN\|SECRET\|PASSWORD\|JWT\|CREDENTIAL\|AUTH` 的键名一律被 KV/Flagship 写接口拒绝 |
| **L3a · 秒级开关与灰度策略** | **Cloudflare Flagship** (`cf-track`, `env.FLAGS`) | 控制台 / REST API 改完 **秒级全球生效，0 部署** | • 灰度路由：`canary-v2-routing`（按 `campaignId/host/country/pct`）<br>• 应急熔断：`kill-switch-capi`、`kill-switch-auto-exec`、`kill-switch-emdash-proxy`<br>• 策略模式：`bot-enforcement-mode` (`shadow`/`enforce`)、`ai-model-routing`（各任务类型映射动态路由名）<br>• 停用 Offer 紧急黑名单：`blocked-offer-ids`（≤10KB，秒级全球止流） | 热路径单次请求**最多求值 1 个聚合 JSON Flag**；Flagship 不可达时自动降级到 L3b |
| **L3b · 精细数值热调参** | `wrangler.jsonc [vars]`（引导默认）+ **KV `config:runtime:v1`**（乐观锁热覆盖） | `PUT /api/v1/runtime-config`（带 `expected_version` 与审计历史）**30s 内生效，0 部署** | • 缓存 TTL：`SNAPSHOT_MEMO_TTL_MS` (15000)、`SNAPSHOT_EDGE_TTL_SEC` (300)、`REPORT_CACHE_TTL_SEC` (30)、`CAP_HIGH_WATERMARK_TTL_SEC` (15)<br>• 超时与阈值：`DO_TIMEOUT_MS` (80)、`SLO_CLICK_P95_MS` (120)、`SLO_CACHE_HIT_PCT` (99.5)<br>• **L1 自动执行硬护栏**：`AUTO_BUDGET_MAX_STEP_PCT` (30)、`AUTO_DAILY_BUDGET_CAP_USD` (500)、`AUTO_COOLDOWN_HOURS` (4)、`STOP_LOSS_MIN_CLICKS` (50)、`STOP_LOSS_ROI_PCT` (-40) | 仅放容忍 ≤30s 最终一致的数值参数；严格白名单 + Zod 强类型校验 |
| **L4 · 业务配置与账本** | **D1 (`keitaro-benchmark-v1-prod`)** | 保存后立即编译不可变快照写入 KV | Campaign、Offer、Flow、Source、Network、`external_bindings`、`fx_rates`、自定义转化类型、匿名化/保留天数、EmDash 页面引用 | 严禁放 Worker TTL 或代码开关 |

**唯一读取入口**：`packages/contracts/src/runtime-config.ts` 导出 `resolveRuntimeConfig(env)`，优先级固定为 **`Flagship > KV config:runtime:v1 > env.vars > Zod 默认值`**。ESLint 规则禁止业务文件直接读取裸 `env.XXX_TTL`。

---

## 4. 承重墙 2：四平面交互协议与「12 个最少标准预留接口」

### 4.1 跨平台交互铁律

1. **零跨库直连**：`cloudflare-agent-feishu` 禁止直接读写 Tracker D1；`dongtaiworkers-emdash` 禁止读写 Tracker D1；Tracker 禁止写 EmDash D1。所有跨平台通信一律走 **Cloudflare Service Binding RPC（0ms 内网开销）**，同时保留同构 HTTP `/api/v1/*` 供本地调试与外部 MCP 接入。
2. **统一响应信封**（直接兼容你现有 `cftracking-api-v1.md`）：
   - 成功：`{ ok: true, success: true, data, meta?: { cursor, total, snapshotEpoch, revisionId } }`（双键 `ok` + `success` 平滑兼容现有 `CFTrackingClient`）
   - 失败：`{ ok: false, success: false, error: { code, message, retryable, details? } }`
3. **写操作三件套请求头**（为动态工作流、Dry-Run 审批和全链路溯源预留）：
   - `Idempotency-Key: <planId>:<stepId>`（存入 D1 `idempotency_keys`，24h 去重，Workflow 重试绝不重复创建/重复加预算）；
   - `X-Dry-Run: true | false`（不落库，返回精确变更 diff 与受影响对象清单，供审批卡片展示真实影响）；
   - `X-Actor-Trace: <role>:<actorId>:<agentRunId>`（写入 Tracker 审计日志，与飞书审批及 AI Gateway 日志三方串联）。

### 4.2 Tracker 最少预留的 12 个标准原子接口（同时导出为 `TrackerRpcEntrypoint` 方法）

| 分组 | 接口（HTTP / RPC） | 职责与解锁能力 |
|---|---|---|
| **① 自省 (1)** | `GET /api/v1/capabilities` | 返回实体、指标、维度、过滤算子与当前版本；供 Code Mode 沙箱与 `McpAgent` 动态感知能力 |
| **② 统一只读查询 (3)** | `GET /api/v1/entities/:type`（`campaigns\|offers\|flows\|sources\|networks\|domains`）<br>`POST /api/v1/analytics/query`（**唯一通用聚合口**：自由组合维度/时间桶/指标/过滤/时区/成本叠加）<br>`GET /api/v1/logs/:stream`（`clicks\|conversions\|postbacks\|audit`） | 1 个通用 `analytics/query` 直接替代零碎报表口，**一次性补齐 `cloudflare-agent-feishu` 之前标 `not_implemented` 的 `epc_trend`、`roi_analysis`、按天统计与 Zone 归因** |
| **③ 受控变更与回滚 (3)** | `POST /api/v1/entities/:type`（支持直接指定初始状态与外键绑定）<br>`PATCH /api/v1/entities/:type/:id`（局部更新，含停投/权重/预算）<br>`POST /api/v1/revisions/:revisionId/rollback`（**一键撤销任意写操作**） | 每次写操作原子记录 `revisions(id, entity_type, entity_id, before_json, after_json, actor_trace)`；供 L1 飞书战报【一键撤销】与动态工作流失败补偿 |
| **④ 快照发布与灰度观测 (2)** | `POST /api/v1/bundles/:campaignId/publish`（编译不可变路由包推 KV + 推进 epoch）<br>`GET /api/v1/health/canary`（按 Cloudflare `versionId` 分组返回 302 P95 / 错误率 / 缓存命中 / 对账差） | 给渐进式灰度切换与 Agent 巡检提供客观验收口 |
| **⑤ 跨平面与外部联动 (3)** | `POST /api/v1/costs/ingest`（流量源花费写入利润账本，未映射项进 `unmapped_spend` 并触发飞书一键绑定）<br>`POST /api/v1/events/emdash-cta`（EmDash 内容页/着陆页直访第一方信号与 CTA 签发契约）<br>`GET /api/v1/audit/:agentRunId`（按追踪 ID 拉回该次 Agent 触发的全部变更与回滚锚点） | 闭环成本、EmDash 内容站归因与全链路审计 |

### 4.3 对已有 `cloudflare-agent-feishu` 与 `dongtaiworkers-emdash` 的最小升级点（不推翻底座）

- **`cloudflare-agent-feishu`（极小增量）**：
  1. `wrangler.toml` 新增 `services = [{ binding = "TRACKER_SERVICE", service = "keitaro-benchmark-cf" }]`、`worker_loaders = [{ binding = "LOADER" }]`（Code Mode 沙箱）、`workflows = [{ name = "dynamic-execution", binding = "DYNAMIC_EXEC_WORKFLOW", class_name = "DynamicExecutionWorkflow" }]`；
  2. `src/clients/cftracking.js` 升级为优先走 `env.TRACKER_SERVICE` RPC（回退 `TRACKING_BASE`），切换接入新 12 接口，解锁 `epc_trend` / `roi_analysis` / `rollback`；
  3. 保持 6 Bot 飞书矩阵、`ApprovalStore` DO、14 个 Skills、AI Gateway `agent-gateway` `/compat` 动态路由与 `cf-aig-metadata` 5 字段溯源不变，只新增 Code Mode 沙箱层与 `DynamicExecutionWorkflow`。
- **`dongtaiworkers-emdash`（极小增量）**：
  1. 保持 Astro + D1 + R2 `MEDIA` + `handlePageCacheRequest` 边缘缓存不变；
  2. `/go` 与着陆页模板里的 CTA 统一使用标准化标记（`data-cta="offer"` / 指向新 Tracker 域名或经 Tracker Edge Service Binding 透传），彻底移除重复的分流规则配置；
  3. `CFTRACKING_PUBLIC_ORIGIN` 在灰度切换完成时指向新 Tracker 域名。

---

## 5. 承重墙 3：单链路路由、中间页与 EmDash 着陆页 A/B Test

### 5.1 唯一裁决原则

彻底根治历史 D8-F2（“着陆页一套规则、Campaign 主线另一套规则”的分裂）：**所有分流条件、Bot 判定、Offer Cap、A/B Test 变体权重，一律只在 Tracker Edge（唯一裁决点）执行一次；EmDash 专注内容与渲染，不做业务路由决策。**

### 5.2 Flow 动作三模式合一（全部支持在同一 Campaign 内按条件 + 权重 A/B 对比）

每一个 Flow 分支的落地目标（`ActionTarget`）统一支持 3 种模式，并在点击时基于 **`seed(clickId)` 确定性分桶**，将 `variant_id` 写入 AE 与归因上下文：

1. **`direct_302`（满足条件直接 302 跳 Offer）**
   - 场景：高意向流量、回头客、或 A/B 实验的“直跳对照组”；
   - 行为：一步 `302 Location: <offer_url_with_macros>`，`fromLanding = false`（不计 LP 展示/LP 点击，0 额外 RTT）。
2. **`emdash_landing`（展示 EmDash 着陆页 / 内容站预热页）**
   - 场景：冷流量预热、合规审核爬虫兜底、或 A/B 实验的“着陆页变体 A / B”；
   - 行为：Tracker Edge 经 **Service Binding (`EMDASH_SERVICE`, 0 RTT)** 拉取 EmDash 对应 `slug`（自带 EmDash 边缘页缓存），经 **`HTMLRewriter` 零缓冲流式注入**：
     - 将 `<a data-cta="offer">` 重写为防篡改签名 `/cta/<cta2|cte2>`；
     - 在安全上下文（仅正文与惰性属性，阻断 `<script>`/`on*` 防 XSS）展开统一白名单宏：`{click_id}`、`{sub_id_1..10}`、`{source}`、`{keyword}`、`{country}`、`{device}`、`{variant}`、`{offer_name}`；
     - 同步写入第一方归因 Cookie / 上下文（`fromLanding = true`），完整统计 `LP Views / LP Clicks / LP CTR / CVR / ROI`。
   - **SEO / 直访内容站统一口径**：用户直接访问 `em.isuyee.com/review-xxx`（无 `/c/` 前跳）时，边缘网关同样识别该页绑定的默认 Campaign/Offer，签发带明确 `source=direct` 标记的第一方 `click_id` 并过同一套 Bot/隐私门控，**彻底消除 P0-4 直访 `{offer}` 字面量死链与 P1-F4 绕过 Bot 判定漏洞**。
3. **`middleware_bridge`（托管中间页 / 洗链跳板）**
   - 场景：需要清洗 Referrer、做轻量 JS 浏览器指纹/防爬虫预检、或兼容外部跳板桥接（承接 `docs/plans/landing-redirection-middleware.md`）；
   - 行为：输出极轻 HTML 中间页（`< 2 KB`），目标 URL 经 **签名 token（`cte2`）+ `https:` 协议校验 + 可选主机白名单** 防开放重定向，校验通过后自动跳转 Offer。

> **典型实战组合**：同一个 Campaign 内可配——“规则 1：Bot 分低/审核爬虫 → 强制展示 EmDash 合规评测页；规则 2：真人流量按 **30% `direct_302` vs 35% EmDash 变体 A vs 35% EmDash 变体 B** 做 A/B Test”，所有变体在同一张利润报表里直接 PK ROI，胜出者由 Agent 自动调高权重。

---

## 6. 承重墙 4：五级缓存与全新 D1 利润账本存储设计

### 6.1 五级缓存分层（沿用并升级 `cache-first-tiered-data-policy.md`）

| 层级 | 介质 | 存什么 | 延迟 | 失效与防击穿策略 |
|---|---|---|---|---|
| **L0** | Worker Isolate 内存 `Map` (LRU 上限 500 键) | 解析后的 `CampaignBundle`、Offer 高水位提示、`runtimeConfig` | < 0.1ms | 短 TTL（15–30s，加 10–20% jitter）；配置发布时按 `epoch` 淘汰 |
| **L1** | Cloudflare **Cache API** (`caches.default`) | 序列化 `CampaignBundle`、管理端 GET 报表聚合结果（按用户隔离 key） | 1–5ms | key 带版本号 `bundle:v2:<campaignId>:<epoch>`；回源加 **single-flight**，失败返回 stale 兜底 |
| **L2** | **KV (`keitaro-benchmark-v1-cache`)** | **单键打包** `bundle:<campaignId>`（整条 Campaign+Flows+Offers+EmDash 引用打包为一个 JSON，**冷启动最多 1 次 KV 读**，消灭历史 6–8 次串行读）+ `epoch:<campaignId>` + `config:runtime:v1` + `quota:*` | 10–40ms | 保存/发布时 Control Plane 同步更新单键 + 推进 epoch；紧急停用 Offer 同步写 Flagship `blocked-offer-ids` 实现 **≤15s 全球止流** |
| **L2.5** | **Durable Objects**（仅 3 类，固定 **64–256 区域亲和分片**，告别 65,536 稀疏分片） | ① `CapShard`（Offer Cap 原子预留；平常走 L0 水位免 RTT，达 80% 高水位才穿透 DO）；<br>② `UniqueShard`（24h 唯一性去重）；<br>③ `ClickContextShard`（归因上下文，含匿名化 IP 哈希 + CAPI 所需 `fbc/fbp/ttclid/ua/url`，**7 天 Alarm 自动清理**） | 5–30ms | 强一致，严禁走普通缓存 |
| **L3** | **D1 + Analytics Engine + R2** | • **D1 (`keitaro-benchmark-v1-prod`)**：配置、利润账本、小时级增量 Rollup（严格控制体积永不撞 10GB）；<br>• **AE**：全量点击、各阶段耗时、Bot 信号、RUM（100% `waitUntil` 异步写）；<br>• **R2 (`keitaro-benchmark-v1-archive`)**：>90 天历史明细归档、导出文件、灰度对账证据 | D1: 5–20ms<br>AE: 0ms 异步 | 转化写入经 **Queue (`keitaro-benchmark-events`)** 消费，单批 `D1.batch()` 原子写入转化 + 归因 + 出站任务，**天然保证 `\|A−F\| = 0`** |

**严禁缓存红线**：登录会话、权限校验、Cap 扣减、转化入账、管理端写操作一律不进 L0/L1 共享缓存。

### 6.2 全新干净 D1 Schema 核心表（约 15 张表，替代 83 条历史迁移）

核心表设计直接根治 12 维度审计的全部资金/归因/容量 P0 缺陷：

1. **核心配置表（6 张）**：`campaigns`、`flows`（含三模式 `action_type` 与 A/B `variants_json`）、`offers`（含 `cap_daily`、`payout_currency`）、`sources`（含加密凭据 `credentials_enc`）、`networks`（含加密凭据与验签配置）、`domains`。
2. **外部强映射表（根治 P0-3）**：`external_bindings(id, platform, entity_type, external_id, internal_id, status, created_at)` —— `UNIQUE(platform, entity_type, external_id)`。
3. **统一利润账本（4 张，根治 P0-1/P0-2/多币种）**：
   - `conversions`：作用域化唯一键 `UNIQUE(network_id, external_tid)`（彻底修复历史全库唯一 409 冲突）；明确 `status` 严格状态机（缺 `status` 或未知状态默认 `ignored` 写日志不入账）；原生支持 `conversion_type IN ('sale','lead','rebill','rejected','custom')`；允许负值 `payout`（退款对冲）；**双写原币种 `(payout_orig, currency_orig)` 与入账时锁定汇率的账户本位币 `payout_base`**。
   - `cost_ledger`：`(id, source_id, campaign_id, external_campaign_id, external_zone_id, stat_date_utc, spend_orig, currency_orig, spend_base, clicks, impressions, synced_at)`，未绑定行入 `unmapped_spend` 并推飞书绑定卡片。
   - `fx_rates`：每日两次自动同步的汇率快照表（`base_currency`, `quote_currency`, `rate`, `effective_date`）。
   - `postback_outbox`：S2S 出站与 CAPI 派发统一队列（带租约、指数退避、复合游标 `(created_at, id)` 与 `Idempotency-Key`，终态失败支持人工一键重发）。
4. **永久聚合与治理表（4 张）**：
   - `click_stats_hourly`：小时级永久聚合表（**仅增量 UPSERT**，消灭历史整小时 `DELETE+INSERT` 的 6x 写放大；按账户配置 IANA 时区统一桶边界，消灭两套日历分裂）；
   - `revisions`：每次受控变更的 `before_json / after_json / actor_trace`，支撑 L1 一键撤销与动态工作流失败补偿；
   - `idempotency_keys`：24h 请求幂等去重表；
   - `audit_logs`：精简结构化审计（含 `agent_run_id`、`plan_id`、操作人、结果）。

---

## 7. 承重墙 5：Code Mode + 动态工作流 + 三档自动化 + AI Gateway 审计闭环

### 7.1 AI Gateway 动态路由与日志审查（复用已有 `agent-gateway`）

所有 LLM 文本与视觉调用强制经 `https://gateway.ai.cloudflare.com/v1/<account>/agent-gateway/compat`（**严禁走 Workers AI binding `/run` 通道**，沿用已验证结论）：
- **按任务动态分配模型（可通过 Flagship `ai-model-routing` 0 部署热切换）**：
  - 定时巡检 / 简单摘要 / 日志归类 → `dynamic/agent-text-fast`
  - 飞书日常问答 / 常规止损分析 → `dynamic/agent-text-standard`
  - 深度跨渠道归因 / 复杂扩量方案 → `dynamic/agent-text-deep`
  - 落地页素材/截图审查 → `dynamic/agent-vision`
  - 生图继续走 Worker 侧 `agent-image`（Modal FLUX.1-schnell → Agnes → AIHubMix）。
- **强制 5 字段溯源头 `cf-aig-metadata`**：`{ request_id, channel, feishu_name, role, task }`（其中 `request_id` 携带 `agentRunId`），`cf-aig-collect-log: true`、`cf-aig-skip-cache: true`（决策类不吃旧缓存）。每一条飞书战报或审批卡片底部直接附带 `runId`，可随时在 AI Gateway 与 Tracker `/api/v1/audit/:agentRunId` 双向核查推理原文、命中模型腿与 Token 花费。

### 7.2 Code Mode 沙箱 + 通用动态工作流（彻底解决“半路重构”与“审批绕过”坑）

因为 `@cloudflare/codemode` 的 `needsApproval` 工具在沙箱内会直接执行而不会暂停，架构上用**读写硬隔离**彻底锁死安全边界：

1. **阶段 1 · Code Mode 只读编排沙箱（`DynamicWorkerExecutor` + `env.LOADER`, `globalOutbound: null`）**
   - 仅注入**只读工具集**（Tracker 的 `analytics/query`、`entities`、`logs`；各流量/联盟/Spy 连接器的只读方法；EmDash 只读方法）+ 唯一出口工具 `submitDynamicPlan(plan)`；
   - LLM 一次写出编排代码，在隔离沙箱内并行拉数、做精确 JS 算术（0 算术幻觉），产出强类型 `DynamicPlan` JSON：
     ```ts
     type DynamicPlan = {
       planId: string;
       agentRunId: string;
       summary: string;
       evidence: Array<{ metric: string; value: number | string; source: string }>;
       steps: Array<{
         stepId: string;
         target: "tracker" | "traffic_source" | "affiliate" | "emdash" | "flagship";
         action: string;          // 如 "block_zone" | "set_budget" | "create_campaign" | "delete_offer"
         riskTier: "L1_AUTO" | "L2_APPROVAL_REQUIRED";
         params: Record<string, unknown>;
         rollbackHint?: Record<string, unknown>;
       }>;
     };
     ```
2. **阶段 2 · 通用耐久执行器 `DynamicExecutionWorkflow extends AgentWorkflow`**
   - 一个通用 Workflow 解释执行任意 `DynamicPlan.steps[]`，**无需每新增一个自动化场景就部署新 Workflow 类**；
   - **三档权限裁决（服务端硬校验，绝不信任 LLM 自报的 `riskTier`）**：
     - **L2 · 必须飞书审批（不可逆或越过硬护栏）**：凡命中 `delete_*`（删除 Campaign / Offer / 联盟 / 流量源 / 页面 / 数据清理）或单次调预算/出价超过 L3b 硬护栏（如单次 > +30% 或日预算 > `$500`）→ 先调目标接口 `X-Dry-Run: true` 拿到真实影响 diff → **挂起 `this.waitForApproval(step, { timeout: "24 hours" })`** → 推飞书审批卡片 → 用户点【批准】后才执行；超时自动作废。
     - **L1 · 自主执行 + 飞书战报通知（含一键撤销）**：自动暂停/拉黑低效 Zone/PubID、A/B 胜出变体调权、按规则建 Campaign、效果好在护栏内加预算/加出价 → 校验 `capabilities.json` 为 `verified` 且通过冷却与幅度护栏 → 带 `Idempotency-Key` 逐 step 耐久执行（任一步失败自动按已记录的 `revisionId` 反向补偿回滚）→ 执行完毕立即推**飞书战报卡片（附【一键撤销】按钮）**。
     - **L3 · 纯汇报 / 问答**：直接返回结构化战报或回复飞书消息。

---

## 8. 承重墙 6：外部连接器与第三方工具平面（流量 / 联盟 / SPY）

彻底结束连接器散落三处的局面，全部收敛到 `packages/connectors/` + 唯一能力真源 `capabilities.json`（沿用 `verified / documented / planned / ui_only / blocked` 五态门控）：

### 8.1 三大标准适配器接口

| 类型 | 现有平台与扩展 | 标准方法 | 专属安全与正确性约束 |
|---|---|---|---|
| **流量平台 (`TrafficSourceAdapter`)** | **已有**：`PropellerAds`、`Trillion`、`OddBytes`、`ActiveRevenue`、`Zeropark`<br>**扩展预留**：Taboola / Outbrain / MGID / Google Ads / Meta / TikTok | `fetchSpend()`（必带原币种 + `externalZoneId`）、`listCampaigns()`、`getBalance()`、`mutateCampaign(action, { dryRun, idempotencyKey })` | • 花费入账必须经 `external_bindings` 匹配内部 `campaign_id`，未命中入 `unmapped_spend` 推飞书一键绑定卡片；<br>• 任何加预算/加出价受 L3b 护栏约束 |
| **联盟平台 (`AffiliateNetworkAdapter`)** | **已有**：`PartnerBoost`、`IMPACT Radius`、`MarketCall`、`MyLead`、`Monetizer` + `Generic CSV/JSON` | `listOffers()`、`fetchConversions()`（非 Postback 平台补采对账）、`verifyPostbackSignature()` | • Offer 同步按 `tracking_url` / `external_id` 幂等；<br>• 补采转化走同一套 `conversions` 唯一键，绝不双计 |
| **第三方工具与 SPY (`SpyToolAdapter` & CAPI)** | **已有**：`OpenAdLibrary (OAL)`、`opportunity` 机会发现、Meta/TikTok/Google CAPI、Modal FLUX 生图 | `searchAds()`、`inspectFunnel()`、`dispatchCapiEvent()` | • **OAL 配额硬熔断**：KV 计数 `quota:oal:YYYY-MM-DD`，达 **190/200** 自动停止外调并告警，查询结果 R2/KV 缓存 7 天防 Agent 重复烧额度；<br>• CAPI 消费 Tracker Queue，从 `ClickContextShard` 读取真实 `client_user_agent / event_source_url / fbc / ttclid`（修复历史空 `user_data` 缺陷） |

### 8.2 三级执行器分层（尊重 Workers 运行时边界）

- **Tier 1 · Worker 原生适配器**（纯 HTTPS REST/JSON/SOAP）：`Trillion`、`OddBytes`、`Impact`、`PartnerBoost`、`MyLead`、`Monetizer`、`MarketCall`、CAPI → 跑在 Cloudflare Workflows；
- **Tier 2 · MCP 直连适配器**：`PropellerAds (pa-mcp)`、`OpenAdLibrary (mcp.openadlibrary.com)` → 由 `cloudflare-agent-feishu` 作为 MCP Client 直连，结果经标准映射写入 Tracker；
- **Tier 3 · 外部执行臂**（Modal / Container / 本机执行器）：`ActiveRevenue`（规避自签名 SSL 与长超时，对齐 `#989`）、Modal FLUX 生图、`ui_only` 平台 → 通过签名 Webhook / Queue 异步通信，绝不污染 Tracker 主 Worker。

---

## 9. 承重墙 7：轻量化前端与“防切回”验收机制

### 9.1 技术选型与极简页面版图

- **技术栈**：`React 19 + Vite 7 + Tailwind CSS v4 + shadcn/ui (Radix / Base UI) + TanStack Table v8 + @tanstack/react-virtual + react-hook-form + Zod + ECharts（按需）+ cmdk + Sonner`
- **主题体系**：放弃 Mantine 9（彻底甩掉 307 KB CSS 与 `.tc-*` 双轨冲突），采用一份 60 行纯 CSS 变量令牌 `tokens.css`（Linear / Vercel 高密度数据工作台风，内置浅色 / 暗黑 / 护眼紧凑三套语义变量，包含盈利绿/亏损红/告警橙），零第三方样式层打架。
- **页面极简化（仅 5 个一级入口）**：因为着陆页在 EmDash、日常审批/对话在飞书，Web 端只专注买手最高频操作：
  1. **实时利润驾驶舱**（今日/近 7 天花费、收入、净利润、ROI、各渠道 Top 排行、异常与最近 L1 自动动作流）；
  2. **多维利润报表 & 趋势**（统一调用 `POST /api/v1/analytics/query`，A/B 变体同表对比、统一 IANA 时区、跨 90 天无缝衔接 D1 永久层）；
  3. **点击与转化日志**（虚拟滚动万行不卡、列宽拖拽零重渲染、S2S/CAPI 出站状态与一键重发）；
  4. **投放配置**（Campaign / Flow 三模式与 A/B 规则 / Offer / Source / Network / 外部绑定，统一右侧抽屉编辑）；
  5. **灰度与系统**（Cloudflare Versions 金丝雀对比、Flagship `cf-track` 开关态、KV 热调参、AI Gateway 费用与日志入口、SLO 指标）。
- **性能与预取不变量**：所有页面的 `queryKey` 统一由 `apps/web/src/lib/query-keys.ts` 工厂函数生成，导航悬停预取与页面 `useQuery` 共用同一函数（**绝不再出现首页/日志 key 失配导致悬停预取白做**；日志默认首屏去掉随机 `revision`）。

### 9.2 “绝不写到 80% 切回 Mantine”的前置保险：UI Kit 原型门禁

在编写任何业务页面之前，**第一阶段先交付一个独立的 UI Kit 原型预览页（`/dev/kit`）**，一次性打磨并经你亲自点验通过以下 **4 个最复杂复合组件**，全部满意后再铺业务页：
1. `<DataGrid />`：TanStack Table + 虚拟滚动 + CSS 变量拖拽列宽（零重渲染）+ 列显隐/排序持久化 + 冻结首列 + 尾行合计；
2. `<MultiCombobox />`：`cmdk` + `Popover` 异步远程搜索 + 多选 Tag 折叠 + 全选/反选 + 全键盘导航；
3. `<DateRangePicker />`：`react-day-picker` v9 双月日历 + 12 快捷预设 + IANA 时区日界；
4. `<EntityDrawer />`：侧滑表单抽屉 + `react-hook-form` & 后端同源 Zod 实时校验 + 未保存离开拦截 + Sonner Toast 反馈。

---

## 10. 渐进式灰度切换、验收门槛与极简运维（ops 瘦身 90%）

### 10.1 极简发布链（替代 5.7 万行 `ops/`）

只保留 **≤ 15 个核心运维脚本**，全部遵守 `docs/engineering-scripts.md` 的异常自愈与主动报告原则：
- **CI 门禁（5 项清晰阻塞）**：`lint + 架构边界守卫（禁 edge 读 D1 / 禁裸 env.TTL）`、`typecheck`、`vitest 单元与契约`、`D1 expand-only 迁移校验`、`bundle 体积预算（Web < 80 KB gzip）`。
- **部署与灰度**：使用 Cloudflare 原生 `wrangler versions upload` + `wrangler versions deploy` 替代手写本地收据系统。

### 10.2 三阶段平稳灰度过渡方案（确保老投放零中断）

```text
  阶段 0：基础设施与配置同步（0% 线上流量）
    · 在 v2/clean-slate 分支初始化 `keitaro-benchmark-v1-prod` 新 Schema
    · 运行幂等同步脚本 `ops/sync-from-v1.mjs`：只读导入现役 D1 的 Campaign/Offer/Flow/Source/Network + external_bindings
    · 独立 Preview 域名全链路实测：302 / EmDash 联动 / 中间页 / Queue 转化入账 / Agent 12 接口 / L1-L2 飞书审批

  阶段 1：精细金丝雀灰度（Flagship 定向 + Versions 5% → 20%）
    · 上传 v2 为 `keitaro-benchmark-cf` 新 Version ID
    · 先用 Flagship `cf-track` 仅把测试 Campaign 与 5% 非主力流量切入 v2
    · 自动金丝雀脚本每小时比对新旧 Version：
      ✓ 客户端 302 P95 < 120ms（且优于旧版）
      ✓ 5xx 错误率 < 0.05%
      ✓ 转化与归因对账 |A − F| = 0，rebill/负值/多币种换算零误差
      ✓ EmDash 直访与跳转 CTA 100% 有效归因
      ✓ L1 自动暂停 + 一键撤销、L2 删除飞书审批闭环验证通过

  阶段 2：渐进放量至 100% + 三平面收口（50% → 100%）
    · 连续 48 小时金丝雀全部绿灯 → Versions 切 50% → 100%
    · `cloudflare-agent-feishu` 切 `TRACKER_SERVICE` Service Binding，`dongtaiworkers-emdash` 切新 Tracker 域名
    · 旧 Version ID 保留作为 3 秒一键回滚底牌；稳定 14 天后归档老 `cf-tracking` 与历史冗余 Worker
```

---

## 11. 留给实施阶段决定的工程细节（不阻塞设计定稿）

- 具体的 `eslint.config.mjs` 边界规则写法与 Vitest 并行分片配置；
- `ops/sync-from-v1.mjs` 对旧库中异常/孤儿历史数据的清洗日志格式；
- `apps/web` 中 ECharts 图表的具体按需组件树与交互 tooltip 样式细节；
- 飞书战报/审批卡片的精确 JSON 2.0 卡片模板排版。
