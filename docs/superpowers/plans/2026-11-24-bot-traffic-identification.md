# 机器人流量识别与拦截 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在点击热路径上产出可解释、可校准的 bot 标签（confirmed/suspected/unknown），并让 campaign/Flow 按标签执行拦截、跳转或 404，同时不改变 b10 `isBot`、计费与现有报表口径。

**Architecture:** 判定层只把 `request.cf` 证据映射为 `bot_verdict / bot_class / bot_evidence[]`，写入 AE b19；策略层在 Offer/左路页解析前消费标签并返回动作。M1–M2 只打标不动作，M3 才启用动作，M4 只交付本机+Modal 实验工具，生产 JS/RTT 代码等实验达标后再写第二个计划。

**Tech Stack:** TypeScript, Hono, Cloudflare Workers, D1 (SQLite), Analytics Engine, Vitest, Playwright, Python/Modal.

**Spec:** `docs/superpowers/specs/2026-11-24-bot-traffic-identification-design.md`

## Global Constraints

- b10 `isBot` 冻结旧语义（`isLikelyBot || isConfiguredBot`）；`device`、`resolveClickCost` 不跟随新判定。
- 新判定只进 b19：`bot_verdict`、`bot_class`、`bot_evidence[]`、`bot_score`、`tls_stack`、`quic`、`ua_tls_mismatch`。
- Click API 转发请求（`input.ip` 存在 / `forwarded=true`）不得判 `confirmed`；TLS/协议/头规则跳过。
- 不存原始请求头、原始 query string；`requestHeaderNames` 只派生计数/布尔/哈希。
- b19 序列化上限从 5120 提升到 6144 bytes；AE blob 软上限 14 KB 不变。
- D1 迁移 expand-only；不删列、不改既有列语义。
- 被策略拦截的点击不写 AE 正常统计，只写 `admin_logs` 审计；响应不得含 Offer/Flow/Landing ID 或 `Location`。
- 每个任务结束必须跑 `npm run lint`、`npm run typecheck`、相关 `npx vitest run <file>` 并通过。
- 提交信息用 Conventional Commits；提交前确认只暂存本任务文件。

## Review Focus

1. 真人 HTTP/3（`clientTcpRtt=0`、`clientQuicRtt>0`、无 `requestPriority`）必须保持 `none/unknown`，不能被 `rtt_anomaly` 或 `requestPriority` 规则误判。
2. Click API 的 Node/Python 调用方（`forwarded=true`）不得判 `confirmed`，也不得被策略拦截。
3. UA 声称 Chrome/Edge 但 TLS 栈是 Node/curl 的请求必须判 `confirmed`（`ua:tls_mismatch`）。
4. 旧 Worker 版本缺 `sec-ch-ua` / `tls_lite` 的行不得因"字段缺失"被判 bot；校准必须按 `workerVersion` 过滤。
5. b19 截断时必须先丢 geo/低价值字段，不能先丢 bot 证据字段。
6. 拦截/404/跳转响应不得泄漏 Offer URL、`Location`、flow/offer/landing ID。

---

## Milestone M1 — 字段契约（零行为变化）

### Task 1: 清理与新增 `request.cf` 投影字段

**Files:**
- Create: `src/lib/header-order.ts`
- Create: `src/lib/query-flags.ts`
- Modify: `src/lib/click-request-context.ts`
- Modify: `src/routes/click.ts`（只改 `extractClickRequestContext` 调用，传 `input.url`）
- Test: `src/lib/header-order.test.ts`, `src/lib/query-flags.test.ts`, `src/lib/click-request-context.test.ts`

**Interfaces:**
- Produces: `headerNamesSummary(names: unknown): { count: number; hasSecFetch: boolean; hasPriorityHeader: boolean; orderHash: string }`
- Produces: `queryFlags(url?: URL): { hasAdClickId: boolean; hasUtm: boolean; paramCount: number }`
- Produces: `extractClickRequestContext(request: { headers: Headers; cf?: unknown }, url?: URL): ClickRequestContext`
- Produces: `REQUEST_CONTEXT_MAX_BYTES = 6144`（`serializeClickRequestContext` 使用）

- [ ] **Step 1: Write failing tests for header/query derivations**

```ts
// src/lib/header-order.test.ts
import { describe, expect, it } from "vitest";
import { headerNamesSummary } from "./header-order";

it("derives count, sec-fetch, priority and stable order hash", () => {
  const a = headerNamesSummary(["Host", "sec-ch-ua", "sec-fetch-site", "priority", "accept"]);
  expect(a.count).toBe(5);
  expect(a.hasSecFetch).toBe(true);
  expect(a.hasPriorityHeader).toBe(true);
  expect(a.orderHash).toMatch(/^[0-9a-z]{8}$/);
  expect(headerNamesSummary(["Host", "sec-ch-ua", "sec-fetch-site", "priority", "accept"])).toEqual(a);
});
it("returns zeroes for unknown shapes", () => {
  expect(headerNamesSummary(undefined)).toEqual({ count: 0, hasSecFetch: false, hasPriorityHeader: false, orderHash: "" });
});
```

```ts
// src/lib/query-flags.test.ts
import { describe, expect, it } from "vitest";
import { queryFlags } from "./query-flags";

it("flags ad click ids and utm without storing raw query", () => {
  const f = queryFlags(new URL("https://p.example/c/t?gclid=abc&utm_source=x&s1=y"));
  expect(f).toEqual({ hasAdClickId: true, hasUtm: true, paramCount: 3 });
});
it("handles missing urls", () => {
  expect(queryFlags(undefined)).toEqual({ hasAdClickId: false, hasUtm: false, paramCount: 0 });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/header-order.test.ts src/lib/query-flags.test.ts`
