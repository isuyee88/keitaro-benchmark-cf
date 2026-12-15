# Phase 1: 唯一利润账本可信化与三平面最小契约 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不拆库、不破坏现役投放的前提下，完成 Tracker 侧多币种/成本完整度/收益成熟度统一口径、最小权限服务作用域鉴权、写操作幂等与审计锚点，并交付第一批 `/api/v1/*` 三平面标准契约，为 Phase 2（PropellerAds × Impact/PB × EmDash 单切片实盘）铺平可信底座。

**Architecture:** 沿用现役 `keitaro-benchmark-db`（strict expand-only 迁移），通过 `src/infra/db/` 唯一数据入口收敛多币种本位币聚合与 `zone_conv_hourly` 生产写入；扩展现有 `external_api_keys` 作用域体系以替代共享 `ADMIN_JWT_SECRET`；在 `src/routes/v1/` 暴露带可信度元数据与写操作三件套（`Idempotency-Key`、`X-Dry-Run`、`X-Actor-Trace`）的最小契约集，保持所有现役 `/c/*`、`/cta/*`、`/api/postback`、`/api/admin/*` 零破坏。

**Tech Stack:** Cloudflare Workers (Hono 4), D1 (SQLite expand-only migrations), Zod 4, Vitest (`createTestD1`), TypeScript 5.

**Spec:** [`docs/superpowers/specs/2026-12-12-tracker-v2-strangler-architecture.md`](../specs/2026-12-12-tracker-v2-strangler-architecture.md)

## Global Constraints

- D1 访问只走 `src/infra/db/`（`queryAll` / `queryOne` / `executeSql` / `executeBatch` / `prepareStmt`）；禁止在路由/业务层写裸 `.prepare()`。
- 缓存与 KV 只走 `src/infra/cache/`；`CLICK_CONFIG_CACHE_TTL` 为唯一配置 TTL 真源。
- 迁移严格 expand-only（只加表/列/索引，不改不删既有对象与历史迁移）；禁止触碰已被活跃 Worker 占用的 `keitaro-benchmark-v1-*` 资源。
- 金额允许负值（rejected 退款扣回）；缺汇率时必须显式标记 `fxComplete: false` 与未换算行数，禁止静默混算原币种后用于自动扩量。
- 鉴权 fail-closed：未知 scope 一律 403；`agent:read` 调任何写接口一律 403；`agent:delete` 无已绑定审批凭据一律 403。
- 所有写接口必须支持 `Idempotency-Key`（业务幂等去重）与 `X-Dry-Run: true`（零落库返回 diff），并写入 `revisions` 审计表。
- 不删除任何现役用户可见功能与入站参数别名；交付前本地 `npm run lint && npm run typecheck && npm run test` 全绿（exit 0）。

## Review Focus

- **缺汇率多币种混算**：窗口内同时存在 USD 与无 `fx_rates` 汇率的 EUR 转化时，`loadStatsSummary`、`/api/v1/analytics/query` 与 `I1` 对账必须显式返回 `fxComplete: false` 及 `unconvertedCount > 0`，绝不把 EUR 原值冒充已换算 USD 放行自动扩量。
- **跨平台/跨账户外部 ID 碰撞**：两个流量源账户拥有相同 `external_campaign_id` 或相同 `zone_id` 时，`external_bindings` 与 `zone_conv_hourly` 必须按 `(platform, account_id, external_id)` 隔离，绝不串账或停错账户。
- **幂等键冲突与同键异参**：同一 `Idempotency-Key` 携带**相同参数**重放时返回原结果且不重复写库；携带**不同参数**重放时必须返回 `409 idempotency_payload_mismatch`，防止误复用旧键吞掉新变更。
- **`agent:read` 越权与撤销失效**：持有 `agent:read` scope 的 API Key 调用任何 POST/PATCH/DELETE 端必须返回 `403`；Key 撤销或过期后下一次请求立即返回 `401`（`Cache-Control: no-store`）。
- **收益未成熟 / 成本断更拦截**：点击同期群尚在转化延迟窗内或窗口内 `unmappedSpend > 0`（成本覆盖不足）时，`/api/v1/analytics/query` 返回的 `dataQuality.safeForAutoOptimize` 必须为 `false` 并给出明确原因码，防止 Phase 2 优化器误杀或错扩。

