# 管理端列表读延迟优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把管理端实体列表的 Worker 处理时间从 ~355ms 降到 ≤100ms，同时保证写后首次列表可见。

**Architecture:** 列表 GET 改为在一条 D1 `batch` 里同时取列表与 COUNT（一次网络往返），并默认使用 D1 Sessions API 的 `first-unconstrained` 副本会话；写操作后前端 15s 内自动带 `fresh=1` 走主库。回滚开关 `ADMIN_READ_MODE=primary`。

**Tech Stack:** TypeScript / Hono / Cloudflare Workers / D1 Sessions API / React + TanStack Query / Vitest。

**Spec:** `docs/superpowers/specs/2026-11-24-admin-list-read-latency-design.md`

## Global Constraints

- 不新增运行时依赖。
- 管理端 HTTP 继续 `Cache-Control: no-store`；不得为管理数据引入 KV/Cache API 响应缓存。
- 查询计划必须保持索引扫描；禁止 `COUNT(*) OVER ()` 之类引入 `SCAN` + `USE TEMP B-TREE FOR ORDER BY` 的写法。
- 不改点击交付路径、容量计算语义、写路径与分页参数契约。
- 文件 UTF-8 无 BOM；注释风格与仓库现有中文注释一致。
- 每个 commit 使用 Conventional Commits，末尾附 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 执行前置：从 `main` 新建分支与独立 worktree（当前 checkout 有 `feat/bot-identification` 的未提交文件，禁止混入本次改动）。

## Review Focus

1. `fresh` 传非法值（如 `fresh=true`）必须 400，不得静默按副本读。→ Task 2
2. `offset` 超过 total 时，`total` 仍须是过滤后的真实数，不能变 0。→ Task 2
3. 无 `withSession` 的环境（本地 `wrangler dev`、单测）必须原样使用 DB，不得抛错。→ Task 1
4. 失败的写（4xx/5xx）不得打开 fresh 窗口；GET 也不得打开。→ Task 3
5. 列表与 COUNT 必须共享同一份 WHERE 参数，过滤后的 total 与 rows 一致。→ Task 2

---

### Task 1: 管理端读模式与会话选择

**Files:**
- Modify: `src/lib/hot-path-session.ts`
- Test: `src/lib/hot-path-session.test.ts`

**Interfaces:**
- Produces:
  - `adminReadMode(value: unknown): HotPathReadMode` — 只认 `"primary"`（大小写/空白容错），其余一律 `"replica"`。
  - `adminReadSession<T extends { withSession?: (constraint: string) => unknown }>(database: T, mode?: HotPathReadMode): T` — 委托 `hotPathSession(database, mode)`。

- [ ] **Step 1: 写失败测试**

在 `src/lib/hot-path-session.test.ts` 追加：

```ts
import { adminReadMode, adminReadSession } from "./hot-path-session";

describe("adminReadMode", () => {
  it("只认 primary，其余一律 replica", () => {
    expect(adminReadMode(undefined)).toBe("replica");
    expect(adminReadMode("")).toBe("replica");
    expect(adminReadMode("replica")).toBe("replica");
    expect(adminReadMode("primary")).toBe("primary");
    expect(adminReadMode(" PRIMARY ")).toBe("primary");
  });
});

describe("adminReadSession", () => {
  it("replica 模式用 first-unconstrained；primary 模式用 first-primary", () => {
    const calls: string[] = [];
    const db = { withSession: (constraint: string) => (calls.push(constraint), { inner: true }) };
    adminReadSession(db as never);
    adminReadSession(db as never, "primary");
    expect(calls).toEqual(["first-unconstrained", "first-primary"]);
  });

  it("无 withSession 时原样返回", () => {
    const plain = { prepare: () => undefined };
    expect(adminReadSession(plain as never)).toBe(plain);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/lib/hot-path-session.test.ts`
Expected: FAIL — `adminReadMode is not a function`（或 import 解析失败）。