Expected: FAIL with "Cannot find module './header-order'" / "'./query-flags'".

- [ ] **Step 3: Implement `header-order.ts` and `query-flags.ts`**

`header-order.ts`：只接受 `string[]`，截断到 64 个名字、每个 128 字符；小写后 `hasSecFetch = names.some(n => n.startsWith("sec-fetch-"))`，`hasPriorityHeader = names.includes("priority")`；`orderHash` 用 FNV-1a 32 位（参考 `src/routes/click.ts` 的 `hash32`）对 `names.join("|")` 取 8 位 base36。

`query-flags.ts`：`AD_CLICK_IDS = ["gclid","fbclid","ttclid","msclkid","wbraid","gbraid"]`；`hasUtm = [...url.searchParams.keys()].some(k => k.toLowerCase().startsWith("utm_"))`；`paramCount = url.searchParams.size`，上限 64。

- [ ] **Step 4: Update `click-request-context.ts` projection**

删除：`postalCode`、`clientTrustScore`、`edgeRequestKeepAliveStatus`、`tlsClientExtensionsSha1Le`、`projection`、`rawCfArchived`、`rawCfStatus`。
新增：
- `proj_version: "v3"`
- `header_count`、`has_sec_fetch`、`has_priority_header`、`header_order_hash`（来自 `headerNamesSummary(cf.requestHeaderNames)`）
- 头：`secFetchSite`、`secFetchMode`、`secFetchDest`、`priorityHeader`、`accept`
- botManagement：`corpProxy`、`detectionIds`、`ja3Hash`、`ja4`
- query：`has_ad_click_id`、`has_utm`、`param_count`

`parseClickRequestContext` 允许 `detectionIds` 为长度 ≤32 的数字数组；`header_order_hash`/`proj_version` 为短字符串。`serializeClickRequestContext` 使用 `REQUEST_CONTEXT_MAX_BYTES = 6144`。

`requestHeaderNames` 加入 `projectedCf`，不再出现在 `projectionOmissions`；原始数组不落盘。

序列化优先级：`serializeClickRequestContext` 按 `BOT_FIRST_KEYS`（`bot_verdict`、`bot_class`、`bot_evidence`、`bot_score`、`tls_stack`、`tls_lite`、`quic`、`ua_tls_mismatch`、`proj_version`、协议/TLS/头/query 字段）重建对象，再放 geo/低价值字段。测试：构造 6 KB 上下文，断言 bot 字段保留、`city`/`continent` 被省略（`projectionOmissions` 记录）。

- [ ] **Step 5: Update `click-request-context.test.ts`**

断言：`postalCode`/`clientTrustScore`/`edgeRequestKeepAliveStatus`/`tlsClientExtensionsSha1Le` 不再出现；`proj_version`、`header_count`、`has_sec_fetch`、`has_priority_header`、`header_order_hash`、`has_ad_click_id`、`param_count`、`corpProxy`、`detectionIds` 出现；round-trip 保留新字段；`requestHeaderNames` 原始数组不被存储。

- [ ] **Step 6: Update the click route call site**

`src/routes/click.ts:546` 改为 `extractClickRequestContext({ headers: input.headers, cf: input.cf }, input.url)`。`requestUrl` 已在作用域内，直接传 `requestUrl`。

- [ ] **Step 7: Run tests and typecheck**

Run: `npx vitest run src/lib/header-order.test.ts src/lib/query-flags.test.ts src/lib/click-request-context.test.ts`
Expected: PASS.
Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/lib/header-order.ts src/lib/header-order.test.ts src/lib/query-flags.ts src/lib/query-flags.test.ts src/lib/click-request-context.ts src/lib/click-request-context.test.ts src/routes/click.ts
git commit -m "feat(bot): v3 request context projection with header and query flags"
```

### Task 2: 点击日志 UI 列清理与新增标签列

**Files:**
- Modify: `web/src/lib/clicks.ts`
- Modify: `web/src/lib/clicks.test.ts`
- Modify: `web/src/lib/log-details.ts`（仅在需要映射新键时）
- Modify: `web/src/locales/en-US.json`, `web/src/locales/zh-CN.json`
- Modify: `web/src/pages/maintenance/Logs.tsx`（如表格用固定列）

**Interfaces:**
- Consumes: `ClickRow.requestContext` 中的 `bot_verdict`、`bot_class`、`tls_stack`、`quic`、`header_count`
- Produces: 新列 key `botVerdict`、`botClass`、`tlsStack`、`quic`

- [ ] **Step 1: Write failing UI mapping tests**

在 `web/src/lib/clicks.test.ts` 增加：`DEFAULT_CLICK_COLUMNS` 不含 `connection`、`postalCode`；`CLICK_COLUMNS` 含 `botVerdict`/`botClass`/`tlsStack`/`quic`，且 `value()` 分别返回 `requestContext.bot_verdict` 等。

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run web/src/lib/clicks.test.ts`
Expected: FAIL（列不存在）。

- [ ] **Step 3: Implement column changes**

`web/src/lib/clicks.ts`：
- 从 `ClickColumnKey` 删除 `"connection"`、`"postalCode"`。
- 从 `DEFAULT_COLUMNS` 删除 `connection`。
- 从可选列删除 `postalCode`。
- 增加列：
  ```ts
  { key: "botVerdict", label: "Bot verdict", value: (r) => network(r, "bot_verdict") },
  { key: "botClass", label: "Bot class", value: (r) => network(r, "bot_class") },
  { key: "tlsStack", label: "TLS stack", value: (r) => network(r, "tls_stack") },
  { key: "quic", label: "QUIC", value: (r) => network(r, "quic") },
  ```
