# Cloudflare 存储与缓存收敛实施计划（M0 基线 + M1 零风险省钱）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在功能与点击 302 性能不退化的前提下，先建立可量化的成本/性能基线（M0），再落地一批零风险、可逐项回退的省钱改动（M1），为后续运行包、容量、DO 收敛（M2–M5）提供对照数据。

**Architecture:** 保持单 Worker；缓存优先：isolate memo → Cache API → KV（只存写入后不再修改的内容寻址数据）→ D1 真相源；不新增 Queues/Workflows/R2。M1 只改配置、日志、cron 隔离和报表缓存层，不动点击判定逻辑。

**Tech Stack:** Cloudflare Workers（Hono）、D1（读复制 + Sessions）、KV、Cache API、Durable Objects（SQLite）、Analytics Engine；Vitest（Worker 代码）、`node --test`（ops 脚本）、Playwright（e2e）。

**Spec:** GitHub #665 评论"定案 v2"（2026-11-30）与"存储架构梳理与收敛方案"；相关 #663 #664 #667 #494 #632/#633。

## Global Constraints

- 分支：从最新 `origin/main` 建隔离 worktree（主 checkout 落后 main 31 个提交，且有未提交改动，不在其上开发）。
- D1 迁移只允许 expand-only；本计划不新增 D1 迁移（游标复用现有 `app_meta(key,value,updated_at)`）。
- 禁止裸 `wrangler deploy`；发布只走 `node ops/run.mjs deploy prod --yes`（门禁阻塞时允许已授权的 `--bypass`，并如实记录）。
- 不删除任何远端数据或资源（KV namespace 只解绑不删除；`*_legacy` 表不在本计划内）。
- 客户端首跳 302 P95 目标严格 `< 200ms`；每个"达标"声明 ≥200 个样本，冷/热分开统计。
- Worker 侧稳态 302 P95 不得高于基线（#455：120–154ms）；每次点击同步 DO RPC 数不得增加。
- 新依赖：无。
- 交付按模块整批：M1 作为一个 PR 发布；PR 前跑完整 preflight，并经独立 reviewer 审查。

## Review Focus

1. **跟踪域（`adminDashboardAllowed=false`）访问 `/`、`/campaigns` 等 SPA 路径**：仍须被 Host 策略拦截返回 404 JSON，不能因 `run_worker_first` 改成数组而直出管理外壳。→ Task 5 Step 1 的测试锁定。
2. **`/assets/<不存在>.js`**：行为与现状一致（由 ASSETS 的 SPA fallback 处理），不得出现 500。→ Task 5 Step 6 的线上核验。
3. **staging 与 prod 共用同一个 Worker**：报表 Cache API 的键必须包含环境与数据集，两个环境不能互读缓存。→ Task 9 Step 1 的测试锁定。
4. **Cache API 不可用（workers.dev、单测、`caches` 未定义）或负载超限**：必须直接回源计算，不抛异常，也不写缓存。→ Task 9 Step 1 的测试锁定。
5. **ledger 游标迁移后的首次运行**（D1 中尚无游标、KV 中还留着旧游标）：从头开始调度，幂等、不重复计数，也不再读写 KV。→ Task 10 Step 1 的测试锁定。
6. **5xx 与慢请求的日志**：降低采样后，"必记"判定仍覆盖 status ≥ 500 和慢请求。→ Task 6 Step 1 的测试锁定。

---

## 需求澄清（§11）

- **为什么现在做**：用户要求在功能完整的前提下性能最强、成本最低，尽可能利用缓存、减少模块。审计发现最大的可变成本来自三处：静态资源经过 Worker、日志全量采样、每次点击多次 DO 写入。
- **真实目标**：每百万次点击的综合成本下降，同时 302 P95 不退化。成本以 S0 实测用量乘官方单价计算，不用估算值宣称达标。
- **职能面**：平台基建（配置、缓存、观测）；后端（cron、报表缓存）；投流与归因（M2 之后的运行包与 DO 收敛，本计划只做基线）。
- **已裁决**：不启用 Queues、Workflows、R2；不拆分 Worker；采用 Versions 发布；容量临界区阈值默认 max(10%, 5 笔)（M3 使用）。
- **待用户确认**：删除 9 张 `*_legacy` 表（不在本计划内）。
- **定案 v2 中 S1 阶段、但未纳入本计划的项及去向**：
  - IP 库锁改为 D1 条件写：随 #663 模块包（C5）交付，因为它和 IP 库任务改的是同一批代码。
  - 登录锁定改为 D1 计数：随 #666 鉴权加固交付；属于 auth 高风险变更，需要单独审查。
  - `LANDING_PAGE_CACHE` 并入主 namespace：随 M2 运行包一起做，因为涉及 ZIP 数据迁移。