- [ ] **Step 3: 实现**

在 `src/lib/hot-path-session.ts` 追加（放在 `hotPathSession` 之后）：

```ts
/** 管理端只读列表的读模式：默认 replica，仅显式 ADMIN_READ_MODE=primary 时回主库。 */
export function adminReadMode(value: unknown): HotPathReadMode {
  return String(value ?? "").trim().toLowerCase() === "primary" ? "primary" : "replica";
}

/** 管理端列表读会话；写后新鲜的请求由路由层直接使用主库，不经过这里。 */
export function adminReadSession<T extends { withSession?: (constraint: string) => unknown }>(
  database: T,
  mode: HotPathReadMode = "replica",
): T {
  return hotPathSession(database, mode);
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/lib/hot-path-session.test.ts`
Expected: PASS，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/lib/hot-path-session.ts src/lib/hot-path-session.test.ts
git commit -m "feat(d1): add admin read session mode" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 列表路由批量读取 + 副本 + fresh 参数

**Files:**
- Modify: `src/routes/admin.ts`（列表 GET，约 154-244 行）
- Modify: `src/types.ts`（`Env` 增加 `ADMIN_READ_MODE?: string`）
- Test: `src/routes/admin.test.ts`

**Interfaces:**
- Consumes: `adminReadMode` / `adminReadSession`（Task 1）。
- Produces: `GET /api/admin/<entity>` 接受 `fresh=0|1`；`total` 与 `rows` 来自同一 `db.batch([list, count])`。

- [ ] **Step 1: 写失败测试**

在 `src/routes/admin.test.ts` 追加：

```ts
describe("列表读取：fresh 参数与批量 total", () => {
  it("非法 fresh 400", async () => {
    const res = await call("GET", "/api/admin/offers?fresh=true");
    expect(res.status).toBe(400);
  });

  it("total 与列表来自同一次读取（含 offset 超界）", async () => {
    for (const name of ["Batch A", "Batch B", "Batch C"])
      await call("POST", "/api/admin/offers", { name, url: `https://batch.test/${name.replace(" ", "-")}` });
    const page = (await (await call("GET", "/api/admin/offers?q=Batch&limit=2&offset=0")).json()) as any;
    expect(page.rows).toHaveLength(2);
    expect(page.total).toBe(3);
    const beyond = (await (await call("GET", "/api/admin/offers?q=Batch&limit=2&offset=10")).json()) as any;
    expect(beyond.rows).toHaveLength(0);
    expect(beyond.total).toBe(3);
  });

  it("默认走副本会话；fresh=1 与 ADMIN_READ_MODE=primary 走主库", async () => {
    const constraints: string[] = [];
    const dbWithSession = { ...DB, withSession: (constraint: string) => (constraints.push(constraint), DB) };
    const envWith = { ...env(), DB: dbWithSession } as any;
    const get = (path: string, e: any = envWith) => app.request(path, { headers: AUTH.headers }, e);

    expect((await get("/api/admin/offers?limit=1")).status).toBe(200);
    expect(constraints).toEqual(["first-unconstrained"]);

    constraints.length = 0;
    expect((await get("/api/admin/offers?limit=1&fresh=1")).status).toBe(200);
    expect(constraints).toEqual([]);

    constraints.length = 0;
    expect((await get("/api/admin/offers?limit=1", { ...envWith, ADMIN_READ_MODE: "primary" })).status).toBe(200);
    expect(constraints).toEqual(["first-primary"]);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/routes/admin.test.ts -t "fresh 参数与批量 total"`
Expected: FAIL — `fresh=true` 返回 200（未被校验）。

- [ ] **Step 3: 实现**

`src/types.ts` 的 `Env` 中，`CLICK_READ_MODE?: string;` 下方加一行：

```ts
  /** 管理端实体列表 D1 读模式：默认 replica（就近副本）；primary 回退强一致主库。 */
  ADMIN_READ_MODE?: string;
```

`src/routes/admin.ts` 顶部 import 增加：

```ts
import { adminReadMode, adminReadSession } from "../lib/hot-path-session";
```

列表 GET 内，在 `include_capacity` 校验之后加：

```ts
    const rawFresh = c.req.query("fresh");
    if (rawFresh !== undefined && !["0", "1"].includes(rawFresh))
      return c.json({ ok: false, status: 400, error: "bad ?fresh=, 0|1" }, 400);
    const fresh = rawFresh === "1";
```

把原第 194-201 行的两次独立读取替换为一次 batch：

```ts
    const q = listEntityPaged(def, limit, offset, filter, sort, rawOrder);
    const cq = countEntityFiltered(def, filter);
    const db = fresh ? c.env.DB : adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE));
    const [listResult, countResult] = await db.batch([
      db.prepare(q.sql).bind(...q.params),
      db.prepare(cq.sql).bind(...cq.params),
    ]);
    const res = listResult as { results?: Record<string, unknown>[] };
    const countRow = (countResult as { results?: Array<{ n: number }> }).results?.[0];
