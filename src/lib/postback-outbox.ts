import type { D1Database } from "@cloudflare/workers-types";
import { chunkedInQuery, executeSql, queryOne } from "../infra/db";
import type { PostbackResult } from "./postback-outbound";
import { MAX_POSTBACK_TARGETS } from "./outbound-url";
import { deliverOutboxRow, DEFAULT_TIMEOUT_MS } from "./postback-outbox-execute";
import type { MacroContextFallback } from "./postback-outbox-macros";
import type { OutboxChannel, OutboxState } from "../../shared/postback-outbox";
import type { CapiSecretEnv } from "./capi/types";

export interface OutboxRow {
  id: number;
  conversion_id: string;
  target_index: number;
  method: "GET" | "POST";
  url: string;
  body: string | null;
  entity_type: "campaign_id" | "source_id" | "network_id" | null;
  entity_id: string | null;
  channel?: OutboxChannel | string;
  payload_json?: string | null;
  attempts: number;
  lease_token: string;
}

export interface DrainPostbackOutboxOptions {
  now?: () => number;
  timeoutMs?: number;
  maxItems?: number;
  /** D1 点击上下文缺失时的兜底宏解析器（生产接线 = AE 点击事件，见 click-macro-context-ae.ts）。 */
  macroContextFallback?: MacroContextFallback;
  /** Opportunistic request work must not claim unrelated conversions. */
  conversionId?: string;
  /** 批量受限范围（最多一片 200 个）：只领取这些 conversion 的待投递/租约过期任务。 */
  conversionIds?: string[];
  /** Wall-clock budget for claims and outbound requests; Cron may omit it. */
  budgetMs?: number;
  /** 可选覆盖重试基础退避（ms，来自 Settings → System s2sRetryBaseSeconds）。 */
  baseRetryDelayMs?: number;
  /** CAPI 出站密钥上下文（用于 channel = fb_capi | tiktok_events | ga4_mp，#1746 C2-5）。 */
  capiEnv?: CapiSecretEnv;
  /** 可选自定义 fetch（供单测注入）。 */
  fetchImpl?: typeof fetch;
  /** 测试显式开关：确定性时钟下是否启用按 host 熔断器。 */
  useHostBreaker?: boolean;
}

export interface DrainPostbackOutboxResult {
  attempted: number;
  delivered: number;
  failed: number;
  deferred: number;
  results: PostbackResult[];
}

export const MAX_DRAIN_ITEMS = 25;

export type RetryOutboxResult =
  | {
      ok: true;
      row: {
        id: number;
        conversionId: string;
        entityType: string | null;
        entityId: string | null;
        previousState: OutboxState | string;
        state: Extract<OutboxState, "pending">;
        attempts: 0;
      };
    }
  | { ok: false; code: "not_found" | "not_retryable"; currentState?: string };

/** #1188 F10：人工重发单条终态失败（state IN ('failed', 'dead')）的 outbox 任务。
 * 重置为 pending、attempts=0、清空 last_error 与租约，并设 available_at=now 以便下次 drain 立即领取。
 * 对已成功（delivered/sent）或进行中/待投递的记录返回 not_retryable（路由映射 409）。 */
export async function retryPostbackOutboxItem(db: D1Database, id: number, nowMs?: number): Promise<RetryOutboxResult> {
  const existing = await queryOne<{
    id: number;
    conversion_id: string;
    entity_type: string | null;
    entity_id: string | null;
    state: string;
  }>(db, "SELECT id, conversion_id, entity_type, entity_id, state FROM postback_outbox WHERE id = ?", [id]);
  if (!existing) return { ok: false, code: "not_found" };
  if (existing.state !== "failed" && existing.state !== "dead") {
    return { ok: false, code: "not_retryable", currentState: existing.state };
  }
  const nowIso = nowMs !== undefined ? new Date(nowMs).toISOString() : null;
  const update = await executeSql(
    db,
    `UPDATE postback_outbox
       SET state = 'pending',
           attempts = 0,
           last_error = NULL,
           last_status = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
           updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     WHERE id = ? AND state IN ('failed', 'dead')`,
    [nowIso, nowIso, id],
  );
  if (update.changes !== 1) {
    const latest = await queryOne<{ state: string }>(db, "SELECT state FROM postback_outbox WHERE id = ?", [id]);
    if (!latest) return { ok: false, code: "not_found" };
    return { ok: false, code: "not_retryable", currentState: latest.state };
  }
  return {
    ok: true,
    row: {
      id: existing.id,
      conversionId: existing.conversion_id,
      entityType: existing.entity_type,
      entityId: existing.entity_id,
      previousState: existing.state,
      state: "pending",
      attempts: 0,
    },
  };
}
/** 批量受限范围的上限 = 导入片 size（服务端硬限 200 行）。 */
export const MAX_SCOPE_IDS = 200;

type OutboxScope = { kind: "global" } | { kind: "single"; id: string } | { kind: "set"; ids: string[] };