## 里程碑链（§9）

| 里程碑 | 可验证交付物 | 继续 / 调整 / 终止判据 | 假设 |
|---|---|---|---|
| **M0 基线**（本计划 Task 1–4） | `docs/evidence/2026-12-cf-baseline.md`：冷/热 P95、各层命中率、每百万次点击的用量与成本 | 继续：基线齐全且可复现。调整：GraphQL 数据集缺字段时改用 dashboard 导出并注明。终止：无 | 生产当前是模拟流量；单机探测只代表本机所在地区 |
| **M1 零风险省钱**（本计划 Task 5–11） | 一个 PR 加一次发布；静态资源不计入 Worker 调用；Logs 事件量下降 ≥90%；`AE_STATS_CACHE` 解绑 | 继续：非回退判据全部通过。调整：Issues 漏报异常时把日志采样提到 0.2。终止：Host 策略 e2e 出现回退，立即回滚配置 | `run_worker_first` 数组模式与 vite 插件兼容（官方要求 vite-plugin ≥1.7.0；当前 ^1.70.0） |
| M2 运行包 | 另写计划（M0 通过后） | 影子双读差异为 0 才切换 | KV `cacheTtl` 最小 30s |
| M3 容量跃迁 | 另写计划（前置：#632/#633 合并） | 临界区超发不高于现状 | 计数已修正 |
| M4 DO 收敛 | 另写计划（前置：在测试 DO 上实测 deleteAll/DELETE 的计费行数） | 每次点击同步 RPC ≤1，DO 成本下降 | 短 subid 可以编码分片键 |
| M5 Versions 发布 | 另写计划（与 #670 合并） | 连续 5 次发布 strict 成功 | DO 类变更仍走 deploy |

## 验收与度量（§12）

| KPI | 阈值 | 测试脚本 / 命令 | 测量方法 |
|---|---|---|---|
| 客户端首跳 302 P95（热） | < 200ms，且不高于 M0 基线 | `node ops/scripts/dev/latency-probe.mjs <clickUrl> 200 20000 <expectedDest>` | 输出 `byTemperature.hot.p95`，≥200 个样本 |
| 客户端首跳 302 P95（冷） | 记录基线（M1 不要求下降） | 同上 | `byTemperature.cold`，cold = `cfg-src:d1` 或 `cap-src:d1` |
| Worker 侧稳态 P95 | ≤ M0 基线 | 同上 | `worker` 的 Server-Timing |
| 静态资源请求是否经过 Worker | 0 | `curl -sI https://p.isuyee.com/assets/<入口 chunk>` | 响应中不含 `server-timing: worker` |
| Workers Logs 事件 / 日 | 较 M0 下降 ≥90% | `node ops/scripts/dev/cf-usage-baseline.mjs --days 1` | 用量脚本的 `logsEvents` |
| KV 写入 / 日 | 较 M0 下降 | 同上 | `kv.writes` |
| 每百万次点击综合成本 | < M0 | 同上 | `unitCosts().perMillionClicksUsd` |
| 单测 / 类型检查 / lint / e2e | 退出码均为 0 | `npm run typecheck; npm run lint; npm test; npx playwright test e2e/<受影响 spec>` | 记录退出码 |

---

## 文件结构

| 文件 | 职责 | 任务 |
|---|---|---|
| `ops/scripts/dev/latency-probe-evidence.mjs`（改） | 验收阈值常量与判定 | 2 |
| `ops/scripts/dev/latency-probe.mjs`（改） | 采样、冷热分组 | 2 |
| `ops/scripts/dev/cf-usage-pricing.mjs`（新） | 官方单价表与纯函数成本模型 | 3 |
| `ops/scripts/dev/cf-usage-baseline.mjs`（新） | GraphQL 拉取用量，输出 JSON | 3 |
| `docs/evidence/2026-12-cf-baseline.md`（新） | M0 基线报告 | 4 |
| `src/lib/host-policy.ts`（改） | 导出资源绕过模式，与 `isAssetPath` 同源 | 5 |
| `wrangler.jsonc`（改） | `run_worker_first` 数组、日志采样、解绑 `AE_STATS_CACHE` | 5, 6, 10 |
| `src/lib/assets-routing-config.test.ts`（新） | 配置与白名单一致性守卫 | 5 |
| `src/lib/request-log.ts`（改） | 只记必要请求 | 6 |
| `src/cron.ts`（改） | 小时任务逐个隔离 | 7 |
| `shared/export-limits.ts`（新） | 导出字节上限的单一来源 | 8 |
| `src/lib/edge-cache.ts`（新） | Cache API 读穿缓存 helper | 9 |
| `src/routes/report.ts`、`src/routes/stats.ts`、`src/lib/report-object.ts`、`src/lib/flow-click-counts.ts`（改） | 改用 edge-cache | 9 |
| `src/lib/flow-click-ledger-schedule.ts`（改） | 游标迁到 D1 `app_meta` | 10 |
| `src/types.ts`、`.wrangler.dev-remote.jsonc`（改） | 移除 `AE_STATS_CACHE` | 10 |

