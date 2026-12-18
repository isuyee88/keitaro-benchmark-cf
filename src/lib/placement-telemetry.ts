/**
 * placement-telemetry.ts —— #1554 /t/e 前端行为遥测校验、削峰入队与 D1 placement_stats 幂等聚合。
 *
 * 设计要点：
 * - 热路径（/t/e）：HMAC-SHA256 校验 click_id 签名 → 写入 Cloudflare Queues（失败或未绑定时由调用方 waitUntil 降级直写）。
 * - 消费者（handlePlacementTelemetryQueue）：基于 event_id 插入 placement_telemetry_dedup 做幂等去重，
 *   再按 (campaign_id, site_id) 原子 UPSERT 累加点击、活跃停留、交互率、滚动到达 #1 Offer、LP CTR 与 S2S 转化。
 */
import { z } from "zod";
import { executeBatch, executeSql, prepareStmt, queryOne, type DbLike } from "../infra/db";
import type { Env } from "../types";

export const placementTelemetryEventSchema = z.object({
  eventId: z.string().min(1).max(128),
  clickId: z.string().min(1).max(128),
  sig: z.string().min(1).max(128),
  campaignId: z.string().min(1).max(64),
  siteId: z.string().min(1).max(128),
  sourceId: z.string().max(64).default(""),
  eventType: z.enum(["pageview", "engagement", "scroll_offer1", "lp_click", "conversion"]),
  dwellMs: z.number().min(0).max(3_600_000).default(0),
  interacted: z.boolean().default(false),
  spend: z.number().min(0).max(1_000_000).default(0),
  revenue: z.number().min(0).max(1_000_000).default(0),
  payout: z.number().min(0).max(100_000).optional(),
  exp: z.number().int().positive().optional(),
  ts: z.number().int().positive().optional(),
});

export type PlacementTelemetryEvent = z.infer<typeof placementTelemetryEventSchema>;

async function computeHmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 对 clickId + campaignId + siteId（可选 exp 过期时间戳）生成 HMAC-SHA256 签名。 */
export async function signTelemetryClickId(
  secret: string,
  clickId: string,
  campaignId: string,
  siteId: string,
  exp?: number,
): Promise<string> {
  const payload =
    exp !== undefined ? `${clickId}:${campaignId}:${siteId}:${exp}` : `${clickId}:${campaignId}:${siteId}`;
  return computeHmacHex(secret, payload);
}

/** 常量时间校验遥测事件签名与可选 exp 防重放有效期。 */
export async function verifyTelemetryClickId(
  secret: string,
  clickId: string,
  campaignId: string,
  siteId: string,
  signature: string,
  exp?: number,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!secret || !signature) return false;
  if (exp !== undefined && exp < nowMs) return false;
  const expected = await signTelemetryClickId(secret, clickId, campaignId, siteId, exp);
  return timingSafeEqual(expected, signature.toLowerCase());
}

const DEDUP_INSERT_SQL = `INSERT OR IGNORE INTO placement_telemetry_dedup (event_id, campaign_id, site_id, event_type, received_at)
VALUES (?, ?, ?, ?, ?)`;

const UPSERT_STATS_SQL = `INSERT INTO placement_stats (
  campaign_id, site_id, source_id,
  clicks, unique_clicks, interactive_visitors, total_active_dwell_ms,
  scroll_to_offer1_count, lp_clicks, conversions, spend, revenue, avg_payout,
  updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(campaign_id, site_id) DO UPDATE SET
  source_id = CASE WHEN excluded.source_id <> '' THEN excluded.source_id ELSE placement_stats.source_id END,
  clicks = placement_stats.clicks + excluded.clicks,
  unique_clicks = placement_stats.unique_clicks + excluded.unique_clicks,
  interactive_visitors = placement_stats.interactive_visitors + excluded.interactive_visitors,
  total_active_dwell_ms = placement_stats.total_active_dwell_ms + excluded.total_active_dwell_ms,
  scroll_to_offer1_count = placement_stats.scroll_to_offer1_count + excluded.scroll_to_offer1_count,
  lp_clicks = placement_stats.lp_clicks + excluded.lp_clicks,
  conversions = placement_stats.conversions + excluded.conversions,
  spend = placement_stats.spend + excluded.spend,
  revenue = placement_stats.revenue + excluded.revenue,
  avg_payout = CASE
    WHEN excluded.avg_payout > 0 AND placement_stats.avg_payout <= 0 THEN excluded.avg_payout
    WHEN excluded.avg_payout > 0 AND placement_stats.conversions + excluded.conversions > 0
      THEN (placement_stats.avg_payout * placement_stats.conversions + excluded.avg_payout) / (placement_stats.conversions + excluded.conversions)
    ELSE placement_stats.avg_payout
  END,
  updated_at = excluded.updated_at`;

interface PlacementDelta {
  campaignId: string;
  siteId: string;
  sourceId: string;
  clicks: number;
  uniqueClicks: number;
  interactiveVisitors: number;
  totalActiveDwellMs: number;
  scrollToOffer1Count: number;
  lpClicks: number;
  conversions: number;
  spend: number;
  revenue: number;
  payoutSample: number;
}

function createEmptyDelta(evt: PlacementTelemetryEvent): PlacementDelta {
  return {
    campaignId: evt.campaignId,
    siteId: evt.siteId,
    sourceId: evt.sourceId || "",
    clicks: 0,
    uniqueClicks: 0,
    interactiveVisitors: 0,
    totalActiveDwellMs: 0,
    scrollToOffer1Count: 0,
    lpClicks: 0,
    conversions: 0,
    spend: 0,
    revenue: 0,
    payoutSample: 0,
  };
}