- 同步 `CLICK_SORTABLE_KEYS`：新列不参与服务端排序（AE 未建索引）。

- [ ] **Step 4: Add locale labels**

`en-US.json` / `zh-CN.json` 增加 `botVerdict`、`botClass`、`tlsStack`、`quic` 的列名；删除 `connection`、`postalCode` 的 UI 文案（若仅此列使用）。

- [ ] **Step 5: Run UI tests and build**

Run: `npx vitest run web/src/lib/clicks.test.ts web/src/lib/log-details.test.ts`
Expected: PASS.
Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/clicks.ts web/src/lib/clicks.test.ts web/src/lib/log-details.ts web/src/locales/en-US.json web/src/locales/zh-CN.json
git commit -m "feat(ui): show bot verdict/class/TLS columns; drop connection and postal code"
```

---

## Milestone M2 — 判定层（只打标，不动作）

### Task 3: TLS 栈注册表

**Files:**
- Create: `src/lib/tls-stack.ts`
- Test: `src/lib/tls-stack.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type TlsStack = "node" | "curl" | "python" | "go" | "unknown";
  export const TLS_STACK_VERSION = "tlsreg:v1";
  export function detectTlsStack(input: { tlsClientCiphersSha1?: unknown; tls_lite?: unknown }): TlsStack;
  export function isScriptTlsStack(stack: TlsStack): boolean;
  ```

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it } from "vitest";
import { detectTlsStack, isScriptTlsStack } from "./tls-stack";

it("detects node and curl by cipher SHA1", () => {
  expect(detectTlsStack({ tlsClientCiphersSha1: "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=" })).toBe("node");
  expect(detectTlsStack({ tlsClientCiphersSha1: "kTkJ+HAwBvIuoPFncb1wEDLcgfg=" })).toBe("curl");
});
it("falls back to tls_lite", () => {
  expect(detectTlsStack({ tls_lite: "t1_3lbjct7o" })).toBe("node");
  expect(detectTlsStack({ tls_lite: "t1_xeygzhba" })).toBe("curl");
});
it("returns unknown for real browsers and missing input", () => {
  expect(detectTlsStack({ tlsClientCiphersSha1: "3HTt3+R/6BL3zeALJDSq0pR1yOQ=" })).toBe("unknown");
  expect(detectTlsStack({})).toBe("unknown");
});
it("marks every non-unknown as script", () => {
  expect(isScriptTlsStack("node")).toBe(true);
  expect(isScriptTlsStack("unknown")).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/tls-stack.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: Implement registry**

`TLS_CIPHERS: Record<string, TlsStack>` 包含 `kXrN3… → node`、`kTkJ+… → curl`；`TLS_LITE: Record<string, TlsStack>` 包含 `t1_3lbjct7o → node`、`t1_xeygzhba → curl`；`python`/`go` 先留空，等模拟器采样后追加。只做精确字符串匹配，不做前缀/模糊匹配（防误报）。

- [ ] **Step 4: Run test**

Run: `npx vitest run src/lib/tls-stack.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/tls-stack.ts src/lib/tls-stack.test.ts
git commit -m "feat(bot): add versioned TLS stack registry"
```

### Task 4: `evaluateBotEvidence` v2（verdict + class）

**Files:**
- Modify: `src/lib/bot-evidence.ts`
- Modify: `src/lib/bot-evidence.test.ts`

**Interfaces:**
- Consumes: `detectTlsStack`, `isScriptTlsStack`（Task 3）
- Produces:
  ```ts
  export type BotClass = "declared_crawler" | "script_client" | "headless_browser" | "automation_suspected" | "proxy_suspected" | "none" | "unknown";
  export type BotVerdict = "confirmed" | "suspected" | "unknown";
  export interface BotEvidenceResult extends BotEvidence {
    verdict: BotVerdict;
    class: BotClass;
    tlsStack: TlsStack;
    quic: boolean;
    uaTlsMismatch: boolean;
  }
  export function evaluateBotEvidence(source: BotEvidenceSource, settings: BotEvidenceSettings): BotEvidenceResult;
  ```
- `BotEvidenceSource` 新增可选字段：`tlsClientCiphersSha1?`、`tlsLite?`、`clientQuicRtt?`、`headerCount?`、`hasSecFetch?`、`corpProxy?`、`detectionIds?`。

- [ ] **Step 1: Write failing tests for verdict/class**

新增 fixture：

```ts
const NODE = { ua: "node", tlsClientCiphersSha1: "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=", httpProtocol: "HTTP/1.1", acceptLanguageHeader: "*", clientAcceptEncoding: "gzip, deflate, br" };
const CURL = { ua: "curl/8.22.0", tlsClientCiphersSha1: "kTkJ+HAwBvIuoPFncb1wEDLcgfg=", httpProtocol: "HTTP/1.1" };
const EDGE_H3 = { ua: "Mozilla/5.0 ... Edg/158...", secChUa: '"Microsoft Edge";v="158"', httpProtocol: "HTTP/3", clientQuicRtt: 227, clientTcpRtt: 0, acceptLanguageHeader: "zh-CN,zh;q=0.9" };
const SPOOF = { ua: "Mozilla/5.0 ... Chrome/158...", tlsClientCiphersSha1: "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=", httpProtocol: "HTTP/1.1", acceptLanguageHeader: "*" };