---

### Task 1: D1 Expand-Only 迁移 `0083_v2_three_plane_foundation.sql`

**Files:**
- Create: `migrations/0083_v2_three_plane_foundation.sql`
- Test: `src/infra/db/migrations.test.ts` (或新增 `src/lib/v2-schema.test.ts`)

**Interfaces:**
- Produces: D1 表 `api_key_scopes`（或扩展 `external_api_keys` 作用域兼容表 `service_api_keys`，因 SQLite `ALTER TABLE` 无法放宽原表 `CHECK (scope IN ('read:overview'))`）、`external_bindings`、`entity_revisions`、`api_idempotency_keys`，并为 `zone_conv_hourly` 增补 `account_id` 索引视图/列（expand-only）。

- [ ] **Step 1: Write the failing test**

Create `src/lib/v2-schema.test.ts` verifying `createTestD1()` applies `0083_v2_three_plane_foundation.sql` cleanly, updates `app_meta.schema_version = '1.69.0'`, enforces unique `(platform, account_id, entity_type, external_id)` on `external_bindings`, enforces scope CHECK on `service_api_keys` (`agent:read`, `agent:operate`, `agent:delete`, `emdash:bridge`, `read:overview`), and allows negative numeric values in existing `conversions` untouched.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/v2-schema.test.ts`
Expected: FAIL because `service_api_keys` / `external_bindings` / `entity_revisions` / `api_idempotency_keys` do not exist yet.

- [ ] **Step 3: Create `migrations/0083_v2_three_plane_foundation.sql`**

Add expand-only DDL:
- `service_api_keys` (`id`, `name`, `scope CHECK (scope IN ('read:overview','agent:read','agent:operate','agent:delete','emdash:bridge'))`, `key_hash` 64-hex UNIQUE, `key_prefix`, `created_by`, `created_at`, `last_used_at`, `expires_at`, `revoked_at`) — keeping `external_api_keys` untouched for 100% backward compatibility.
- `external_bindings` (`id`, `platform`, `account_id`, `entity_type`, `external_id`, `internal_id`, `status`, `created_at`, `updated_at`, `UNIQUE(platform, account_id, entity_type, external_id)`).
- `entity_revisions` (`id`, `entity_type`, `entity_id`, `action`, `before_json`, `after_json`, `actor_trace`, `idempotency_key`, `created_at`).
- `api_idempotency_keys` (`key` PRIMARY KEY, `method`, `path`, `request_hash`, `status_code`, `response_json`, `revision_id`, `created_at`, `expires_at`).
- `ALTER TABLE zone_conv_hourly ADD COLUMN account_id TEXT NOT NULL DEFAULT '';` + index `idx_zone_conv_hourly_account_campaign_hour`.
- Update `app_meta` `schema_version` to `'1.69.0'`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/v2-schema.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add migrations/0083_v2_three_plane_foundation.sql src/lib/v2-schema.test.ts
git commit -m "feat(db): add 0083 expand-only tables for three-plane scopes, bindings, revisions and idempotency"
```

---

### Task 2: 最小权限多作用域 Service API Key 鉴权与管理端点

**Files:**
- Modify: `src/lib/api-key-auth.ts`
- Modify: `src/routes/admin/api-keys.ts`
- Test: `src/lib/api-key-auth.test.ts` (新增或扩展 `src/routes/v1/overview.test.ts`)

**Interfaces:**
- Consumes: `service_api_keys` & `external_api_keys` from Task 1.
- Produces:
  - `export const SERVICE_API_SCOPES = ["read:overview", "agent:read", "agent:operate", "agent:delete", "emdash:bridge"] as const;`
  - `export type ServiceApiScope = (typeof SERVICE_API_SCOPES)[number];`
  - `export function requireApiKey(requiredScope: ServiceApiScope | readonly ServiceApiScope[]): MiddlewareHandler<{ Bindings: Env }>`
  - `export function apiKeyPrincipalOf(c: Context): { id: string; name: string; scope: ServiceApiScope } | null`

- [ ] **Step 1: Write the failing test**