---

### Task 1: 恢复本地环境并记录基线门禁

**Files:** 无代码改动；输出 `tmp/m0/env-baseline.log`

- [ ] **Step 1: 建立隔离 worktree**

Run: `git fetch origin main && git worktree add ../track-m1-storage origin/main -b perf/storage-m1`
Expected: exit 0；新目录 HEAD 等于 `origin/main`

- [ ] **Step 2: 安装依赖**

Run（新 worktree 内）: `npm ci > tmp/m0/npm-ci.log 2>&1; echo $?`
Expected: `0`，且 `node_modules/.bin/tsc` 存在

- [ ] **Step 3: 记录基线门禁**

Run: `npm run typecheck > tmp/m0/tc.log 2>&1; echo tc=$?; npm run lint > tmp/m0/lint.log 2>&1; echo lint=$?; npm test > tmp/m0/test.log 2>&1; echo test=$?`
Expected: 三个退出码均为 0。不为 0 时记录首个失败并停止，先查根因（属于既有问题还是环境问题）。

### Task 2: 302 探针对齐 200ms 并按冷热分组

**Files:**
- Modify: `ops/scripts/dev/latency-probe-evidence.mjs`
- Modify: `ops/scripts/dev/latency-probe.mjs`
- Test: `ops/scripts/dev/latency-probe-evidence.test.mjs`

**Interfaces:**
- Produces: `STRICT_P95_MS = 200`、`MIN_ACCEPTANCE_SAMPLES = 200`、`strictProbePasses(requested: number, successful: number, p95: number): boolean`、`sampleTemperature(serverTiming: string | null): "hot" | "cold" | "unknown"`

- [ ] **Step 1: 写失败测试**