expect(ev(NODE).verdict).toBe("confirmed");
expect(ev(NODE).class).toBe("script_client");
expect(ev(CURL).verdict).toBe("confirmed");
expect(ev(EDGE_H3).verdict).toBe("unknown");
expect(ev(EDGE_H3).reasons).not.toContain("rtt_anomaly:lt2ms");
expect(ev(SPOOF).verdict).toBe("confirmed");
expect(ev(SPOOF).reasons).toContain("ua:tls_mismatch");
```

再加：
- `forwarded: true` + NODE → `verdict !== "confirmed"`，且无 TLS 证据。
- 仅 `datacenter_asn` → `suspected`，不是 confirmed。
- 无证据 → `unknown`、`class: "none"`。
- `verifiedBotCategory` → `confirmed`、`class: "declared_crawler"`。

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/bot-evidence.test.ts`
Expected: FAIL（`verdict` 未定义）。

- [ ] **Step 3: Implement verdict/class**

在现有 `evaluateBotEvidence` 内：
- 计算 `tlsStack = detectTlsStack({ tlsClientCiphersSha1: source.tlsClientCiphersSha1, tls_lite: source.tlsLite })`。
- `quic = source.httpProtocol === "HTTP/3" || Number(source.clientQuicRtt) > 0`。
- 新增证据 token（并加入 `REASON_WEIGHTS`）：
  - `tls_stack:node` 100、`tls_stack:curl` 100、`tls_stack:python` 100、`tls_stack:go` 100
  - `ua:script` 90
  - `ua:tls_mismatch` 100
  - `hdr:sparse` 20
- `ua:script` 判定：`/^(node|curl|python|go-http-client|wget|powershell)/i.test(ua)` 或 `ua.includes("python-requests")`。
- `ua:tls_mismatch`：UA 含 `Mozilla/` 且 `isScriptTlsStack(tlsStack)`。
- `class` 优先级：verified → `declared_crawler`；headless token → `headless_browser`；`ua:tls_mismatch` 或 `tls_stack:*` 或 `ua:script` → `script_client`；`datacenter_asn`/`hosting_org`/`rtt_anomaly` → `proxy_suspected`；≥2 弱证据 → `automation_suspected`；否则 `none`/`unknown`。
- `verdict`：硬证据（`verified_bot`、`tls_stack:*`、`ua:tls_mismatch`、`ua:headless`、`ua:script`）→ `confirmed`；无硬证据且弱证据数 ≥2 → `suspected`；否则 `unknown`。
- `rtt_anomaly` 只在 `!quic` 时加入。
- `forwarded` 时跳过 TLS/协议/头规则（现有 `protocolEvidence` 之外，新增 TLS 规则也要跳过）。
- 删除 `client_trust_score:lt30` 规则与权重（`clientTrustScore` 已停止投影，规则永远不会再命中）。

- [ ] **Step 4: Run tests**

Run: `npx vitest run src/lib/bot-evidence.test.ts`
Expected: PASS（含旧用例）。

- [ ] **Step 5: Commit**

```bash
git add src/lib/bot-evidence.ts src/lib/bot-evidence.test.ts
git commit -m "feat(bot): classify verdict and TLS stack with QUIC-aware evidence"
```

### Task 5: 把 verdict 写入点击上下文（影子期）

**Files:**
- Modify: `src/routes/click.ts`
- Test: `src/routes/click-execution.test.ts`, `src/lib/click-context-bot-evidence.test.ts`

**Interfaces:**
- Consumes: `evaluateBotEvidence` v2（Task 4）
- Produces: b19 字段 `bot_verdict`、`bot_class`、`tls_stack`、`quic`、`ua_tls_mismatch`、`bot_evidence`、`bot_score`

- [ ] **Step 1: Write failing test**