const DUE_CLAUSE = (q: string) =>
  `((q.state = 'pending' AND q.available_at <= COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')))
   OR (q.state = 'in_flight' AND q.lease_expires_at <= COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))))`.replaceAll(
    "q.",
    q,
  );

// #629 目标内顺序合同（领取侧）：同一 (conversion, target) 的不同版本是同一目标上的有序事件，
// target_index = version * MAX_POSTBACK_TARGETS + target。新版本任务正在被并发投递（in_flight）时，
// 不能再领取旧版本：并发送达可能让旧状态晚于新状态到达并覆盖它。新版本的送达/终态由发送侧守卫处理
// （见 drainPostbackOutbox），领取侧只排除「正在投递」，避免无限期滞留。
const NEWER_IN_FLIGHT_EXCLUSION = (q: string) => ` AND NOT EXISTS (
    SELECT 1 FROM postback_outbox newer
    WHERE newer.conversion_id = ${q}conversion_id
      AND newer.target_index % ? = ${q}target_index % ?
      AND newer.target_index > ${q}target_index
      AND newer.state = 'in_flight')`;

async function claimOne(
  db: D1Database,
  nowMs: number | undefined,
  timeoutMs: number,
  scope: OutboxScope,
): Promise<OutboxRow | null> {
  // Enqueue defaults use SQLite's clock. Do not compare those values with a different JS clock.
  const now = nowMs === undefined ? null : new Date(nowMs).toISOString();
  const leaseToken = crypto.randomUUID();
  const leaseMs = Math.max(timeoutMs * 2, 30_000);
  const leaseExpiresAt = nowMs === undefined ? null : new Date(nowMs + leaseMs).toISOString();

  let selector: string;
  // 数组不整体重赋值，仅 push —— 用 const 满足 prefer-const。
  // 追加的 MAX_POSTBACK_TARGETS 绑定对应 NEWER_IN_FLIGHT_EXCLUSION 里两处 `% ?`（同一值）。
  const bindings: (string | null | number)[] =
    scope.kind === "set"
      ? [leaseToken, leaseExpiresAt, `+${leaseMs / 1000} seconds`, now, JSON.stringify(scope.ids), now, now]
      : [leaseToken, leaseExpiresAt, `+${leaseMs / 1000} seconds`, now, now, now];

  if (scope.kind === "set") {
    // 绑定 ID 集合置于 CROSS JOIN 左侧：先扫描 scope，再经唯一索引按 conversion_id=? 点查；
    // 不因全局 outbox 到期总量扫描无关 due。保留 due 判断 + ORDER BY o.id + 原子 UPDATE 领取。
    selector = `SELECT o.id FROM json_each(?) AS scope CROSS JOIN postback_outbox AS o ON o.conversion_id = scope.value
     WHERE ${DUE_CLAUSE("o.")}${NEWER_IN_FLIGHT_EXCLUSION("o.")} ORDER BY o.id LIMIT 1`;
    bindings.push(MAX_POSTBACK_TARGETS, MAX_POSTBACK_TARGETS);
  } else {
    selector = `SELECT o.id FROM postback_outbox AS o WHERE ${DUE_CLAUSE("o.")}${
      scope.kind === "single" ? " AND (? IS NULL OR o.conversion_id = ?)" : ""
    }${NEWER_IN_FLIGHT_EXCLUSION("o.")} ORDER BY o.id LIMIT 1`;
    if (scope.kind === "single") bindings.push(scope.id, scope.id);
    bindings.push(MAX_POSTBACK_TARGETS, MAX_POSTBACK_TARGETS);
  }

  return queryOne<OutboxRow>(
    db,
    `UPDATE postback_outbox
       SET state = 'in_flight', lease_token = ?,
         lease_expires_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?)),
         attempts = attempts + 1, updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       WHERE id = (
         ${selector}
       )
       RETURNING id, conversion_id, target_index, method, url, body, entity_type, entity_id, channel, payload_json, attempts, lease_token`,
    bindings,
  );
}

type ScopeResolution = { kind: "ignore"; reason: "empty_set" } | { kind: "use"; scope: OutboxScope };

/** 批量受限范围解析：显式空集合零工作（绝不退回全局）；single/multi 歧义与非法集合在 DB I/O 前拒绝。 */
function resolveOutboxScope(options: DrainPostbackOutboxOptions): ScopeResolution {
  if (options.conversionId !== undefined && (!options.conversionId || options.conversionId.length > 512))
    throw new Error("Invalid outbox conversion scope");
  if (options.conversionIds !== undefined) {
    if (!Array.isArray(options.conversionIds)) throw new Error("conversionIds must be an array");
    if (options.conversionId !== undefined) throw new Error("conversionId and conversionIds are mutually exclusive");
    if (options.conversionIds.length > MAX_SCOPE_IDS) throw new Error("conversionIds exceeds " + MAX_SCOPE_IDS);
    const ids: string[] = [];
    for (const raw of options.conversionIds) {
      if (typeof raw !== "string" || raw.length === 0 || raw.length > 512)
        throw new Error("invalid conversion id in scope");
      if (!ids.includes(raw)) ids.push(raw);
    }
    if (ids.length === 0) return { kind: "ignore", reason: "empty_set" };
    return { kind: "use", scope: { kind: "set", ids } };
  }
  if (options.conversionId !== undefined) return { kind: "use", scope: { kind: "single", id: options.conversionId } };
  return { kind: "use", scope: { kind: "global" } };
}