Create `src/lib/api-key-auth.test.ts` covering:
1. Legacy `external_api_keys` (`read:overview`) still authenticates `GET /api/v1/overview` (backward compatibility).
2. `service_api_keys` with `agent:read` passes `requireApiKey(["agent:read", "agent:operate"])` and gets `403` on `requireApiKey("agent:operate")`.
3. Unknown scope in `POST /api/admin/api-keys` returns `400`; revoked or expired key returns `401` with `Cache-Control: no-store`.
4. `agent:delete` key alone without valid approval proof header is rejected by delete guard helper (verified in Task 4).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/api-key-auth.test.ts`
Expected: FAIL (`SERVICE_API_SCOPES` / `apiKeyPrincipalOf` not exported or scope rejected).

- [ ] **Step 3: Implement multi-scope lookup in `src/lib/api-key-auth.ts` and issuance/list/revoke in `src/routes/admin/api-keys.ts`**

Lookup order: query `service_api_keys` by `key_hash`; if missing and `requiredScope` accepts `read:overview`, fallback to `external_api_keys`. Store verified principal on Hono context via `c.set(...)`. Update `POST /api/admin/api-keys` to accept any valid `ServiceApiScope` (defaulting to `read:overview`), inserting into `service_api_keys`, and list/revoke across both tables.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/api-key-auth.test.ts src/routes/v1/overview.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/api-key-auth.ts src/routes/admin/api-keys.ts src/lib/api-key-auth.test.ts
git commit -m "feat(auth): support least-privilege multi-scope service API keys for Agent and EmDash"
```

---

### Task 3: 统一多币种本位币聚合、汇率完整度与数据质量评估

**Files:**
- Modify: `src/lib/report.ts:288-305`
- Modify: `src/lib/stats-summary.ts:109-175`
- Modify: `src/lib/reconciliation.ts:366-386`
- Modify: `src/lib/capi.ts:506-565`
- Create: `src/lib/profit-quality.ts`
- Test: `src/lib/profit-quality.test.ts`

**Interfaces:**
- Consumes: `conversions.revenue_account`, `conversions.payout_account`, `conversions.currency`, `fx_rates`, `cost_writeback_ledger`.
- Produces:
  - `export interface ProfitDataQuality { fxComplete: boolean; unconvertedCount: number; costCoverageRatio: number | null; unmappedSpend: number; maturityStatus: "mature" | "immature" | "unknown"; safeForAutoOptimize: boolean; blockReasons: string[]; dataAsOf: string; }`
  - `export function evaluateProfitDataQuality(input: ProfitQualityInput): ProfitDataQuality`
  - Updated `conversionsSummarySql` using `COALESCE(revenue_account, revenue)` / `COALESCE(payout_account, payout)` plus `unconverted_count` (`SUM(CASE WHEN ${revCase} AND revenue_account IS NULL AND UPPER(COALESCE(currency, '')) NOT IN ('', account_currency) THEN 1 ELSE 0 END)`).

- [ ] **Step 1: Write the failing test**

Create `src/lib/profit-quality.test.ts` testing:
1. Multi-currency window (`USD 100` + `EUR 50` with `revenue_account = 55`): `conversionsSummarySql` and `loadStatsSummary` both sum to `155` (matching `report-metrics.ts`), `fxComplete === true`, `unconvertedCount === 0`.
2. Missing FX window (`EUR 50` with `revenue_account = NULL`, `account_currency = 'USD'`): `unconvertedCount === 1`, `fxComplete === false`, `evaluateProfitDataQuality(...).safeForAutoOptimize === false` with reason `"fx_incomplete"`.
3. Immature click cohort (`windowAgeHours < offerMaturityHours`) or `unmappedSpend > 0`: `safeForAutoOptimize === false` with reasons `"revenue_immature"` / `"cost_unmapped"`.
4. CAPI event loader reads `COALESCE(c.revenue_account, c.revenue)` and preserves original/account currency consistently.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/profit-quality.test.ts`
Expected: FAIL (`profit-quality.ts` missing & `conversionsSummarySql` still sums raw `revenue`).

- [ ] **Step 3: Implement `src/lib/profit-quality.ts` and align `report.ts`, `stats-summary.ts`, `reconciliation.ts`, `capi.ts`**

Keep `SUMMARY_CONVERSIONS_SQL` untouched (preserving covering index invariant tested by `indexes.test.ts`); align `conversionsSummarySql`, `i1ReportSql` / `I1_LEDGER_SQL`, and `capi.ts` event query to `COALESCE(revenue_account, revenue)` / `COALESCE(payout_account, payout)` while surfacing `unconvertedCount` and `fxComplete` in `StatsSummaryPayload`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/profit-quality.test.ts src/lib/stats-summary.test.ts src/lib/reconciliation.test.ts src/lib/capi.test.ts src/routes/postback-status-mode.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/profit-quality.ts src/lib/profit-quality.test.ts src/lib/report.ts src/lib/stats-summary.ts src/lib/reconciliation.ts src/lib/capi.ts
git commit -m "fix(profit): unify account-currency aggregation and add FX/cost/maturity quality gate"
```

