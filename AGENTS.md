# AGENTS.md — 仓库操作契约

> 面向 AI 代理（Antigravity / Codex / Claude Code / T3）的本仓专属契约；通用协作准则遵循全局 `CLAUDE.md`，此处不重复。
> **优先级**：用户当次指令 > 本文件 > 仓库 `.agents/skills/` 与 `docs/`。
> **协作原则**：本文件只定**硬边界、唯一真相源指针与验收口径**；在红线内，代理自主决定调研路径、设计方案、拆分粒度与执行顺序，不微管理常规步骤。**严禁按日期追加补充段**，规则变更直接原地更新（注：本文件在发布证据 bootstrap 路径内，修改会使旧收据失效属预期行为）。

---

## 1 · 仓库地图与按需 Skill 路由

| 路径 | 职责 |
|---|---|
| `src/index-click.ts` · `src/app-click.ts` | Worker A 数据面瘦身入口（`wrangler.jsonc`，零 `zod`/管理路由/Cron；未命中控制面经 `ADMIN_WORKER` 转发） |
| `src/index-admin.ts` · `src/app.ts` · `src/routes/` · `src/entrypoints/` | Worker B 控制面入口（`wrangler.admin.jsonc`，托管 `/api/admin/*`、`/api/report*`、SPA、Cron `*/5`）与命名入口（`IpdbSnapshot`） |
| `src/core/` | 纯领域与点击热路径内核（`src/core/click-kernel/` 严禁耦合 D1 / `infra/db` / `live-click-config`） |
| `src/lib/` · `src/modules/` | 领域服务、流量源/联盟连接器（复用统一归一化器）、Landing 渲染 |
| `src/infra/db/` · `src/infra/cache/` | **D1 唯一入口** · **KV / 边缘缓存唯一入口** |
| `src/durable/` | 分片 DO：`UniqueShard` / `GlobalUniqueShard` / `ClickContextShard` |
| `shared/` | Worker 与 Web 共享契约的唯一真相源（Zod schema / 枚举 / 过滤器 / 字段选项） |
| `migrations/` | D1 expand-only 递增迁移链（`0000_` 起） |
| `web/` | 管理端 SPA（React 19 + Mantine 9 + Tailwind 4） |
| `e2e/` · `qa/` | Playwright 用例、隔离 Landing QA 接收器 |
| `ops/` | 唯一发布入口 `ops/run.mjs`、门禁与交付工具 `ops/scripts/`、手册 `ops/runbook/` |

**渐进式按需加载 `.agents/skills/<name>/SKILL.md`（勿全量预读）**：D1 迁移 → `d1-migrations` ｜ 前端 UI/Mantine → `track-design`（视觉/交互走查 → `gstack-design-review`、`impeccable-critique`）｜ 交付与量化验收 → `track-delivery`、`track-quality` ｜ Codex MCP/多代理 → `codex-lifecycle`。

---

## 2 · 标准命令与多代理 Worktree 护栏

| 目的 | 命令 | 说明 |
|---|---|---|
| 本地离线全栈 | `npm run dev:local` | 独立哈希目录 + 迁移链 + 合成 fixture + workerd（不改 `.wrangler/state`） |
| 远端模拟联调 | `npm run dev:remote` | 直连模拟生产 Worker/D1/AE（读写与删除边界见 §6） |
| 静态与设计门禁 | `npm run lint` | `eslint` + `prettier` + `check-design-gates` + `check-ux-gates` + `check-backend-gates` |
| 类型门禁 | `npm run typecheck` | Worker + Web（`tsconfig.web.json`）+ `qa/landing-receiver` 三重 `tsc` |
| 单测 / 运维自测 | `npx vitest run <file>` · `npm run test:ops` | 本地优先跑定向测试；全量 `npm run test` 由 CI 执行 |
| 定向 E2E | `npm run test:e2e -- <spec>` | 需先起本地服务；UI 改动按受影响流程定向跑 |
| 绑定类型生成 | `npm run cf:typegen` | 改 `wrangler.jsonc` 后同步 `@generated` `worker-configuration.d.ts` |

**Windows + WSL2 并行 Worktree 硬护栏（防清空主仓 `node_modules`）**：
1. 建/删仅用 `node ops/scripts/dev/worktree-new.mjs` 与 `worktree-gc.mjs`。
2. 默认 worktree 的 `node_modules` 为指向主仓的 junction（含 `.agent-no-install`）：禁在内跑 `npm ci`/`npm install`（改依赖加 `--isolated`），禁 `Remove-Item -Recurse` 直接删目录。
3. 禁在 WSL 内对 `/mnt/*` Windows 盘 worktree 跑 `git`；WSL 操作仅限原生 Linux 克隆（`~/work/track`）。
4. 最多 **2 个**写集互不重叠的模块并行；共享远端验证与发布严格串行。

---