function applyEventToDelta(delta: PlacementDelta, evt: PlacementTelemetryEvent, allowClientSpend = false): void {
  if (evt.sourceId) delta.sourceId = evt.sourceId;
  if (allowClientSpend && evt.spend > 0) delta.spend += evt.spend;

  switch (evt.eventType) {
    case "pageview":
      delta.clicks += 1;
      delta.uniqueClicks += 1;
      break;
    case "engagement":
      delta.totalActiveDwellMs += Math.round(evt.dwellMs);
      if (evt.interacted) delta.interactiveVisitors += 1;
      break;
    case "scroll_offer1":
      delta.scrollToOffer1Count += 1;
      break;
    case "lp_click":
      delta.lpClicks += 1;
      break;
    case "conversion":
      delta.conversions += 1;
      delta.revenue += evt.revenue;
      delta.payoutSample =
        evt.payout && evt.payout > 0 ? evt.payout : evt.revenue > 0 ? evt.revenue : delta.payoutSample;
      break;
  }
}

/**
 * 批量幂等聚合遥测事件到 D1 `placement_stats`。
 * - 先对每条事件执行 `INSERT OR IGNORE INTO placement_telemetry_dedup`；
 * - 仅对本次新增（changes === 1）的事件做内存预聚合，再按 (campaign_id, site_id) 一次性 UPSERT，
 *   避免 Queue 重投造成重复累加，并最大限度减少 D1 写次数。
 */
async function runDedupBatch(
  db: DbLike,
  events: readonly PlacementTelemetryEvent[],
  nowMs: number,
): Promise<boolean[]> {
  if (typeof db.batch === "function" && events.length > 1) {
    const stmts = events.map((evt) =>
      prepareStmt(db, DEDUP_INSERT_SQL, [evt.eventId, evt.campaignId, evt.siteId, evt.eventType, evt.ts ?? nowMs]),
    );
    const results = await executeBatch<{ meta?: { changes?: number } }>(db, stmts);
    if (Array.isArray(results) && results.length === events.length) {
      return results.map((r) => Number(r?.meta?.changes ?? 0) > 0);
    }
  }
  const inserted: boolean[] = [];
  for (const evt of events) {
    const dedupRes = await executeSql(db, DEDUP_INSERT_SQL, [
      evt.eventId,
      evt.campaignId,
      evt.siteId,
      evt.eventType,
      evt.ts ?? nowMs,
    ]);
    inserted.push(dedupRes.changes > 0);
  }
  return inserted;
}

export async function ingestPlacementTelemetryBatch(
  db: DbLike,
  events: readonly PlacementTelemetryEvent[],
  nowMs = Date.now(),
  options: { allowClientSpend?: boolean } = {},
): Promise<{ accepted: number; deduplicated: number; upserted: number }> {
  if (events.length === 0) return { accepted: 0, deduplicated: 0, upserted: 0 };

  const allowClientSpend = options.allowClientSpend === true;
  const insertedFlags = await runDedupBatch(db, events, nowMs);
  const grouped = new Map<string, PlacementDelta>();
  let accepted = 0;
  let deduplicated = 0;

  for (let i = 0; i < events.length; i++) {
    if (!insertedFlags[i]) {
      deduplicated++;
      continue;
    }
    const evt = events[i];
    accepted++;
    const key = `${evt.campaignId}\0${evt.siteId}`;
    const delta = grouped.get(key) ?? createEmptyDelta(evt);
    applyEventToDelta(delta, evt, allowClientSpend);
    grouped.set(key, delta);
  }

  for (const delta of grouped.values()) {
    await executeSql(db, UPSERT_STATS_SQL, [
      delta.campaignId,
      delta.siteId,
      delta.sourceId,
      delta.clicks,
      delta.uniqueClicks,
      delta.interactiveVisitors,
      delta.totalActiveDwellMs,
      delta.scrollToOffer1Count,
      delta.lpClicks,
      delta.conversions,
      delta.spend,
      delta.revenue,
      delta.payoutSample,
    ]);
  }

  return { accepted, deduplicated, upserted: grouped.size };
}

/** 清理超过 retentionMs 的去重索引行，防止 dedup 表无限膨胀。 */
export async function prunePlacementTelemetryDedup(
  db: DbLike,
  retentionMs = 7 * 86_400_000,
  nowMs = Date.now(),
): Promise<number> {
  const cutoff = nowMs - retentionMs;
  const res = await executeSql(db, "DELETE FROM placement_telemetry_dedup WHERE received_at < ?", [cutoff]);
  return res.changes;
}

/** 轻量读取单个媒体位统计（用于调试/验证）。 */
export async function getPlacementStat(
  db: DbLike,
  campaignId: string,
  siteId: string,
): Promise<Record<string, unknown> | null> {
  return queryOne<Record<string, unknown>>(db, "SELECT * FROM placement_stats WHERE campaign_id = ? AND site_id = ?", [
    campaignId,
    siteId,
  ]);
}

/** Cloudflare Queue Consumer 入口：批量校验并幂等聚合遥测事件。 */
export async function handlePlacementTelemetryQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const validEvents: PlacementTelemetryEvent[] = [];
  const validMessages: Message<unknown>[] = [];

  for (const msg of batch.messages) {
    const parsed = placementTelemetryEventSchema.safeParse(msg.body);
    if (!parsed.success) {
      msg.ack();
      continue;
    }
    validEvents.push(parsed.data);
    validMessages.push(msg);
  }

  if (validEvents.length === 0) return;

  try {
    await ingestPlacementTelemetryBatch(env.DB, validEvents);
    for (const msg of validMessages) msg.ack();
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "placement-telemetry-queue-error",
        count: validEvents.length,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    for (const msg of validMessages) msg.retry();
  }
}