```

后续 `rows`、`capacities`、`readLandingOfferCounts`、`readDomainCampaignCounts` 保持原样（继续用 `c.env.DB`）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/routes/admin.test.ts`
Expected: PASS，退出码 0。

- [ ] **Step 5: 确认查询计划无回归**

Run: `npx vitest run src/lib/indexes.test.ts`
Expected: PASS，退出码 0（`对象列表索引` 组必须仍命中 `idx_<name>_created(_int)` 且无 `SCAN <table>` / `TEMP B-TREE`；本次只改读取方式，不改 SQL）。

- [ ] **Step 6: 提交**

```bash
git add src/routes/admin.ts src/types.ts src/routes/admin.test.ts
git commit -m "perf(admin): batch list reads and serve from D1 replica" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 前端写后新鲜窗口与 fresh 参数

**Files:**
- Create: `web/src/lib/admin-fresh-read.ts`
- Create: `web/src/lib/admin-fresh-read.test.ts`
- Modify: `web/src/lib/api.ts`
- Modify: `web/src/lib/entities.ts`（`EntityListQuery` 与 `listEntitiesPage`）
- Create: `web/src/lib/entities-list-fresh.test.ts`
- Test: `web/src/lib/api.test.ts`（追加用例）

**Interfaces:**
- Produces:
  - `FRESH_READ_WINDOW_MS = 15_000`
  - `markAdminWrite(): void`
  - `isFreshReadWindow(): boolean`
  - `resetFreshReadForTest(): void`
  - `EntityListQuery.fresh?: boolean`（`true` 强制带、`false` 强制不带、`undefined` 由窗口决定）

- [ ] **Step 1: 写失败测试**

新建 `web/src/lib/admin-fresh-read.test.ts`：

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FRESH_READ_WINDOW_MS, isFreshReadWindow, markAdminWrite, resetFreshReadForTest } from "./admin-fresh-read";

beforeEach(() => {
  vi.useFakeTimers();
  resetFreshReadForTest();
});
afterEach(() => vi.useRealTimers());

describe("admin fresh read window", () => {
  it("写后 15s 内为新鲜窗口，之后过期", () => {
    expect(isFreshReadWindow()).toBe(false);
    markAdminWrite();
    expect(isFreshReadWindow()).toBe(true);
    vi.advanceTimersByTime(FRESH_READ_WINDOW_MS - 1);
    expect(isFreshReadWindow()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isFreshReadWindow()).toBe(false);
  });
});
```

在 `web/src/lib/api.test.ts` 追加：

