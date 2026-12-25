# keitaro-benchmark-cf

用 **Cloudflare Workers 单栈**实现的联盟营销流量跟踪平台（tracker），以 [Keitaro](https://keitaro.io) 作为功能 / 交互 / 语义对标基线。

> 目标不是"做得更大"，而是"做得更深"：先用 Cloudflare 原生能力（Analytics Engine / D1 / Durable Objects / KV / Workers / Cron）复刻并超过 Keitaro 的跟踪链路，再做 Keitaro 做不到的事——`request.cf` 全字段判 Bot、账户级域名与三级域名编排、边缘原生 302 延迟。

---

## 这是什么 / 不是什么

先把边界说清楚，避免误当生产 SaaS 接入：

| | 说明 |
|---|---|
| **是** | 单租户跟踪平台的可运行实现：双 Worker（数据面 `keitaro-benchmark-cf` + 控制面 `keitaro-benchmark-admin`）、`/c/:token` 点击路由、Flow 分流、落地页与 CTA 交付、S2S 回传归因、报表与日志、D1 迁移链（101 条）、DO 唯一性与容量、Cron 汇总与对账 |
| **是** | 一个**对标与审计基线仓**：产出具名结构、可复核证据、可对标的差异表；每次评审都在 `docs/reviews/` 留下带 `文件:行号` 锚点的报告 |
| **不是** | 多租户 / 代理商 SaaS。当前是**单租户**（无 `tenant_id`），无对外 REST API + API Token，见 [评审总报告 #1185](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185) |
| **不是** | 已完成生产验收的系统。性能、CWV、SLO、合规均有明确未达标或未取证项，**不得对外承诺** |
| **不是** | 从 Keitaro 代码派生。Keitaro 闭源（`github.com/keitaro/keitaro` 404），本项目语义来自其公开文档与 demo 行为观测 |

---

## 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Cloudflare Workers 双 Worker 拆分（Worker A 数据面 `keitaro-benchmark-cf` 边缘就近 + Worker B 控制面 `keitaro-benchmark-admin` Smart Placement；`compatibility_date` 2026-11-01，`nodejs_compat`，CPU 上限 30000ms） |
| 服务端框架 | Hono 4（Worker A 瘦身路由 `src/app-click.ts` 零 `zod`；Worker B 完整控制面 `src/app.ts`） |
| 数据 | D1（配置与转化事实源）· Analytics Engine（`ClickEventSink` 异步点击投影）· Durable Objects（唯一性 / 容量 / 点击上下文）· KV（`livecfg:v3` 单轨解耦共享块 + `ipdb:flat:v4` 紧凑二进制快照）· Cron（`*/5`，仅归属 Worker B） |
| 前端 | React 19 · Mantine 9 · Vite 8 · Tailwind 4 · TanStack Query 5 · react-router 8 · i18next |
| 语言 / 校验 | TypeScript · Zod 4 |
| 测试 | Vitest（单元 / 契约 / workerd）· Playwright（E2E） |
| 工具链 | Node 24 · wrangler 4 · ESLint 10 · Prettier 3 |

规模（2026-12-10 实测）：`src/` 594 个 `.ts`、`web/src/` 345 个 `.ts(x)`、`migrations/` 80 个 SQL、`docs/` 125 篇 Markdown。

---

## 架构

> 完整双 Worker 拓扑、缓存协议、参数/Secret 归属与防错配清单见 [**`docs/dual-worker-hot-path-architecture.md`**](docs/dual-worker-hot-path-architecture.md)（权威真源）。

```
请求（流量源 / 联盟回传 / 管理端浏览器）
        │  https://p.isuyee.com
        ▼
Worker A：keitaro-benchmark-cf（wrangler.jsonc · src/index-click.ts · 边缘就近 · 零 zod）
        ├─ /assets/* ───────► Workers Static Assets 零调用直出（与 Worker B 同步构建）
        ├─ /c/:token ───────► 点击热路径决策链
        │                      ├─ livecfg:v3 单轨解耦共享块（L1 快照 → memo → KV）
        │                      ├─ IpdbSnapshot 命名入口（ipdb:flat:v4 二进制 + 规则驱动门控）
        │                      ├─ Flow 三值过滤 / 权重 / 粘性 / 容量（DO 原子预留）
        │                      ├─ Landing → CTA（cta1/cta2 签名能力）→ Offer 302
        │                      └─ ClickEventSink（waitUntil 异步投影 AE + defer 归因）
        ├─ /api/postback ───► 转化入库（D1 原子：转化 + 归因 + outbox）
        └─ 其余路径 ────────► Service Binding (ADMIN_WORKER)
                                      ▼
Worker B：keitaro-benchmark-admin（wrangler.admin.jsonc · src/index-admin.ts · Smart Placement）
        ├─ / · /login ──────► 管理端 SPA（env.ASSETS + CSP 内容哈希 + EDGE_FP_INJECTION）
        ├─ /api/admin/* ────► 管理端 CRUD / 鉴权（ADMIN_PASSWORD / JWT_SECRET 以 Worker B 为准）
        ├─ /api/report* ────► AE（90 天）+ click_stats_hourly（D1 永久层）
        └─ Cron (*/5) ──────► rollup / 对账 / 告警 / 连接器同步 / IPDB 周期重建（唯一归属）
```

关键设计取舍见 [`docs/dual-worker-hot-path-architecture.md`](docs/dual-worker-hot-path-architecture.md)、[`docs/cloudflare-architecture-research.md`](docs/cloudflare-architecture-research.md)（历史调研，单 Worker 结论已由双 Worker 架构取代）、[`docs/click-context-contract.md`](docs/click-context-contract.md)、[`docs/module-delivery-plan.md`](docs/module-delivery-plan.md)。

---

## 目录

| 路径 | 用途 |
|---|---|
| `src/index-click.ts` · `src/app-click.ts` | Worker A 数据面瘦身入口与薄路由（`wrangler.jsonc`，零 `zod`/管理路由/Cron） |
| `src/index-admin.ts` · `src/app.ts` | Worker B 控制面入口与完整路由（`wrangler.admin.jsonc`，托管管理端/报表/SPA/Cron） |
| `src/entrypoints/` | 命名入口：`IpdbSnapshot`（`/__ipdb/flat-bin` 二进制 v4 与 `/__ipdb/flat` JSON v3 物理隔离） |
| `src/core/click-kernel/` | 纯点击裁决内核（严禁耦合 D1 / `infra/db` / `live-config-cache`） |
| `src/routes/` | Worker 路由（点击、回传、报表、管理端 API） |
| `src/lib/` | 业务逻辑与契约实现（含 `live-config-cache/` `livecfg:v3`、`ipdb-flat-cache.ts`、`click-event-sink.ts`） |
| `src/infra/` | 基础设施单一入口：`db/`（D1 访问）、`cache/`（KV / 边缘缓存） |
| `src/durable/` | Durable Objects：`UniqueShard` / `GlobalUniqueShard` / `ClickContextShard` |
| `src/modules/` | 连接器（流量源 / 联盟网络）与 Landing 站点 |
| `web/` | 管理端 SPA |
| `migrations/` | D1 迁移链（101 条 SQL，expand-only 守卫） |
| `shared/` | 前后端共享契约（过滤器、字段、导出格式） |
| `docs/` | 设计、契约、运行手册、审计记录 · 索引见 [`docs/README.md`](docs/README.md) |
| `docs/reviews/` | 评审报告（每份含证据锚点） |
| `ops/` | 发布入口 `run.mjs`（自动同步发布 Worker A + B）、脚本、运行手册 |
| `e2e/` | Playwright 用例 |

---

## 快速开始

前置：Node 24、`pnpm`/`npm`、Cloudflare 账号（仅本地开发可不需要）。

```bash
npm install

# 本地完整栈：迁移链 + 合成 fixture + Vite + workerd，外发阻断，哈希隔离持久化目录
npm run dev:local

# 连接现有远端资源做联调（读写模拟生产数据，见 AGENTS.md 授权段）
npm run dev:remote

# 仅前端
npm run dev
```

首次使用前建议跑一次环境自检：`npm run doctor:cloudflare`。

---

## 验证

```bash
npm run lint          # eslint + prettier --check + design/ux/backend gates
npm run typecheck     # tsc ×2 + qa receiver tsc
npm run check:worker-a # Worker A 数据面瘦身包体积门禁（≤ 700 KiB，零 zod）
npm run test          # vitest + qa receiver
npm run test:ops      # ops 脚本自测（发布门禁、迁移守卫、收据）
npm run check:codex   # Codex 配置策略检查
npm run test:e2e      # Playwright（需先起服务）
```

> **已知偏差**：`.github/workflows/ci.yml` 目前**没有** e2e job，`e2e/` 用例在任何环境都不会自动执行。此处不虚报，修复由 [#1195](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1195) / [#1196](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1196) 跟踪。

---

## 交付与发布

- 交付入口：`node ops/scripts/dev/module-deliver.mjs autopilot`（本地校验 → push → 开 PR → 自动合并）
- 发布唯一入口：`node ops/run.mjs deploy prod --yes`（先完成 Worker A 受保护发布与健康核验，再使用同一份 `dist/client` 自动同步发布 Worker B，避免 `/assets/*` 与 `index.html` 哈希漂移；**禁止裸 `wrangler deploy`、禁止直推 main**）
- 迁移与密钥：D1 迁移 expand-only 不可回滚；双 Worker 共享 Secret（尤其是 `ADMIN_PASSWORD`、`JWT_SECRET`、`CLICK_TOKEN_SECRET`、`POSTBACK_SECRET`）修改时须同步两套 Worker（管理登录以 Worker B 为准）

完整约束见 [`AGENTS.md`](AGENTS.md) 与 [`ops/runbook/local-release.md`](ops/runbook/local-release.md)。

---

## 当前状态

**工作项以 GitHub Issues + Milestones 为唯一事实源**，本 README 不复制实时数字（复制必然过期）。

- 活跃里程碑：`M7 业务闭环与自动化`
- 已关闭里程碑：`M6.0b 业务闭环`、`M6.5 清零与验收`、`CI/CD 自动化`、`Flow/对标能力补齐`、`Backlog`
- 最近一次全平台评审（2026-12-10，基线 `3695ebd7`）：[**#1185 总报告**](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185) — 7 项 P0、38 项 P1、四波实施路线；12 个维度子 Issue 通过 GitHub Sub-issues 挂在总报告下
- 原始报告：`docs/reviews/audit-2026-12-10/`

> **README 维护约定**：本文件只写"稳定的、可验证的"事实。状态类数字一律指向 Issues；凡引用具体文件、命令、路径，改动该文件时须同步本文件（CI 不检查，靠评审）。

---

## 相关文档

- [AGENTS.md](AGENTS.md) —— 操作契约（协作角色、验证、发布门禁、清理硬约束）
- [docs/dual-worker-hot-path-architecture.md](docs/dual-worker-hot-path-architecture.md) —— **双 Worker 架构、缓存协议（`livecfg:v3` / `ipdb:flat:v4`）与参数防错配权威手册**
- [docs/README.md](docs/README.md) —— 文档索引
- [docs/industry-benchmark.md](docs/industry-benchmark.md) —— 行业指标对标
- [docs/acceptance-contract.md](docs/acceptance-contract.md) —— 验收契约（客户端 302 P95 < 200ms / 缓存精确失效 / Flow 过滤 / 转化对账 / CWV）
- [docs/parity/reference-baseline.md](docs/parity/reference-baseline.md) —— Keitaro demo 几何/交互基线
- [docs/keitaro-semantic-diff-2026-11-15.md](docs/keitaro-semantic-diff-2026-11-15.md) —— 语义差异表（**部分条目已过时，复核前先看评审报告第六节**）