## 3 · 工程规范与架构硬不变量（自动化门禁优先）

> 机器能校验的规则以 `eslint.config.js` / `.prettierrc` / `tsconfig*.json` / `ops/scripts/dev/check-*-gates.mjs` 为唯一真相源，本节仅声明硬边界与架构约束。

### 3.1 代码体量、模块化、SSOT 与合规标准
1. **文件行数与复杂度上限**（以 `eslint.config.js` 棘轮门禁为准，存量白名单只减不增）：
   - 业务代码（`src/**/*.ts`、`web/src/**/*.{ts,tsx}`、`shared/**/*.ts`，不含 `*.test.*`）：单文件 **`<= 400` 有效行**（不含空行与注释，`<= 300` 行建议拆分）、单函数 **`<= 80` 有效行**、圈复杂度 **`<= 15`**。
   - 运维脚本（`ops/`）建议 `<= 400` 行；单测文件（`*.test.*`）按行为域拆分，避免超过 `800` 行。
2. **单一事实真相源（SSOT，禁散布）**：跨端契约/枚举/过滤器只放 `shared/`，外部输入用 Zod 单点定义并经 `z.infer` 推导类型；CF 绑定以 `wrangler.jsonc` 为源经 `cf:typegen` 生成；配置常量、阈值与 CI 门禁定义禁止跨文件复制粘贴。
3. **模块化与归一化**：严格单向分层（薄路由 → 纯领域/热路径核 → `src/infra/` 门面）；同类连接器、参数解析、校验与错误处理必须复用统一归一化器，禁止各模块重复实现。
4. **行业规范基线**：遵循 **TypeScript Strict**、**Clean Code（SOLID / DRY / KISS）**、**Google TS Style** 与 **OWASP** 安全基线；新代码禁新增 `any`（边界用 `unknown` + Zod）与无原因的 `@ts-expect-error` / `eslint-disable`（豁免须单行写明原因与 Issue），禁硬编码密钥、生产 URL 或环境分支。

### 3.2 架构与领域红线
1. **基础设施单一入口**：D1 只走 `src/infra/db/`（禁裸 `.prepare/.batch/.withSession`）；KV 与边缘缓存只走 `src/infra/cache/`（禁直调 KV binding）。
2. **管理端守卫与 CSP**：`/api/admin/*` 仅允许在 `src/app.ts` 经 `requireAdmin` 全局挂载；CSP 内联脚本用内容哈希，禁 `unsafe-inline`。
3. **点击 `/c` 302 零同步查库**：热路径禁同步查 D1 / AE，`src/core/click-kernel/` 禁 import D1 / `infra/db` / `live-click-config`；写操作走 `c.executionCtx.waitUntil()`；目标客户端首跳 **P95 < 200ms**。
4. **单一配置 TTL（容量计数已解耦）**：路由与 Landing HTML 共用 `CLICK_CONFIG_CACHE_TTL`（支持 Flagship 热调）；Offer Cap / 实时容量计数按 #1746 已解耦出长 TTL 缓存以防超帽，禁为非容量配置新增平行 TTL 开关。
5. **存储演进红线**：D1 迁移 expand-only（只增不删改，不可回滚）；已上线 DO 类名禁改；`worker-configuration.d.ts` 禁手改。
6. **账本原子性**：转化 + 归因 + 出站 postback outbox 必须同批原子写（`|A−F| = 0`）；**金额允许负值**（退款扣回），禁加非负校验。
7. **前端原语与新增行门禁**：统一 Mantine 9 Token + `TcDataTable` 单一列状态源；新增 diff 行禁 `.tc-btn/.tc-select/.tc-input/.tc-modal` 与手写 `fixed inset-0`（改用 `Modal`/`Drawer`），新增交互控件显式尺寸 `>= 36px` 且零横向溢出。

---

## 4 · 交付与发布闭环

- **异步交付**：本地快检通过后走 `node ops/scripts/dev/module-deliver.mjs autopilot ... --no-wait --auto-merge`（参数、收件箱 `npm run inbox` 与重试口径见 `track-delivery` skill）；husky 已配置 `pre-commit`=`lint-staged`、`pre-push`=`npm run lint`。
- **CI 门禁真源**：阻塞与非阻塞门禁映射以 [`ops/scripts/dev/delivery-gates.mjs`](ops/scripts/dev/delivery-gates.mjs) 为唯一真相源，调整 CI 门禁必须同步更新该文件。
- **生产自动发布（默认路径）**：PR 合入 `main` 且 GitHub Actions 主 CI 阻塞门禁（`quality` / `unit` / `ops-gate` / `qa` / `cloudflare`）验证合格后，由 `.github/workflows/deploy.yml` 自动触发 Cloudflare 生产部署（`node ops/run.mjs deploy prod --yes --bypass`，Worker A 受保护发布通过后自动使用同一份 `dist/client` 同步发布 Worker B `keitaro-benchmark-admin` 防资产哈希漂移）并完成 `/api/health` 与 `wrangler deployments status` 权威版本核验，无需再在本机手动处理部署上线；本机 `node ops/run.mjs deploy prod --yes` 仅保留作为应急或需本机 strict 收据时的兜底入口（QA 接收器用 `npm run deploy:qa -- --yes`；持 Git common-dir 锁，残留锁不抢占）。**严禁**裸 `wrangler deploy` / `versions upload` / 远端 `d1 migrations apply` / 直推 `main`。