```js
test("acceptance requires >=200 samples, all successful, P95 strictly below 200ms", () => {
  assert.equal(strictProbePasses(200, 200, 199.999), true);
  assert.equal(strictProbePasses(199, 199, 1), false);
  for (const p95 of [200, 201, NaN, null]) assert.equal(strictProbePasses(200, 200, p95), false);
  assert.equal(strictProbePasses(200, 199, 1), false);
});
test("temperature is cold when config or capacity came from D1", () => {
  assert.equal(sampleTemperature("worker;dur=90, cfg-src:memo;dur=0, cap-src:cache;dur=0"), "hot");
  assert.equal(sampleTemperature("worker;dur=900, cfg-src:d1;dur=0, cap-src:memo;dur=0"), "cold");
  assert.equal(sampleTemperature("worker;dur=900, cfg-src:kv;dur=0, cap-src:d1;dur=0"), "cold");
  assert.equal(sampleTemperature(null), "unknown");
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `node --test ops/scripts/dev/latency-probe-evidence.test.mjs`
Expected: FAIL（阈值仍为 300，`sampleTemperature` 未定义）

- [ ] **Step 3: 实现**

在 evidence 模块中修改常量，并新增 `sampleTemperature`。解析方式复用 `latency-probe.mjs` 中 `configSource` 的正则风格，同时识别 `cap-src:(memo|cache|kv|d1|none)`。`latency-probe.mjs` 改为从 evidence 导入 `sampleTemperature`，在输出 JSON 中新增 `byTemperature: { hot: summarize(...), cold: summarize(...), unknown: n }`，保留原有的 `bySource`。删除旧测试中 300ms 的断言。

- [ ] **Step 4: 运行，确认通过**

Run: `node --test ops/scripts/dev/latency-probe-evidence.test.mjs ops/scripts/dev/latency-probe.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ops/scripts/dev/latency-probe*.mjs
git commit -m "test(perf): align 302 probe acceptance to 200ms with hot/cold split (#664)"
```

### Task 3: 用量基线脚本与成本模型

**Files:**
- Create: `ops/scripts/dev/cf-usage-pricing.mjs`
- Create: `ops/scripts/dev/cf-usage-baseline.mjs`
- Test: `ops/scripts/dev/cf-usage-pricing.test.mjs`

**Interfaces:**
- Produces:
  - `PRICES`（只读对象，带官方文档出处注释）
  - `type UsageSnapshot = { days, workerRequests, workerCpuMs, doRequests, doRowsRead, doRowsWritten, kvReads, kvWrites, d1RowsRead, d1RowsWritten, logsEvents, aeWrites, clicks }`
  - `unitCosts(usage: UsageSnapshot, prices = PRICES): { monthlyUsd: Record<string, number>, perMillionClicksUsd: number }`

- [ ] **Step 1: 写失败测试**

用以下官方单价断言：Workers 请求 $0.30/M（每月含 10M）、CPU $0.02/M ms（每月含 30M）；DO 请求 $0.15/M（含 1M）、DO 行写入 $1.00/M（含 50M）；KV 读 $0.50/M（含 10M）、写 $5.00/M（含 1M）；D1 行读 $0.001/M（含 25B）、行写 $1.00/M（含 50M）；Logs $0.60/M（含 20M）；AE 写入 $0.25/M（含 10M）。

```js
test("charges only usage above monthly inclusions, prorated by days", () => {
  const u = { days: 30, workerRequests: 20e6, workerCpuMs: 30e6, doRequests: 1e6, doRowsRead: 0, doRowsWritten: 60e6,
    kvReads: 0, kvWrites: 2e6, d1RowsRead: 0, d1RowsWritten: 0, logsEvents: 40e6, aeWrites: 0, clicks: 20e6 };
  const r = unitCosts(u);
  assert.equal(r.monthlyUsd.workerRequests, 3.0);
  assert.equal(r.monthlyUsd.doRowsWritten, 10.0);
  assert.equal(r.monthlyUsd.kvWrites, 5.0);
  assert.equal(r.monthlyUsd.logsEvents, 12.0);
  assert.equal(r.monthlyUsd.workerCpuMs, 0);
});
test("perMillionClicks uses marginal unit prices without inclusions", () => {
  const u = { days: 30, workerRequests: 1e6, workerCpuMs: 5e6, doRequests: 4e6, doRowsRead: 0, doRowsWritten: 8e6,
    kvReads: 0, kvWrites: 0, d1RowsRead: 0, d1RowsWritten: 0, logsEvents: 2e6, aeWrites: 1e6, clicks: 1e6 };
  // 0.30 + 0.10 + 0.60 + 8.00 + 1.20 + 0.25
  assert.equal(Math.round(unitCosts(u).perMillionClicksUsd * 100) / 100, 10.45);
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `node --test ops/scripts/dev/cf-usage-pricing.test.mjs`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `cf-usage-pricing.mjs`**

成本按两种口径计算：
- **月度**：按天数折算免费额度后，只对超出部分计费。
- **每百万次点击**：使用边际单价（不扣免费额度），这样随流量增长的单价可以直接比较。

- [ ] **Step 4: 运行，确认通过**

Run: `node --test ops/scripts/dev/cf-usage-pricing.test.mjs`
Expected: PASS

- [ ] **Step 5: 实现 `cf-usage-baseline.mjs --days N`**

- 鉴权读 `CLOUDFLARE_API_TOKEN`；网络经 `HTTPS_PROXY`（127.0.0.1:7897）。
- 调用 `POST https://api.cloudflare.com/client/v4/graphql`。
- **先对 schema 做 introspection**，固定 Workers 调用、DO 调用与存储、KV 操作、D1 的数据集名和字段名。数据集或字段不存在时，在输出中写 `null` 并加 `missing` 列表，不能伪造为 0。
- 点击数取 AE `keitaro_click_events` 的 `SUM(_sample_interval)`。
- 输出 `UsageSnapshot` 加 `unitCosts` 结果的 JSON。

- [ ] **Step 6: 冒烟**

Run: `node ops/scripts/dev/cf-usage-baseline.mjs --days 1 > tmp/m0/usage-1d.json; echo $?`
Expected: `0`；JSON 中 `workerRequests` 为数字，`missing` 已列出

- [ ] **Step 7: Commit**

```bash
git add ops/scripts/dev/cf-usage-*.mjs
git commit -m "feat(ops): add Cloudflare usage baseline and unit cost model (#665)"
```

### Task 4: 采集 M0 基线并做门禁评审

**Files:** Create `docs/evidence/2026-12-cf-baseline.md`

- [ ] **Step 1: 热击探测**

对同一 Campaign 先预热 10 次，再执行 `node ops/scripts/dev/latency-probe.mjs <clickUrl> 200 20000 <expectedDest>`。
Expected: 输出含 `byTemperature`；记录 `hot.p95`、`worker` 的 p95。

- [ ] **Step 2: 冷击探测**

管理端保存一次该 Campaign（推进代次）后立即执行同一命令 200 次，记录 `cold.n` 与 `cold.p95`。说明：容量 TTL 为 2s，冷样本会自然出现。

- [ ] **Step 3: 7 天用量**

Run: `node ops/scripts/dev/cf-usage-baseline.mjs --days 7 > tmp/m0/usage-7d.json`
Expected: 生成 `perMillionClicksUsd`

- [ ] **Step 4: 写基线报告并评论 #665**

报告包含：命令、原始输出摘要、退出码、样本数、探测所在地区（单机，标注局限）、`missing` 字段。在 #665 评论 M0 结论，按里程碑表判定"继续 / 调整"。

- [ ] **Step 5: Commit**

```bash
git add docs/evidence/2026-12-cf-baseline.md
git commit -m "docs(evidence): record M0 Cloudflare cost and latency baseline (#665)"
```

### Task 5: 静态资源绕过 Worker（`run_worker_first` 数组）

**Files:**
- Modify: `src/lib/host-policy.ts:62-88`
- Modify: `wrangler.jsonc` 的 `assets` 块（及注释）、`src/app.ts:47-49` 的注释
- Test: `src/lib/assets-routing-config.test.ts`

**Interfaces:**
- Produces: `ASSET_BYPASS_PATTERNS: readonly string[]`，取值为 `"!/assets/*"` 加上 `ASSET_EXACT` 中每一项前面加 `!` 后的结果；`isAssetPath` 与它同源。

- [ ] **Step 1: 写失败测试**

```ts
it("run_worker_first is an array: /* first, assets bypass exactly matches isAssetPath whitelist", () => {
  // 读取 wrangler.jsonc（同 do-entry-exports.test.ts 的去注释方式），解析 assets.run_worker_first
  expect(Array.isArray(rwf)).toBe(true);
  expect(rwf[0]).toBe("/*");
  expect(new Set(rwf.slice(1))).toEqual(new Set(ASSET_BYPASS_PATTERNS));
  expect(rwf.length).toBeLessThanOrEqual(100);
  for (const p of ASSET_BYPASS_PATTERNS) expect(isAssetPath(p.slice(1).replace("*", "x.js"))).toBe(true);
});
it("SPA shell paths are never bypassed", () => {
  for (const p of ["/", "/campaigns", "/login", "/index.html"]) expect(isAssetPath(p)).toBe(false);
});
```

另外确认现有 Host 策略相关单测在改动后仍全部通过，例如 `src/lib/host-policy*.test.ts`、`src/app*.test.ts` 中跟踪域 `adminDashboardAllowed=false` 访问 `/` 返回 404 的用例；没有此用例就补上。

- [ ] **Step 2: 运行，确认失败**

Run: `npx vitest run src/lib/assets-routing-config.test.ts`
Expected: FAIL（`run_worker_first` 仍为 `true`）

- [ ] **Step 3: 实现**

在 `host-policy.ts` 中导出 `ASSET_BYPASS_PATTERNS`；`wrangler.jsonc` 中设置 `"run_worker_first": ["/*", ...ASSET_BYPASS_PATTERNS 的字面值]`（生产和 staging 两个 env 块都改）；把两处注释更新为"只放行 isAssetPath 白名单，SPA 外壳仍然先进 Worker"。

- [ ] **Step 4: 运行，确认通过**

Run: `npx vitest run src/lib/assets-routing-config.test.ts src/lib/host-policy && npm run build > tmp/m1/build.log 2>&1; echo $?`
Expected: PASS；build 退出码 0

- [ ] **Step 5: Commit**

```bash
git add src/lib/host-policy.ts src/lib/assets-routing-config.test.ts wrangler.jsonc src/app.ts
git commit -m "perf(assets): serve hashed static assets without invoking the Worker (#665)"
```

- [ ] **Step 6: 上线后核验（在 Task 11 中执行）**

- `curl -sI https://p.isuyee.com/assets/<入口 chunk>`：200，且不含 `server-timing: worker`。
- `curl -sI https://p.isuyee.com/assets/does-not-exist.js`：不是 5xx。
- 跟踪域访问 `/`：返回 404 JSON。

### Task 6: 请求日志按需输出并降低采样

**Files:**
- Modify: `src/lib/request-log.ts`
- Modify: `wrangler.jsonc` 的 `observability`（两个 env）
- Test: `src/lib/request-log.test.ts`

**Interfaces:**
- Produces: `SLOW_REQUEST_MS = 1000`、`shouldLogRequest(status: number, durationMs: number): boolean`

- [ ] **Step 1: 写失败测试**

```ts
it("logs errors and slow requests only", () => {
  expect(shouldLogRequest(302, 40)).toBe(false);
  expect(shouldLogRequest(200, 999)).toBe(false);
  expect(shouldLogRequest(200, 1000)).toBe(true);
  expect(shouldLogRequest(404, 5)).toBe(true);
  expect(shouldLogRequest(500, 5)).toBe(true);
  expect(shouldLogRequest(429, 5)).toBe(true);
});
it("requestLogger emits nothing for a fast 302", async () => { /* spy console.log, call middleware, expect not called */ });
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx vitest run src/lib/request-log.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`requestLogger` 在 `next()` 之后计算耗时，只有 `shouldLogRequest(...)` 为真才 `console.log`；status ≥ 500 时改用 `console.error`。`wrangler.jsonc` 中设置 `logs.head_sampling_rate: 0.05`、`traces.head_sampling_rate: 0.01`，保留 `invocation_logs` 与 `issues.enabled`。

- [ ] **Step 4: 运行，确认通过**

Run: `npx vitest run src/lib/request-log.test.ts src/app.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/request-log.ts src/lib/request-log.test.ts wrangler.jsonc
git commit -m "perf(observability): log only errors and slow requests, sample logs at 5% (#665)"
```

- [ ] **Step 6: Issues 覆盖核验（在 Task 11 中执行）**

上线后用已存在的 404/500 路径制造 20 次失败，确认 Workers Issues 中的分组计数。若明显低于 20（说明 Issues 同样受头部采样影响），把 `logs.head_sampling_rate` 调到 0.2 并记录。

### Task 7: cron 小时任务逐个隔离（#663 C1）

**Files:**
- Modify: `src/cron.ts:156-200`
- Test: `src/cron.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
it("hourly tasks are isolated: ledger failure does not skip rollup or domain checks", async () => {
  mocks.runFlowClickLedger.mockRejectedValueOnce(new Error("boom"));
  await runScheduled(/* minute 7 */);
  expect(mocks.runRollup).toHaveBeenCalledTimes(1);
  expect(mocks.runDomainChecks).toHaveBeenCalledTimes(1);
  expect(errorLogs).toContainEqual(expect.objectContaining({ event: "flow-click-ledger-failed" }));
});
it("rollup failure does not skip domain checks", async () => { /* runRollup rejects → runDomainChecks still called */ });
```

（沿用 `cron.test.ts` 现有的 `mocks` 与调度入口写法；必要时为 `flow-click-ledger-schedule` 补 `vi.mock`。）

- [ ] **Step 2: 运行，确认失败**

Run: `npx vitest run src/cron.test.ts`
Expected: FAIL（异常向上冒泡）

- [ ] **Step 3: 实现**

ledger、rollup、domain-check 各自包在 try/catch 中；失败时 `console.error(JSON.stringify({ event: "<task>-failed", cron, error }))`，沿用该文件其他任务的写法。rollup 的成功日志保持不变。

- [ ] **Step 4: 运行，确认通过**

Run: `npx vitest run src/cron.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/cron.ts src/cron.test.ts
git commit -m "fix(cron): isolate hourly ledger, rollup and domain checks (#663)"
```

### Task 8: 导出上限低于 D1 单行限制（#667）

**Files:**
- Create: `shared/export-limits.ts`
- Modify: `web/src/lib/csv.ts:5`、`src/routes/exports.ts:17,104`
- Test: `src/routes/exports.test.ts`

**Interfaces:**
- Produces: `D1_MAX_ROW_BYTES = 2_000_000`、`EXPORT_MAX_CONTENT_BYTES = 1_900_000`（预留 100KB 给同一行的其他列）。`CSV_EXPORT_MAX_BYTES` 改为重新导出这个值。

- [ ] **Step 1: 写失败测试**

```ts
it("export content limit leaves headroom under the D1 2,000,000-byte row limit", () => {
  expect(EXPORT_MAX_CONTENT_BYTES).toBeLessThanOrEqual(D1_MAX_ROW_BYTES - 100_000);
  expect(CSV_EXPORT_MAX_BYTES).toBe(EXPORT_MAX_CONTENT_BYTES);
});
it("1,999,999-byte content is rejected with 413, not a D1 500", async () => { /* POST → 413 */ });
```

现有的"恰好等于上限"用例会自动跟随新常量。

- [ ] **Step 2: 运行，确认失败**

Run: `npx vitest run src/routes/exports.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**：新建常量模块，两处改为引用它。

- [ ] **Step 4: 运行，确认通过**

Run: `npx vitest run src/routes/exports.test.ts src/routes/exports-pagination.test.ts web/src/lib/csv*.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add shared/export-limits.ts web/src/lib/csv.ts src/routes/exports.ts src/routes/exports.test.ts
git commit -m "fix(exports): keep export content under D1 row size limit (fix #667)"
```

### Task 9: 报表缓存从 KV 改为 Cache API

**Files:**
- Create: `src/lib/edge-cache.ts`
- Test: `src/lib/edge-cache.test.ts`
- Modify: `src/routes/report.ts:69-92`（删除 `cachedRows`，改用新 helper）、`src/routes/stats.ts:76`、`src/lib/report-object.ts:240`、`src/lib/flow-click-counts.ts:85-160`、`src/lib/cache.ts`（注释与 TTL 名称）

**Interfaces:**
- Produces: `edgeCachedJson<T>(key: string, ttlSeconds: number, compute: () => Promise<T>, opts?: { cache?: Cache | null; maxBytes?: number }): Promise<T>`
  - 缓存键 URL：`https://edge-cache.internal/v1/${encodeURIComponent(key)}`。
  - `opts.cache` 缺省时取 `caches.default`，不可用就直接回源。
  - `maxBytes` 默认 1MiB，超出不写缓存。
  - 写入用 `Cache-Control: max-age=ttlSeconds`，不 await，失败吞掉。
- Consumes: `reportCacheKey(scope, environment, values)`（已包含环境与数据集）

- [ ] **Step 1: 写失败测试**

```ts
it("returns cached JSON on hit without calling compute", async () => { /* fake Cache with match→Response(JSON) */ });
it("computes and stores on miss with max-age=ttl", async () => { /* expect put called with cache-control max-age=120 */ });
it("falls back to compute when cache is null or match throws", async () => { /* no throw */ });
it("does not store payloads larger than maxBytes", async () => { /* put not called */ });
it("staging and prod report keys never collide", async () => {
  expect(await reportCacheKey("campaign", "staging", ["1"])).not.toBe(await reportCacheKey("campaign", "production", ["1"]));
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx vitest run src/lib/edge-cache.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 helper，替换 4 个消费方**

`flow-click-counts` 保留自身的 `{ at, data }` 新鲜度语义（`CACHE_AGE_MS`），只把存储层从 `env.AE_STATS_CACHE` 换成 `edgeCachedJson`，或把 Cache API 读写封装成同一个模块中的小函数。现有的 `bypassCache` 选项保持可用。

- [ ] **Step 4: 运行，确认通过**

Run: `npx vitest run src/lib/edge-cache.test.ts src/routes/report.test.ts src/routes/stats.test.ts src/lib/report-object.test.ts src/lib/flow-click-counts.test.ts`
Expected: PASS（原先断言"KV 命中"的用例改为断言"注入的 fake cache 命中"）

- [ ] **Step 5: Commit**

```bash
git add src/lib/edge-cache.ts src/lib/edge-cache.test.ts src/routes/report.ts src/routes/stats.ts src/lib/report-object.ts src/lib/flow-click-counts.ts src/lib/cache.ts
git commit -m "perf(reports): cache report results in Cache API instead of KV (#665)"
```

### Task 10: ledger 游标迁到 D1，并解绑 `AE_STATS_CACHE`

**Files:**
- Modify: `src/lib/flow-click-ledger-schedule.ts:30-100`
- Test: `src/lib/flow-click-ledger-schedule.test.ts`
- Modify: `wrangler.jsonc`（两个 env 都移除 `AE_STATS_CACHE`）、`.wrangler.dev-remote.jsonc`、`src/types.ts`

**Interfaces:**
- Produces: 游标键 `flow-click-ledger:cursor:${role}` 存在 `app_meta.key`，值放 `app_meta.value`。
  - 读取：`SELECT value FROM app_meta WHERE key=?`。
  - 写入：`INSERT INTO app_meta(key,value,updated_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`。
  - 删除每秒一次的 KV 写入间隔逻辑（`CURSOR_WRITE_MIN_GAP_MS`）。

- [ ] **Step 1: 写失败测试**（使用仓库现有的 sqlite-d1 测试替身）

```ts
it("first run with no D1 cursor starts from 0 and persists progress in app_meta", async () => { /* expect app_meta row */ });
it("never reads or writes KV even if a legacy KV cursor exists", async () => { /* env without AE_STATS_CACHE works; code !== 'binding_missing' */ });
it("resumes from the stored cursor on the next run without reprocessing earlier campaigns", async () => { });
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx vitest run src/lib/flow-click-ledger-schedule.test.ts`
Expected: FAIL（返回 `binding_missing`，或仍在调用 KV）

- [ ] **Step 3: 实现游标迁移，移除绑定**

`binding_missing` 的判断改为只检查 `DB`。移除 `Env` 中的 `AE_STATS_CACHE` 后，运行 typecheck，确认没有任何残余引用。

- [ ] **Step 4: 运行，确认通过**

Run: `npx vitest run src/lib/flow-click-ledger-schedule.test.ts src/cron.test.ts && npm run typecheck > tmp/m1/tc.log 2>&1; echo $? && git grep -n AE_STATS_CACHE -- src web shared wrangler.jsonc .wrangler.dev-remote.jsonc`
Expected: PASS；typecheck 退出码 0；grep 无输出（docs 中的历史记录除外）

- [ ] **Step 5: Commit**

```bash
git add src/lib/flow-click-ledger-schedule.ts src/lib/flow-click-ledger-schedule.test.ts wrangler.jsonc .wrangler.dev-remote.jsonc src/types.ts
git commit -m "refactor(ledger): persist flow ledger cursor in D1 and unbind AE_STATS_CACHE (#665 #627)"
```

### Task 11: M1 整批发布与上线核验

**Files:**
- 修改 `wrangler.jsonc` 的 `limits.cpu_ms`（数值取 M0 实测 cron 峰值 CPU 的 3 倍，且不低于 30000）
- 新建 `docs/evidence/2026-12-m1-release.md`

- [ ] **Step 1: 设置 CPU 上限**

依据 Task 4 的基线，在 `wrangler.jsonc` 中设置 `limits.cpu_ms`，并在注释中写明来源数字。

- [ ] **Step 2: 完整 preflight**

Run: `node ops/scripts/dev/preflight-push.mjs > tmp/m1/preflight.log 2>&1; echo $?`
Expected: `0`

- [ ] **Step 3: 独立审查**

派一个干净上下文、只读的 reviewer 审查整个分支 diff，对照本计划的 Review Focus 与 Global Constraints，出具 `VERDICT: APPROVED | CHANGES_REQUIRED`。P0/P1 问题必须清零。

- [ ] **Step 4: 发 PR 并合并**

PR 标题：`perf(cost): M1 zero-risk Cloudflare savings (#665 #663 #667)`。描述包含变更动机、各 Task 的测试证据，以及回滚方式：
- 配置项逐个还原；
- `wrangler rollback` 到上一版本；
- KV namespace 未删除，可以重新绑定。

- [ ] **Step 5: 发布**

在干净且等于 `origin/main` 的 checkout 中运行：`node ops/run.mjs deploy prod --yes > tmp/m1/deploy.log 2>&1; echo $?`
Expected: `0`。门禁阻塞时按授权改用 `--bypass`，并在证据文档中如实记录。

- [ ] **Step 6: 上线核验**

按顺序执行：Task 5 Step 6；Task 6 Step 6；`GET /api/health` 返回 200 且版本号等于本次发布；热击探测 200 次（Worker 侧 p95 ≤ M0 基线）；第二天运行 `cf-usage-baseline.mjs --days 1` 与 M0 对比 Logs 事件和 KV 写入。任一判据不通过，回滚对应配置并在 #665 评论。

- [ ] **Step 7: 账户花费告警（运维操作）**

在 Cloudflare dashboard 的 Billing → Spend management 中，为 Workers 和 Durable Objects 各设一条邮件告警，阈值为 M0 月度估算值的 2 倍。只设告警，不设会中断服务的 spending limit。

- [ ] **Step 8: 收尾**

写入证据文档并 commit；在 #665、#663 评论结果；#667 带验证证据关闭。worktree 保持干净或删除。