```ts
import { isFreshReadWindow, resetFreshReadForTest } from "./admin-fresh-read";

it("成功的 admin 写打开 fresh 窗口；失败的写与 GET 不打开", async () => {
  resetFreshReadForTest();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })));
  await apiFetch("/api/admin/offers/1", { method: "PUT", body: "{}" });
  expect(isFreshReadWindow()).toBe(true);

  resetFreshReadForTest();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false, error: "boom" }), { status: 500 })),
  );
  await expect(apiFetch("/api/admin/offers/1", { method: "PUT", body: "{}" })).rejects.toBeInstanceOf(ApiError);
  expect(isFreshReadWindow()).toBe(false);

  resetFreshReadForTest();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, rows: [] }), { status: 200 })));
  await apiFetch("/api/admin/offers?limit=1");
  expect(isFreshReadWindow()).toBe(false);
});
```

新建 `web/src/lib/entities-list-fresh.test.ts`：

```ts
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ apiFetch: vi.fn(async () => ({ rows: [], total: 0 })) }));

import { apiFetch } from "./api";
import { markAdminWrite, resetFreshReadForTest } from "./admin-fresh-read";
import { listEntitiesPage } from "./entities";

afterEach(() => {
  vi.clearAllMocks();
  resetFreshReadForTest();
});

describe("listEntitiesPage fresh 参数", () => {
  it("写后窗口内自动带 fresh=1；显式 fresh:false 不带", async () => {
    markAdminWrite();
    await listEntitiesPage("offers", { limit: 1 });
    expect(String((apiFetch as any).mock.calls.at(-1)[0])).toContain("fresh=1");

    await listEntitiesPage("offers", { limit: 1, fresh: false });
    expect(String((apiFetch as any).mock.calls.at(-1)[0])).not.toContain("fresh=1");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run web/src/lib/admin-fresh-read.test.ts web/src/lib/entities-list-fresh.test.ts`
Expected: FAIL — 模块 `./admin-fresh-read` 不存在。

- [ ] **Step 3: 实现**

新建 `web/src/lib/admin-fresh-read.ts`：

```ts
// 写后新鲜窗口：管理端写成功后的短窗口内，列表读带 fresh=1 走 D1 主库，避免副本延迟看不到自己的写入。
export const FRESH_READ_WINDOW_MS = 15_000;

let freshUntil = 0;

export function markAdminWrite(): void {
  freshUntil = Date.now() + FRESH_READ_WINDOW_MS;
}

export function isFreshReadWindow(): boolean {
  return Date.now() < freshUntil;
}

/** 仅测试用：清空窗口。 */
export function resetFreshReadForTest(): void {
  freshUntil = 0;
}
```

`web/src/lib/api.ts`：顶部加 `import { markAdminWrite } from "./admin-fresh-read";`；在 `return body as T;` 之前加：

```ts
  const method = (rest.method ?? "GET").toUpperCase();
  if (method !== "GET" && path.startsWith("/api/admin/")) markAdminWrite();
```

`web/src/lib/entities.ts`：`EntityListQuery` 增加：

```ts
  /** 管理端写后强制主库读取；缺省由写后新鲜窗口决定。 */
  fresh?: boolean;
```

`listEntitiesPage` 中，在 `include_capacity` 之后加：

```ts
  if (params.fresh ?? isFreshReadWindow()) qs.set("fresh", "1");
```

并在文件顶部 import：

```ts
import { isFreshReadWindow } from "./admin-fresh-read";
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run web/src/lib/admin-fresh-read.test.ts web/src/lib/entities-list-fresh.test.ts web/src/lib/api.test.ts`
Expected: PASS，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add web/src/lib/admin-fresh-read.ts web/src/lib/admin-fresh-read.test.ts web/src/lib/api.ts web/src/lib/api.test.ts web/src/lib/entities.ts web/src/lib/entities-list-fresh.test.ts
git commit -m "perf(web): request primary reads briefly after admin writes" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: perf-admin-list 测量脚本

**Files:**
- Create: `ops/scripts/dev/perf-admin-list.mjs`
- Test: `ops/scripts/dev/perf-admin-list.test.mjs`