在 `click-execution.test.ts` 增加：UA=node + `tlsClientCiphersSha1=kXrN3…` 的请求，AE b19 含 `bot_verdict: "confirmed"`、`bot_class: "script_client"`、`tls_stack: "node"`；b10 `isBot` 仍为 `"0"`；`device` 仍为 `desktop`；`resolveClickCost` 不受影响。

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/routes/click-execution.test.ts`
Expected: FAIL（字段缺失）。

- [ ] **Step 3: Move evidence computation earlier and write fields**

在 `src/routes/click.ts`：
- 把 `requestContext` 构造与 `evaluateBotEvidence` 调用从 :545-575 移到 `runtime` 解析之后（:473-478）、显式 Flow 校验（:480）之前。`collection` 仍在原位置组装，引用提前声明的 `requestContext`。
- `evaluateBotEvidence` 传入新字段：`tlsClientCiphersSha1`、`tlsLite`、`clientQuicRtt`、`headerCount`、`hasSecFetch`、`corpProxy`、`detectionIds`。
- 写回：`requestContext.bot_verdict = shadowEvidence.verdict`、`bot_class`、`tls_stack`、`quic`、`ua_tls_mismatch`、`bot_evidence = shadowEvidence.reasons`（保留 `bot_reason` 同值一版）、`bot_score`。
- `isBot` 行（:522）保持原样。
- `tlsLiteV1` 调用保持 `if (!input.ip)`。

- [ ] **Step 4: Run tests**

Run: `npx vitest run src/routes/click-execution.test.ts src/lib/click-context-bot-evidence.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/routes/click.ts src/routes/click-execution.test.ts src/lib/click-context-bot-evidence.test.ts
git commit -m "feat(bot): write shadow verdict and class into click context"
```

### Task 6: Golden set 与影子指标测试

**Files:**
- Create: `ops/scripts/dev/bot-lab/build-golden.mjs`
- Create: `ops/scripts/dev/bot-lab/golden-set.json`（由脚本生成后提交）
- Create: `src/lib/bot-shadow-metrics.test.ts`

**Interfaces:**
- `build-golden.mjs`：参数 `<ae-json> <out-json>`；读取 AE `data[]`，按 UA/TLS 标注 `script_client`、`headless_browser`、`human`；抽样 200 条（100 human / 50 script / 50 headless-or-spoofed）；输出 `{clickId, source, labelClass, labelVerdict}`。
- 测试：读取 `golden-set.json`，调用 `evaluateBotEvidence`，计算：human 被 `confirmed` 的数量必须为 0；script/headless recall ≥ 80%；confirmed precision ≥ 99%。

- [ ] **Step 1: Implement the golden-set builder**

脚本只用 Node 标准库；对 `context.userAgent` 与 `requestContext.tlsClientCiphersSha1` 分类；human 只取 `Mozilla/` 且非 Headless/PowerShell/测试 UA 且 TLS 不是 `kXrN3…`/`kTkJ+…` 的行。AE 中 human 不足 100 条时，用 Task 12 的本机真 Chrome 直连结果补齐；仍不足则在 fixture 写 `coverage` 字段并保留缺口，**不伪造样本**。测试只要求 human 被 `confirmed` 的数量为 0，不要求 human 样本恰好 100。

- [ ] **Step 2: Generate and commit the fixture**

Run: `node ops/scripts/dev/bot-lab/build-golden.mjs tmp/c41-recent.json ops/scripts/dev/bot-lab/golden-set.json`
Expected: 输出 200 条；`node -e "console.log(require('./ops/scripts/dev/bot-lab/golden-set.json').length)"` 输出 200。

- [ ] **Step 3: Write the failing metrics test**

`src/lib/bot-shadow-metrics.test.ts`：
```ts
import fs from "node:fs";
import { evaluateBotEvidence } from "./bot-evidence";
const rows = JSON.parse(fs.readFileSync(new URL("../ops/scripts/dev/bot-lab/golden-set.json", import.meta.url), "utf8"));
// 断言 human confirmed = 0；script/headless recall >= 0.8；confirmed precision >= 0.99
```

- [ ] **Step 4: Run test; adjust rules if it fails**

Run: `npx vitest run src/lib/bot-shadow-metrics.test.ts`
Expected: PASS。若失败，先检查是否把旧版本缺字段的行误判；必要时在构建脚本里过滤 `workerVersion` 缺失 `tls_lite` 的行，或把弱规则降级。

- [ ] **Step 5: Commit**

```bash
git add ops/scripts/dev/bot-lab/build-golden.mjs ops/scripts/dev/bot-lab/golden-set.json src/lib/bot-shadow-metrics.test.ts
git commit -m "test(bot): add labeled golden set and shadow precision/recall gate"
```

---

## Milestone M3 — 策略层

> **Precedence deviation from spec §6.3:** campaign `confirmed` 动作在 uniqueness/Flow 选择之前执行，因此会先于 Flow；Flow 的 `bot_verdict` / `bot_class` 过滤器用于 `suspected` 与自定义路由。理由：Flow 选择依赖 uniqueness DO，若先选流，已确认 bot 会写入判重键并污染真人 uniqueness。若坚持 Flow 优先，需要接受该污染或改造 uniqueness 预判。

### Task 7: Campaign bot policy 存储

**Files:**
- Create: `migrations/0062_campaign_bot_policy.sql`
- Modify: `src/lib/entities.ts`
- Modify: `src/lib/campaign-config.ts`
- Test: `src/lib/campaign-config.test.ts`, `src/routes/admin.test.ts`

**Interfaces:**
- Produces DB columns：`bot_policy TEXT NOT NULL DEFAULT 'off'`、`bot_min_verdict TEXT NOT NULL DEFAULT 'confirmed'`、`bot_redirect TEXT`
- Produces `CampaignConfig` 字段：
  ```ts
  botPolicy: "off" | "tag" | "block" | "redirect" | "404";
  botMinVerdict: "confirmed" | "suspected";
  botRedirect: string;
  ```

- [ ] **Step 1: Write the migration**

```sql
-- 0062_campaign_bot_policy.sql —— campaign 级 bot 策略（expand-only）
ALTER TABLE campaigns ADD COLUMN bot_policy TEXT NOT NULL DEFAULT 'off';
ALTER TABLE campaigns ADD COLUMN bot_min_verdict TEXT NOT NULL DEFAULT 'confirmed';
ALTER TABLE campaigns ADD COLUMN bot_redirect TEXT;
```

- [ ] **Step 2: Extend `campaignSchema` and fields**

`src/lib/entities.ts`：
```ts
bot_policy: z.enum(["off", "tag", "block", "redirect", "404"]).default("off"),
bot_min_verdict: z.enum(["confirmed", "suspected"]).default("confirmed"),
bot_redirect: z.string().trim().max(2048).nullable().default(null)
  .refine((v) => v == null || v === "" || safeBlockRedirect(v) !== null, "bot_redirect must be an http(s) URL"),