---

### Task 4: 写操作三件套中间件（`Idempotency-Key` / `X-Dry-Run` / `X-Actor-Trace`）与 `revisions` 记录器

**Files:**
- Create: `src/lib/v1-write-guard.ts`
- Test: `src/lib/v1-write-guard.test.ts`

**Interfaces:**
- Consumes: `api_idempotency_keys`, `entity_revisions` from Task 1; `executeBatch` / `queryOne` / `prepareStmt` from `src/infra/db/`.
- Produces:
  - `export interface WriteEnvelopeHeaders { idempotencyKey: string; dryRun: boolean; actorTrace: string; }`
  - `export function parseWriteHeaders(c: Context): { ok: true; headers: WriteEnvelopeHeaders } | { ok: false; status: 400; error: string }`
  - `export async function executeIdempotentWrite<T>(db: DbLike, opts: IdempotentWriteOpts<T>): Promise<IdempotentWriteOutcome<T>>`
  - `export function revisionInsertStmt(db: DbLike, rev: EntityRevisionInput): D1PreparedStatement`

- [ ] **Step 1: Write the failing test**

Create `src/lib/v1-write-guard.test.ts` covering:
1. Missing `Idempotency-Key` or `X-Actor-Trace` on a write route returns `400`.
2. `X-Dry-Run: true` invokes planner, returns `{ ok: true, dryRun: true, diff }`, writes **0 rows** to target table, `entity_revisions`, and `api_idempotency_keys`.
3. Repeating the same `Idempotency-Key` with identical canonical JSON body returns cached response (`replayed: true`) and invokes mutator only once.
4. Repeating the same `Idempotency-Key` with a different body returns `409 idempotency_payload_mismatch`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/v1-write-guard.test.ts`
Expected: FAIL (`v1-write-guard.ts` not found).

- [ ] **Step 3: Implement `src/lib/v1-write-guard.ts`**

Canonicalize request body with deterministic key sorting + SHA-256 `request_hash`. For live writes, commit domain mutation statements, `entity_revisions` insert, and `api_idempotency_keys` insert atomically in a single `executeBatch(db, ...)` call.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/v1-write-guard.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/v1-write-guard.ts src/lib/v1-write-guard.test.ts
git commit -m "feat(v1): add atomic idempotency, dry-run diff and revision audit guard for v1 writes"
```

---

### Task 5: 开放 `/api/v1/*` 三平面最小 5 组契约端点（Capabilities / Analytics Query / Costs Ingest / Entities / Audit）

**Files:**
- Create: `src/routes/v1/index.ts`
- Create: `src/routes/v1/analytics-query.ts`
- Create: `src/routes/v1/costs-ingest.ts`
- Create: `src/routes/v1/audit.ts`
- Modify: `src/app.ts:233-237` (mount `/api/v1` router while preserving `GET /api/v1/overview`)
- Test: `src/routes/v1/v1-contracts.test.ts`

