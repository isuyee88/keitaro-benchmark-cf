# 执行计划：把 #1148 与 #1185 拆成可并行、写集互斥的模块

> 生成于 2026-12-10 · 基线 `main` @ `f8d1747b`
> 上游：#1185（功能正确性 / 资金口径 / 合规 / 集成广度，7×P0 + 38×P1）、#1148（架构大重构：60% 瘦身 / P95<150ms / Lighthouse>90 / 额度降 3x）
> 本文件是**派发与排序**的唯一依据；实时状态以 GitHub Issue 为准。

## 一、并行规则（来自 `AGENTS.md` §4）

1. 同时最多 **2 个** 模块处于"实现中"，且**写集互斥**（源码 / 契约 / 测试数据）。
2. 每个模块独立分支 + 独立 worktree，独立 PR；共享资源（浏览器验收、远端 fixture 写入、preflight、发布）**排队**。
3. 一个模块 = 一个 PR = 一次独立复核 = 一次受控部署。不按单字段拆批。
4. 依赖未就绪的模块**不启动**，避免制造半截契约。

## 二、模块划分（写集互斥）

| 模块 | 覆盖项 | 主写集 | 依赖 | 波次 |
|---|---|---|---|---|
| **M5 CI 与交付门禁** | #1196 P0-5、P1-v/w/x/y/z；#1195 P1 的 e2e/CWV 底座 | `.github/workflows/*`、`ops/scripts/dev/delivery-gates.mjs`、`ops/run.mjs` | — | **波1（先做）** |
| **M1 资金口径与归因语义** | #1188 P0-1、P1-h/i/j；#1189 P0-2 | `src/lib/postback-status.ts`、`conversion.ts`、`settings.ts`、`report.ts`、`report-metrics.ts`、`postback-outbound.ts`、`web/src/lib/report-catalog.ts` | — | 波1 |
| **M2 成本同步与集成** | #1193 P0-3、P1-n/o/p/q | `src/modules/sources/connector/*`、`src/modules/networks/connector/*`、`src/lib/cost-*.ts` | — | 波1 |
| **M3 点击热路径** | #1148 Phase 2；#1187 P1-a/b/c | `src/routes/click.ts`、`src/lib/progression-capture.ts`、`flow-click-counts.ts`、`live-config-cache.ts`、`offer-capacity-cache.ts` | — | 波2 |
| **M4 落地页直访** | #1194 P0-4、P1-r/s/t | `src/lib/landing-alias.ts`、`landing-site/macros.ts`、`src/app.ts`、`src/routes/cta.ts` | — | 波2 |
| **M6 隐私合规** | #1198 P0-6、P0-7、P1-ak/al | `src/lib/click-request-context.ts`、`retention.ts`、`src/cron.ts`、`src/routes/privacy.ts`(新)、`migrations/*` | M5 | 波3 |
| **M7 存储与容量** | #1191 P1-aa/ab/ac/ad | `src/lib/rollup.ts`、`retention.ts`、`migrations/*`、`wrangler.jsonc`(R2) | M6 | 波3 |
| **M9 优化闭环与告警** | #1190 P1-m；#1196 P1-y | `src/lib/optimizer-engine.ts`、`alarm-*.ts`、`src/cron.ts` | M3 | 波4 |
| **M8 前端瘦身与 Lighthouse** | #1148 Phase 0/1；#1195 P1 | `web/**`、`package.json`、`vite.config.ts` | M5 | 波4 |
| **M10 SaaS 化** | #1192 P1-ai/aj；#1189 P1-g | 多租户/公开 API，范围大 | M1–M7 | 波5 |

> 冲突提示：`src/cron.ts` 同时出现在 M6 / M7 / M9；`src/lib/retention.ts` 出现在 M6 / M7；`wrangler.jsonc` 出现在 M7。
> **这三项必须串行**，不得并行；前一个模块合入后下一个再开分支。

## 三、波次与出口

### 波1（本轮启动）
- **M5**：`deploy.yml` 自动部署改回 strict（bypass 仅 `workflow_dispatch` 显式输入）；`ci.yml` 增 e2e job；`delivery-gates.mjs` 去掉不存在的 `e2e` 非阻塞项。
- **M1**：缺 `status` / 未训练 status **不得**记入 `approved` + `sale`（Keitaro 语义：忽略并记日志）；`rebill` 建独立转化类型 + `rebills` 指标。
- **M2**：成本同步 overlay 键对齐（外部 campaign id → 内部 campaignId 持久映射）+ 账本 `total_corrected` 与 `aggregated_json` 口径统一。

出口：三个 PR 各自合入；每项附 RED→GREEN 证据与往返测试。

### 波2
M3（热路径去同步分析/主库读）、M4（LP 直访可归因）。

### 波3
M6（IP 哈希化 + erasure/export 端点 + 保留策略接线）、M7（rollup 增量化 + R2 备份 + 对账独立信源）。

### 波4
M9（自动优化执行器 + 告警投递状态）、M8（前端瘦身 / Lighthouse / i18n 治理）。

### 波5
M10（多租户 + 公开 REST API）——需产品决策，先产出设计再实现。

## 四、验收口径（每模块必须满足）

1. `npm run lint` / `typecheck` / `test` 本地 **exit 0**（贴退出码）。
2. 新行为 **先红后绿**，并能说出反例。
3. 往返测试：写入端接受的输入，读取端必须能解析（见 `AGENTS.md` §7.1）。
4. 涉及 UI：本地跑相关 Playwright 并贴结果（CI e2e 未接入前）。
5. 非作者独立复核通过。
6. 每一项在对应 Issue 留下：命令 + 退出码 + 基线 commit + 核对日期 + 口径。

## 五、自动化（0 等待 / 0 主动查询）

| 事务 | 工具 | 说明 |
|---|---|---|
| 交付（本地校验→push→PR→auto-merge） | `node ops/scripts/dev/module-deliver.mjs autopilot --no-wait --auto-merge` | 失败即推事件并 exit 1，不污染远端 |
| 事件回推 | `agent-inbox.mjs wait --timeout 900`（后台 job） | 有新事件即退出并带 JSON，无需轮询 |
| 漏事件兜底 | `agent-inbox.mjs reconcile --since 120` | 用 `gh run list` / `gh pr list` 补齐 |
| CI 结果判读 | `module-deliver ci` / `delivery-gates.mjs` | required = quality/ops/unit/qa/cloudflare |

## 六、每轮迭代纪律

每轮开始：重读本文件的波次与依赖，核对 GitHub 实时状态，**更新 todo 清单**。
每轮结束：写明「已合并 / 待 CI / 被阻塞」三类计数，未合并的不得记作完成。