```
并把三个键加入 `entities.campaigns.fields`。

- [ ] **Step 3: Extend `CampaignConfig` projection**

`src/lib/campaign-config.ts`：接口加三字段；`buildCampaignConfig` 防御性读取；`buildCampaignTombstone` 默认 `off`/`confirmed`/`""`。

- [ ] **Step 4: Write failing tests**

`campaign-config.test.ts`：`buildCampaignConfig({ id:"1", bot_policy:"block", bot_min_verdict:"suspected", bot_redirect:"https://x.example" })` 返回对应值；旧行缺字段 → `off/confirmed/""`。`admin.test.ts`：POST/PUT campaign 带非法 `bot_policy` → 400；合法值回读一致。

- [ ] **Step 5: Run tests**

Run: `npx vitest run src/lib/campaign-config.test.ts src/routes/admin.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add migrations/0062_campaign_bot_policy.sql src/lib/entities.ts src/lib/campaign-config.ts src/lib/campaign-config.test.ts src/routes/admin.test.ts
git commit -m "feat(campaign): store bot policy, minimum verdict and redirect target"
```

### Task 8: Flow `bot_verdict` / `bot_class` 过滤器

**Files:**
- Modify: `shared/flow-filters.ts`
- Modify: `src/lib/click-input.ts`
- Modify: `src/routes/click.ts`
- Test: `src/lib/click-input.test.ts`, `src/lib/flow-filter-runtime.test.ts`, `shared/flow-filters.test.ts`（若存在）

**Interfaces:**
- Produces catalog types：`bot_verdict`（values `confirmed|suspected|unknown`）、`bot_class`（7 个 class 值）
- Produces `ClickInputOptions.botVerdict?: BotVerdict`、`botClass?: BotClass`
- Produces `NormalizedClickInput.values.bot_verdict` / `.bot_class`

- [ ] **Step 1: Add catalog entries and validation**

`shared/flow-filters.ts`：
```ts
definition("bot_verdict", "Bot verdict", "Other", "bot_rules"),
definition("bot_class", "Bot class", "Other", "bot_rules"),
```
在 `flowFilterRowError` 增加枚举校验：`bot_verdict` ∈ `confirmed|suspected|unknown`；`bot_class` ∈ 7 值。保留旧 `bot` 布尔类型不动。

- [ ] **Step 2: Extend click input**

`src/lib/click-input.ts`：`NormalizeClickInputOptions` 加 `botVerdict?`、`botClass?`；初始化后：
```ts
values.bot_verdict = options.botVerdict ? available(options.botVerdict) : unavailable("not_provided");
values.bot_class = options.botClass ? available(options.botClass) : unavailable("not_provided");
```

- [ ] **Step 3: Pass verdict from click route**

`src/routes/click.ts` 的 `normalizeClickInput({...})` 增加 `botVerdict: shadowEvidence.verdict, botClass: shadowEvidence.class`。注意 `shadowEvidence` 已在 Task 5 提前计算。

- [ ] **Step 4: Write failing tests**

`click-input.test.ts`：传入 `botVerdict:"confirmed", botClass:"script_client"` → `values.bot_verdict`/`bot_class` 为 available；不传 → unavailable。
`flow-filter-runtime.test.ts`：`bot_verdict IS confirmed` 对 confirmed 命中、对 unknown 不命中；非法值 → `invalid_configuration`。

- [ ] **Step 5: Run tests**

Run: `npx vitest run src/lib/click-input.test.ts src/lib/flow-filter-runtime.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add shared/flow-filters.ts src/lib/click-input.ts src/routes/click.ts src/lib/click-input.test.ts src/lib/flow-filter-runtime.test.ts
git commit -m "feat(flow): filter by bot verdict and class"
```

### Task 9: Campaign 策略执行与审计

**Files:**
- Create: `src/lib/bot-policy.ts`
- Create: `src/lib/bot-policy.test.ts`
- Modify: `src/routes/click.ts`
- Test: `src/routes/click-execution.test.ts`, `src/routes/click.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type BotAction = "off" | "tag" | "block" | "redirect" | "404";
  export interface BotPolicyDecision { action: BotAction; matched: boolean; reason: string; }
  export function decideBotAction(input: {
    policy: BotAction;
    minVerdict: "confirmed" | "suspected";
    verdict: BotVerdict;
    forwarded: boolean;
  }): BotPolicyDecision;
  ```
- Consumes: `CampaignConfig.botPolicy/botMinVerdict/botRedirect`（Task 7）、`shadowEvidence.verdict`（Task 5）
- Audit: `batchInsertAdminLogs`，`category: "bot"`, `action: "block" | "redirect" | "404"`, `entityType: "campaign_id"`, `metadata: JSON.stringify({ verdict, class, evidence, ruleVersion })`

- [ ] **Step 1: Write failing unit tests for `decideBotAction`**

```ts
expect(decideBotAction({ policy:"block", minVerdict:"confirmed", verdict:"confirmed", forwarded:false }).action).toBe("block");
expect(decideBotAction({ policy:"block", minVerdict:"confirmed", verdict:"suspected", forwarded:false }).action).toBe("off");
expect(decideBotAction({ policy:"block", minVerdict:"suspected", verdict:"suspected", forwarded:false }).action).toBe("block");
expect(decideBotAction({ policy:"block", minVerdict:"confirmed", verdict:"confirmed", forwarded:true }).action).toBe("off");
expect(decideBotAction({ policy:"off", minVerdict:"confirmed", verdict:"confirmed", forwarded:false }).action).toBe("off");
```

- [ ] **Step 2: Implement `bot-policy.ts`**

纯函数；`forwarded` 直接 `off`；`verdict` 低于 `minVerdict` → `off`；`policy` 原样返回；`reason` 为 `forwarded | below_threshold | no_policy | matched`。

- [ ] **Step 3: Write failing route tests**

在 `click-execution.test.ts` 增加：
- `bot_policy="block"` + Node 指纹 → 403，`writeDataPoint` 零调用，`batchInsertAdminLogs` 收到一条 `category:"bot"`。
- `bot_policy="redirect"` + `bot_redirect="https://safe.example"` → 302 到该 URL，`Location` 不含 offer；
- `bot_policy="404"` → 404，响应体不含 offer/flow/landing ID；
- `bot_min_verdict="suspected"` + 仅 datacenter ASN → 命中；
- Click API（`input.ip` 存在）+ Node UA → 不命中，正常走原路径；
- 真人 Edge HTTP/3 → 不命中。

- [ ] **Step 4: Implement policy in `click.ts`**

位置：`shadowEvidence` 计算之后、uniqueness（:667）与显式 Flow 校验之前。
- `const decision = decideBotAction({ policy: entryCampaignCfg?.botPolicy ?? "off", minVerdict: entryCampaignCfg?.botMinVerdict ?? "confirmed", verdict: shadowEvidence.verdict, forwarded: Boolean(input.ip) });`
- `decision.action === "block"` → `c.header("Cache-Control","no-store"); return c.body(null, 403);`
- `"404"` → `return c.json({ ok:false, status:404 }, 404);`
- `"redirect"` → `safeBlockRedirect(entryCampaignCfg?.botRedirect ?? "")`；合法则 302，否则 404。
- 三种动作都先 `c.executionCtx.waitUntil(batchInsertAdminLogs(env.DB, [entry]))`（用 try/catch 包裹，`app.request` 测试无 executionCtx；与现有 `captureContext` 的容错一致）；`metadata` 只写 verdict/class/evidence/ruleVersion，不写 IP/UA。
- 不写 AE、不读 Offer/LP、不 `Set-Cookie: ct`。
- `off`/`tag` 继续原路径。

- [ ] **Step 5: Run tests**

Run: `npx vitest run src/lib/bot-policy.test.ts src/routes/click-execution.test.ts src/routes/click.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/bot-policy.ts src/lib/bot-policy.test.ts src/routes/click.ts src/routes/click-execution.test.ts src/routes/click.test.ts
git commit -m "feat(bot): enforce campaign bot policy before offer resolution with audit log"
```

### Task 10: Campaign 策略 UI 与 Flow 过滤器文案

**Files:**
- Modify: `web/src/pages/EntityEditor.tsx`
- Modify: `web/src/lib/entities.ts`（web 侧类型/默认值）
- Modify: `web/src/components/FlowFiltersEditor.tsx`（若需枚举下拉）
- Modify: `web/src/locales/en-US.json`, `web/src/locales/zh-CN.json`
- Test: `e2e/settings.spec.ts` 或新增 `e2e/bot-policy.spec.ts`

**Interfaces:**
- Consumes: campaign API 字段 `bot_policy`、`bot_min_verdict`、`bot_redirect`
- Produces: Campaign 编辑页三个控件；Flow 过滤器下拉出现 `Bot verdict` / `Bot class`

- [ ] **Step 1: Add campaign form controls**

`EntityEditor.tsx` Campaign 表单增加：
- `bot_policy` 下拉：Off / Tag only / Block / Redirect / 404。
- `bot_min_verdict` 下拉：Confirmed / Suspected。
- `bot_redirect` 输入：仅 `redirect` 时显示，校验 http(s)。

- [ ] **Step 2: Add Flow filter enum controls**

`FlowFiltersEditor.tsx` 为 `bot_verdict` 提供 `confirmed/suspected/unknown` 多选；为 `bot_class` 提供 7 个 class 多选。若现有编辑器按 `control` 类型渲染，新增 `control: "bot_verdict" | "bot_class"` 或复用 text + 前端枚举提示；保持存储格式 `values: string[]`。

- [ ] **Step 3: Add locale strings**

中英文案：`Bot policy`、`Minimum verdict`、`Bot redirect URL`、`Bot verdict`、`Bot class`；删除 `Connection type`、`Postal code` 的残留文案。

- [ ] **Step 4: Add e2e smoke**

`e2e/bot-policy.spec.ts`：打开 campaign 编辑 → 选择 Block → 保存 → 重开值保持；Flow 过滤器新增 `bot_verdict` 行 → 保存 → 重开值保持。

- [ ] **Step 5: Run checks**

Run: `npm run typecheck`
Run: `npx playwright test e2e/bot-policy.spec.ts`
Expected: PASS（或按仓库 e2e 启动方式记录证据）。

- [ ] **Step 6: Commit**

```bash
git add web/src/pages/EntityEditor.tsx web/src/lib/entities.ts web/src/components/FlowFiltersEditor.tsx web/src/locales/en-US.json web/src/locales/zh-CN.json e2e/bot-policy.spec.ts
git commit -m "feat(ui): campaign bot policy and flow bot verdict/class filters"
```

### Task 11: M1–M3 验收收口

**Files:**
- Modify: `docs/superpowers/specs/2026-11-24-bot-traffic-identification-design.md`（状态与偏差记录）
- Create: `docs/evidence/2026-11-24-bot-shadow-baseline.md`（命令、输出、退出码）

- [ ] **Step 1: Run the full local gate**

```bash
npm run lint
npm run typecheck
npm test
```

记录每条命令的退出码与关键输出到证据文档。

- [ ] **Step 2: Shadow replay**

Run: `npx vitest run src/lib/bot-shadow-metrics.test.ts`
记录 human confirmed=0、script/headless recall、confirmed precision。

- [ ] **Step 3: Update spec status**

在设计文档顶部加 `状态：M1–M3 已实施，M4 待实验`，并在 §6.3 记录"campaign confirmed 先于 Flow"的偏差与理由。

- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/specs/2026-11-24-bot-traffic-identification-design.md docs/evidence/2026-11-24-bot-shadow-baseline.md
git commit -m "docs(bot): record M1-M3 acceptance evidence and precedence deviation"
```