**Interfaces:**
- Consumes: Task 2 (`requireApiKey`), Task 3 (`evaluateProfitDataQuality`, `loadStatsSummary`, `queryGroupedConversions`), Task 4 (`executeIdempotentWrite`), `persistSyncedCosts` (`src/modules/sources/connector/cost-sync.ts`), `upsertZoneConvHourly` (`src/lib/zone-conv-rollup.ts`).
- Produces:
  - `GET /api/v1/capabilities` (`agent:read` / `agent:operate`)
  - `POST /api/v1/analytics/query` (`agent:read` / `agent:operate`) — returns `{ ok: true, success: true, data: { summary, rows, dataQuality }, meta }`
  - `POST /api/v1/costs/ingest` (`agent:operate`) — binds `(platform, account_id, external_campaign_id)` via `external_bindings`, writes cost ledger + populates `zone_conv_hourly` when zone rows exist, returns `unmappedSpend` & `unmappedIds`
  - `GET /api/v1/audit/:agentRunId` (`agent:read` / `agent:operate`) — returns matching `entity_revisions` for that `agentRunId`

- [ ] **Step 1: Write the failing test**

Create `src/routes/v1/v1-contracts.test.ts` covering:
1. `GET /api/v1/capabilities` returns `200` with `agent:read`, `401` without key.
2. `POST /api/v1/analytics/query` returns consistent multi-currency `summary` + `dataQuality` (`fxComplete`, `costCoverageRatio`, `maturityStatus`, `safeForAutoOptimize`).
3. `POST /api/v1/costs/ingest` rejects `agent:read` with `403`; accepts `agent:operate` with `X-Dry-Run: true` (0 DB writes) and live mode (writes `zone_conv_hourly` with `account_id`, idempotent on replay, surfaces `unmappedSpend` for unbound campaigns).
4. `GET /api/v1/audit/:agentRunId` retrieves revisions written with `X-Actor-Trace: ...:<agentRunId>`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/routes/v1/v1-contracts.test.ts`
Expected: FAIL (404 on `/api/v1/capabilities`, `/api/v1/analytics/query`, `/api/v1/costs/ingest`, `/api/v1/audit/:runId`).

- [ ] **Step 3: Implement `/api/v1/*` routes and mount in `src/app.ts`**

Ensure every response includes `{ ok: true, success: true, data, meta }` (or `{ ok: false, success: false, error }`) and `Cache-Control: no-store` on all authenticated endpoints. Keep `GET /api/v1/overview` response byte-compatible.

- [ ] **Step 4: Run full validation suite**

Run: `npm run lint && npm run typecheck && npm run test`
Expected: All 3 commands exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/routes/v1/ src/app.ts
git commit -m "feat(v1): expose three-plane capabilities, analytics/query, costs/ingest and audit endpoints"
```

---

### Task 6: 跨仓对接文档与 EmDash `/go` + Agent Hub `KEITARO` 最小权限切换清单

**Files:**
- Modify: `docs/README.md` (登记新架构决策书与 Phase 1 实施计划)
- Create: `docs/superpowers/plans/2026-12-12-phase1-cross-plane-wiring.md` (给 Agent Hub 仓与 EmDash 仓执行的精确接口契约与最小变更清单，供 Phase 1 下半程跨仓实施)

**Interfaces:**
- Produces: 可直接交给 `cloudflare-agent-feishu`（改 `keitaro.js` 从共享 Admin JWT 切 `service_api_keys` + 调用 `/api/v1/analytics/query` & `/api/v1/costs/ingest`）与 `dongtaiworkers-emdash`（`/go` 桥接 Tracker 归因契约）的精确契约与验收用例。

- [ ] **Step 1: Register new docs in `docs/README.md` and write cross-plane wiring spec**
- [ ] **Step 2: Run `npm run lint` to ensure Markdown & link formatting pass**

Run: `npm run lint`
Expected: exit 0.

- [ ] **Step 3: Commit**

```bash
git add docs/README.md docs/superpowers/specs/2026-12-12-tracker-v2-strangler-architecture.md docs/superpowers/specs/2026-12-12-next-gen-tracker-design.md docs/superpowers/plans/2026-12-12-phase1-profit-ledger-and-v1-contracts.md docs/superpowers/plans/2026-12-12-phase1-cross-plane-wiring.md
git commit -m "docs(arch): ratify v2.1 strangler architecture spec and Phase 1 implementation plan"
```