---

## 5 · 验收分层与独立复核

- **完成定义**：需求闭环 + 本地 `lint`/`typecheck`/定向单测 `exit 0` + 新行为先红后绿（UI 改动附本地定向 Playwright 结果）+ **非作者独立复核** + 未完项开 Issue 显式登记。
- **指标四要素**（缺一禁入文档或 Issue）：`基线 commit` · `核对日期` · `观测口径(客户端/Worker/实验室)` · `样本量+冷热分组`。
- **分层记账（禁越层冒充）**：`dev:local`（逻辑/往返）≠ `dev:remote`（远端数据链）≠ CI 绿（回归）≠ `health`+`wrangler deployments status` 100% 激活（仅证明上线，不冒充业务全流程验收）。

---

## 6 · 安全与生产资源授权

- **模拟生产读写已授权**：生产绑定当前为测试用模拟数据，已长期授权本地直连生产 Worker/D1/AE **读取、新增、更新**（免逐次请示、免切 Preview）；**删除远端数据、`purge` 及任何不可逆清理必须逐次明确批准**（脚本禁自动删远端数据）。
- **最小权限与脱敏**：Secrets 仅走 `wrangler secret` / `.dev.vars`；日志与 inbox 错误截断 4KB，禁落盘 token 或完整请求体。MCP 保持只读发现（CF MCP 仅 `search`/`docs` OAuth，禁 `execute` 与宽权限 token；GitHub 写只走 `gh` CLI）。D1 用量归因仅在 `x-d1-usage === D1_USAGE_TOKEN` 时启用。

---

## 7 · 用户明令硬约束（最高优先级，不可协商）

### 7.1 清理代码零功能损失（违反即回滚）
- **判据从紧**：不得丢失功能、降级能力或影响性能/体验；**拿不准 → 不清理，先报告**。禁删**入站参数别名（inbound parameter aliases）**及任何用户可见、可配置、影响归因的功能面。
- **删前必答三问并写进 PR**：① 全仓引用检索（含动态键、拼接、配置与数据键名）；② 存量数据依赖（D1 列/KV/AE 投影/用户配置）；③ 测试/文档/Issue 承诺。禁借「重构/精简」顺带删能力。
- **读写往返对称**：写入端接受的输入，读取端必须无损解析（如全角标点双侧 NFKC 归一化，严禁「写宽读严」致配置静默失效）；改解析校验**必补往返单测**。

### 7.2 受控 `--bypass` 发布授权
- 已授权模块迭代及 GitHub Actions 自动部署遇 `preflight / stage / reader-floor` 证据阻塞可直用 `deploy prod --yes --bypass`（免逐批请示），但**不豁免**已合并 PR、干净 `exact-main`、构建、D1/DO/capture、单次上传及权威版本+health 核验；须如实记 `evidenceMode=bypass`（不可作后续 strict floor）。

### 7.3 产品目标
- **完整替代并超越 Keitaro**：优先用 Cloudflare 原生能力（账户/三级域名自动化、`request.cf` 全字段 Bot、Workers 边缘性能、Flagship 热配）。更优替代方案须**先报告**（旧→新、范围、迁移与回滚路径）确认后再替换。

---

## 8 · 文档治理与核心索引

- **防漂移与单一排期真源（SSOT）**：依赖任何机制断言前**先核源码**；**GitHub Issues 为唯一需求、评审与排期 SSOT**（本地 `.agents/agile-todo.md` 仅为当前 Sprint 执行指针，不得与 Issue 结论冲突），易变状态不硬编码进 `AGENTS.md`。新文档必入 [`docs/README.md`](docs/README.md)，删改清断链；旧文档顶置「已过时→新证据」横幅；评审入 `docs/reviews/<date>-<scope>/`（带 `文件:行号`）。
- **核心入口**：[`README.md`](README.md) · [`docs/dual-worker-hot-path-architecture.md`](docs/dual-worker-hot-path-architecture.md) · [`docs/acceptance-contract.md`](docs/acceptance-contract.md) · [`ops/runbook/local-release.md`](ops/runbook/local-release.md) · [`docs/local-fixture-development.md`](docs/local-fixture-development.md) · [`docs/local-remote-development.md`](docs/local-remote-development.md) · [`docs/module-delivery-plan.md`](docs/module-delivery-plan.md) · [`docs/README.md`](docs/README.md)。