function clampBudgetMs(budgetMs: number | undefined): number {
  if (budgetMs === undefined) return Infinity;
  return Number.isFinite(budgetMs) ? Math.min(25_000, Math.max(0, budgetMs)) : 0;
}

function clampTimeoutMs(timeoutMs: number | undefined): number {
  return Number.isFinite(timeoutMs)
    ? Math.min(Math.max(timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), 600_000)
    : DEFAULT_TIMEOUT_MS;
}

function clampMaxItems(maxItems: number | undefined): number {
  const resolved = maxItems ?? MAX_DRAIN_ITEMS;
  return Number.isFinite(resolved) ? Math.min(Math.max(Math.trunc(resolved), 0), MAX_DRAIN_ITEMS) : 0;
}

function summarizeDrainResults(results: PostbackResult[]): DrainPostbackOutboxResult {
  return {
    attempted: results.length,
    delivered: results.filter((item) => item.queueState === "delivered").length,
    failed: results.filter((item) => item.queueState === "failed").length,
    deferred: results.filter((item) => item.queueState === "deferred" || item.queueState === "lease_lost").length,
    results,
  };
}

async function loadConversionIdentities(
  db: D1Database,
  conversionIds: string[],
): Promise<
  Map<
    string,
    {
      clickId: string | null;
      status: string | null;
      revenue: number | null;
      payout: number | null;
      currency: string | null;
    }
  >
> {
  const unique = [...new Set(conversionIds.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const rows = await chunkedInQuery<{
    conversion_id: string;
    click_id: string | null;
    status: string | null;
    revenue: number | null;
    payout: number | null;
    currency: string | null;
  }>(
    db,
    (placeholders) =>
      `SELECT conversion_id, click_id, status, revenue, payout, currency
         FROM conversions WHERE conversion_id IN (${placeholders})`,
    unique,
  );
  return new Map(
    rows.map((row) => [
      row.conversion_id,
      {
        clickId: row.click_id ?? null,
        status: row.status ?? null,
        revenue: row.revenue == null ? null : Number(row.revenue),
        payout: row.payout == null ? null : Number(row.payout),
        currency: row.currency ?? null,
      },
    ]),
  );
}

export async function drainPostbackOutbox(
  db: D1Database,
  options: DrainPostbackOutboxOptions = {},
): Promise<DrainPostbackOutboxResult> {
  const now = options.now ?? Date.now;
  const scoped = resolveOutboxScope(options);
  if (scoped.kind === "ignore") return { attempted: 0, delivered: 0, failed: 0, deferred: 0, results: [] };
  const scope = scoped.scope;
  const budgetMs = clampBudgetMs(options.budgetMs);
  const deadline = now() + budgetMs;
  const timeoutMs = clampTimeoutMs(options.timeoutMs);
  const maxItems = clampMaxItems(options.maxItems);
  const claimed: OutboxRow[] = [];

  for (let index = 0; index < maxItems; index += 1) {
    const claimAt = now();
    if (claimAt >= deadline) break;
    const row = await claimOne(
      db,
      options.now ? claimAt : undefined,
      Number.isFinite(budgetMs) ? budgetMs + timeoutMs : timeoutMs,
      scope,
    );
    if (!row) break;
    claimed.push(row);
  }

  const deliveryResults = await Promise.all(
    claimed.map((row): Promise<PostbackResult> =>
      deliverOutboxRow(db, row, {
        timeoutMs,
        deadline,
        now,
        deterministic: options.now !== undefined,
        macroContextFallback: options.macroContextFallback,
        baseRetryDelayMs: options.baseRetryDelayMs,
        capiEnv: options.capiEnv,
        fetchImpl: options.fetchImpl,
        useHostBreaker: options.useHostBreaker,
      }),
    ),
  );
  if (claimed.length === 0) return summarizeDrainResults([]);
  let identities = new Map<
    string,
    {
      clickId: string | null;
      status: string | null;
      revenue: number | null;
      payout: number | null;
      currency: string | null;
    }
  >();
  try {
    identities = await loadConversionIdentities(
      db,
      claimed.map((row) => row.conversion_id),
    );
  } catch {
    /* Delivery already settled; identity lookup only enriches audit logs. */
  }
  const results = deliveryResults.map((result, index) => {
    const row = claimed[index];
    const identity = identities.get(row.conversion_id);
    return {
      ...result,
      conversionId: row.conversion_id,
      targetIndex: row.target_index,
      clickId: identity?.clickId ?? null,
      conversionStatus: identity?.status ?? null,
      revenue: identity?.revenue ?? null,
      payout: identity?.payout ?? null,
      currency: identity?.currency ?? null,
    };
  });

  return summarizeDrainResults(results);
}