**Interfaces:**
- Produces（导出的纯函数，供 test 与 CLI 共用）：
  - `parseServerTiming(header: string | null): number | null` — 取 `total;dur=` 的毫秒数。
  - `p50(values: number[]): number` — 排序后取 `Math.floor(n/2)`。
  - `withinThreshold(values: number[], thresholdMs: number | null): boolean` — 无阈值恒 true。

- [ ] **Step 1: 写失败测试**

新建 `ops/scripts/dev/perf-admin-list.test.mjs`：

```js
import test from "node:test";
import assert from "node:assert/strict";

import { parseServerTiming, p50, withinThreshold } from "./perf-admin-list.mjs";

test("Server-Timing 解析", () => {
  assert.equal(parseServerTiming('total;dur=157.0;desc="Total Response Time"'), 157);
  assert.equal(parseServerTiming(""), null);
  assert.equal(parseServerTiming(null), null);
});

test("p50 与阈值判定", () => {
  assert.equal(p50([5, 1, 3]), 3);
  assert.equal(withinThreshold([120, 90, 110], 100), true);
  assert.equal(withinThreshold([200, 90, 110], 100), false);
  assert.equal(withinThreshold([200], null), true);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test ops/scripts/dev/perf-admin-list.test.mjs`
Expected: FAIL — 找不到模块 `./perf-admin-list.mjs`。

- [ ] **Step 3: 实现**

新建 `ops/scripts/dev/perf-admin-list.mjs`，结构：

```js
#!/usr/bin/env node
// perf-admin-list.mjs —— 管理端实体列表延迟实测（响应头 Server-Timing 口径）。
// 需要真实登录态：ADMIN_TOKEN 环境变量，或本机 Edge CDP(9222) 已登录标签的 localStorage admin.token。
// 用法：node ops/scripts/dev/perf-admin-list.mjs [--runs 6] [--threshold-ms 100] [--base https://p.isuyee.com]
import path from "node:path";
import { pathToFileURL } from "node:url";

export function parseServerTiming(header) {
  const m = /(?:^|,)\s*total;dur=([\d.]+)/.exec(header ?? "");
  return m ? Number(m[1]) : null;
}

export function p50(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export function withinThreshold(values, thresholdMs) {
  return thresholdMs == null || p50(values) <= thresholdMs;
}

const VARIANTS = [
  ["offers-250-cap", "limit=250&offset=0&include_capacity=1&sort=created_at&order=desc"],
  ["offers-250", "limit=250&offset=0&sort=created_at&order=desc"],
  ["offers-1-cap", "limit=1&offset=0&include_capacity=1&sort=created_at&order=desc"],
];

async function readToken() {
  if (process.env.ADMIN_TOKEN) return process.env.ADMIN_TOKEN;
  const tabs = await (await fetch("http://127.0.0.1:9222/json")).json();
  const tab = tabs.find((t) => t.type === "page" && (t.url || "").startsWith("https://p.isuyee.com"));
  if (!tab) throw new Error("ADMIN_TOKEN 未设置，且 Edge 9222 没有已登录的 p.isuyee.com 标签");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const token = await new Promise((resolve) => {
    const onMessage = ({ data }) => {
      const msg = JSON.parse(data.toString());
      if (msg.id === 1) {
        ws.removeEventListener("message", onMessage);
        resolve(msg.result?.result?.value);
      }
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "localStorage.getItem('admin.token')", returnByValue: true } }));
  });
  ws.close();
  return token;
}

async function main() {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(name);
    return i === -1 ? fallback : process.argv[i + 1];
  };
  const base = arg("--base", "https://p.isuyee.com");
  const runs = Number(arg("--runs", "6"));
  const thresholdArg = arg("--threshold-ms", null);
  const threshold = thresholdArg == null ? null : Number(thresholdArg);
  const token = await readToken();
  if (!token) throw new Error("admin.token 为空");

  let failed = false;
  for (const [label, qs] of VARIANTS) {
    const worker = [];
    const total = [];
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      const res = await fetch(`${base}/api/admin/offers?${qs}`, { headers: { authorization: `Bearer ${token}` } });
      const body = await res.arrayBuffer();
      total.push(performance.now() - t0);
      const dur = parseServerTiming(res.headers.get("server-timing"));
      if (dur == null) throw new Error(`${label}: 响应缺少 Server-Timing`);
      worker.push(dur);
      if (i === 0) console.log(`${label}: bytes=${body.byteLength} status=${res.status}`);
    }
    console.log(`${label}: worker p50=${p50(worker).toFixed(0)}ms [${worker.map((v) => v.toFixed(0)).join(",")}] total p50=${p50(total).toFixed(0)}ms`);
    if (label === "offers-250-cap" && !withinThreshold(worker, threshold)) failed = true;
  }
  if (failed) {
    console.error(`[perf-admin-list] FAIL: offers-250-cap worker p50 超过 ${threshold}ms`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test ops/scripts/dev/perf-admin-list.test.mjs`