---

## Milestone M4 — 验证工具（只交付实验工具；生产 JS/RTT 代码等实验达标后另写计划）

### Task 12: 本机 Playwright 矩阵

**Files:**
- Create: `ops/scripts/dev/bot-lab/run-local.mjs`
- Create: `ops/scripts/dev/bot-lab/matrix.json`
- Test: `ops/scripts/dev/bot-lab/run-local.test.mjs`（参数校验/输出 schema）

- [ ] **Step 1: Define matrix**

`matrix.json`：客户端 `real-chrome` / `playwright` / `node-fetch` / `curl`；网络 `direct` / `dc-same-city` / `dc-cross-region` / `residential`；每格 `runs: 30`；目标 URL 从环境变量 `BOT_LAB_TARGET` 读取。

- [ ] **Step 2: Implement runner**

`run-local.mjs` 用 `@playwright/test` 的 `chromium.launch({ proxy: { server } })` 跑 real-chrome/playwright；Node/curl 用子进程；每次生成唯一 `sub_id`，采集 `performance.getEntriesByType("navigation")[0]` 与 3 次 `/ping` RTT；输出 `bot-lab-results.jsonl`。

- [ ] **Step 3: Add `/ping` endpoint（最小）**

在 `src/app.ts` 增加 `GET /api/collect/ping` → 204 + `Server-Timing: edge;dur=0`；无鉴权、无 body。测试：`src/app.test.ts` 断言 204。

- [ ] **Step 4: Run a 1-cell smoke**

Run: `node ops/scripts/dev/bot-lab/run-local.mjs --client playwright --network direct --runs 1`
Expected: 输出一行 JSON，含 `httpProtocol`、`clientTcpRtt`、`nav.ttfb`、`ping.min`。

- [ ] **Step 5: Commit**

```bash
git add ops/scripts/dev/bot-lab/run-local.mjs ops/scripts/dev/bot-lab/matrix.json ops/scripts/dev/bot-lab/run-local.test.mjs src/app.ts src/app.test.ts
git commit -m "feat(bot-lab): local Playwright proxy matrix runner and ping endpoint"
```

### Task 13: Modal 批量运行

**Files:**
- Create: `ops/scripts/dev/bot-lab/modal_app.py`
- Create: `ops/scripts/dev/bot-lab/run-modal.mjs`
- Create: `ops/scripts/dev/bot-lab/requirements.txt`

- [ ] **Step 1: Define Modal image**

`modal_app.py`：`modal.Image.debian_slim().pip_install("playwright", "curl_cffi").run_commands("playwright install --with-deps chromium")`；函数 `run_cell(client, network, proxy_url, target, runs)` 返回 JSON 列表；使用 `modal.Secret.from_name` 或环境变量读取代理，不落盘。

- [ ] **Step 2: Implement wrapper**

`run-modal.mjs` 调 `python -m modal run ops/scripts/dev/bot-lab/modal_app.py --client ... --network ...`；参数校验与本地 runner 一致；输出同一 `bot-lab-results.jsonl` schema。

- [ ] **Step 3: Smoke**

Run: `python -m modal run ops/scripts/dev/bot-lab/modal_app.py --client playwright --network direct --runs 1`
Expected: 返回一行结果；记录 Modal app id 与耗时。

- [ ] **Step 4: Commit**

```bash
git add ops/scripts/dev/bot-lab/modal_app.py ops/scripts/dev/bot-lab/run-modal.mjs ops/scripts/dev/bot-lab/requirements.txt
git commit -m "feat(bot-lab): Modal Playwright batch runner"
```

### Task 14: 结果分析与 RTT 判据

**Files:**
- Create: `ops/scripts/dev/bot-lab/analyze.mjs`
- Create: `docs/evidence/2026-11-24-bot-lab-rtt.md`

- [ ] **Step 1: Implement analysis**

`analyze.mjs` 读取 `bot-lab-results.jsonl`，按 `(client, network)` 分组计算 p50/p95、`rtt_diff`、`rtt_ratio`、colo 稳定性；输出 `rtt-report.json` 与 markdown 表。HTTP/3 用 `clientQuicRtt` 代替 `clientTcpRtt` 计算 `rtt_diff`；`clientTcpRtt=0` 不参与。

- [ ] **Step 2: Run full matrix**

Run: `node ops/scripts/dev/bot-lab/run-local.mjs --all`（以及 Modal 批量）；把结果写入 `bot-lab-results.jsonl`。

- [ ] **Step 3: Write the gate report**

`docs/evidence/2026-11-24-bot-lab-rtt.md` 回答：
- 直连 vs 同城/跨区/住宅代理的 `rtt_diff` 分布是否重叠；
- 若重叠 → `rtt:anomaly` 永远只作弱证据，M4 生产代码不做；
- 若分离 → 给出阈值、AUC、误报率，作为第二个计划（JS/RTT）的输入。
- 脚本 vs 指纹浏览器的 TLS/头/QUIC 差异是否可作硬证据。

- [ ] **Step 4: Commit**

```bash
git add ops/scripts/dev/bot-lab/analyze.mjs docs/evidence/2026-11-24-bot-lab-rtt.md
git commit -m "docs(bot-lab): RTT and client-fingerprint experiment results"
```

---

## 后续计划（不在本文件实施）

- **M4-B 生产 JS/RTT 层**：只有在 Task 14 报告显示 `rtt_diff` 分离且 AUC/误报达标后，另写计划实现中继验证页、collect 端点、`rtt_diff_ms`/`rtt_ratio` 投影与 Turnstile。
- **代理/VPN 存量清单**：等用户提供同城/跨区/住宅代理的具体端点与地区后填入 `matrix.json`。