Expected: PASS，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add ops/scripts/dev/perf-admin-list.mjs ops/scripts/dev/perf-admin-list.test.mjs
git commit -m "test(perf): add admin list latency measurement script" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 文档与全量门禁

**Files:**
- Modify: `docs/perf-ssr-plan.md`（§6.1 TTL 矩阵附近）
- Modify: `docs/superpowers/specs/2026-11-24-admin-list-read-latency-design.md`（追加"实施记录"）

- [ ] **Step 1: 文档更新**

在 `docs/perf-ssr-plan.md` §6.1 的分层说明处追加一行：

> 管理端实体列表（`GET /api/admin/<entity>`）的 HTTP 响应仍为 `no-store`；其 D1 读取默认走 Sessions API 就近副本（`first-unconstrained`），列表与 COUNT 合并为一次 `batch`。写后 15s 内前端带 `fresh=1` 回主库。配置 `ADMIN_READ_MODE=primary` 可全局回退强一致读。这不是 HTTP 缓存，不改变鉴权与 `no-store` 约定。

在设计文档末尾追加"实施记录"小节，写明：交付 commit、门禁命令与退出码、发布后实测数字（若尚未发布，写"待发布后补"）。

- [ ] **Step 2: 全量门禁**

Run: `npm run typecheck && npm test && npm run lint`
Expected: 三条命令退出码均为 0（在输出的最后确认）。

- [ ] **Step 3: 提交**

```bash
git add docs/perf-ssr-plan.md docs/superpowers/specs/2026-11-24-admin-list-read-latency-design.md docs/superpowers/plans/2026-11-24-admin-list-read-latency.md
git commit -m "docs(perf): record admin list replica read policy" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Post-merge 验收（需用户授权，非实现者自动执行）

1. PR 经独立评审合并后，按仓库发布手册执行：`node ops/run.mjs deploy prod --yes`。
2. 实测：`node ops/scripts/dev/perf-admin-list.mjs --threshold-ms 100`
   - 判据：`offers-250-cap` 的 worker p50 ≤ 100ms；端到端 total 仅记录不设阈值。
3. 手工验收：新建一个 Offer → 立即打开 Offers 列表 → 必须看到它（验证 `fresh=1`）。
4. 回滚演练：设 `ADMIN_READ_MODE=primary` 重发版一次，确认 worker 回到 ~350ms 且功能正常；再移除。
5. 把实测数字与退出码补进设计文档"实施记录"。

## 实施记录

- 交付 commit：`3f7cfa2`（T1）、`e464ef4`（T2）、`c39ec33`（T3）、`7ce5793`（T4），T5 随文档提交
- 门禁：`npm run typecheck` → 0；`npm test` → 0（292 文件 / 4996 用例 + QA 16 用例）；改动文件定向 eslint/prettier → 0；全仓 `npm run lint` → 1（基线遗留 9 个 error，均在未改动文件，未修基线）
- 发布后 `perf-admin-list.mjs` 输出：待发布后补