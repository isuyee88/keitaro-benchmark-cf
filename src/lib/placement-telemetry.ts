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
import { signTelemetryClickId, verifyTelemetryClickId } from "./placement-telemetry-sign";

export { signTelemetryClickId, verifyTelemetryClickId };

export const MICRO_ENGAGED_DWELL_MS = 15_000;
export const MICRO_ENGAGED_SCROLL_PCT = 40;

export const placementTelemetryEventSchema = z.object({
  eventId: z.string().min(1).max(128),
  clickId: z.string().min(1).max(128),
  sig: z.string().min(1).max(128),
  campaignId: z.string().min(1).max(64),
  siteId: z.string().min(1).max(128),
  sourceId: z.string().max(64).default(""),
  eventType: z.enum([
    "pageview",
    "engagement",
    "scroll_offer1",
    "lp_click",
    "conversion",
    "call_intent",
    "micro_engaged",
  ]),
  dwellMs: z.number().min(0).max(3_600_000).default(0),
  interacted: z.boolean().default(false),
  hasHumanInput: z.boolean().optional(),
  callIntent: z.boolean().optional(),
  microEngaged: z.boolean().optional(),
  scrolledOffer1: z.boolean().optional(),
  lpClicked: z.boolean().optional(),
  maxScrollPct: z.number().min(0).max(100).optional(),
  eventCount: z.number().int().min(0).max(10_000).optional(),
  zoomed: z.boolean().optional(),
  zoomCount: z.number().int().min(0).max(10_000).optional(),
  spend: z.number().min(0).max(1_000_000).default(0),
  revenue: z.number().min(0).max(1_000_000).default(0),
  payout: z.number().min(0).max(100_000).optional(),
  exp: z.number().int().positive().optional(),
  ts: z.number().int().positive().optional(),
});

/** 服务端复核微转化达标条件：活跃停留 >= 15s、最大滚动 >= 40%、且确认存在真实人类输入（event.isTrusted）。 */
export function isVerifiedMicroEngagement(
  evt: Pick<PlacementTelemetryEvent, "dwellMs" | "maxScrollPct" | "hasHumanInput">,
): boolean {
  return (
    evt.hasHumanInput === true &&
    evt.dwellMs >= MICRO_ENGAGED_DWELL_MS &&
    typeof evt.maxScrollPct === "number" &&
    evt.maxScrollPct >= MICRO_ENGAGED_SCROLL_PCT
  );
}

export type PlacementTelemetryEvent = z.infer<typeof placementTelemetryEventSchema>;

const DEDUP_INSERT_SQL = `INSERT OR IGNORE INTO placement_telemetry_dedup (event_id, campaign_id, site_id, event_type, received_at)
VALUES (?, ?, ?, ?, ?)`;

const UPSERT_STATS_SQL = `INSERT INTO placement_stats (
  campaign_id, site_id, source_id,
  clicks, unique_clicks, interactive_visitors, total_active_dwell_ms,
  scroll_to_offer1_count, lp_clicks, conversions, spend, revenue, avg_payout,
  total_max_scroll_pct, zoom_visitors, total_zoom_events,
  updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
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
  total_max_scroll_pct = placement_stats.total_max_scroll_pct + excluded.total_max_scroll_pct,
  zoom_visitors = placement_stats.zoom_visitors + excluded.zoom_visitors,
  total_zoom_events = placement_stats.total_zoom_events + excluded.total_zoom_events,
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
  totalMaxScrollPct: number;
  zoomVisitors: number;
  totalZoomEvents: number;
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
    totalMaxScrollPct: 0,
    zoomVisitors: 0,
    totalZoomEvents: 0,
  };
}

function isHumanInteractionEvent(evt: PlacementTelemetryEvent): boolean {
  if (evt.callIntent) return false;
  const humanBlocked = evt.hasHumanInput === false && !evt.lpClicked && !evt.zoomed;
  if (humanBlocked) return false;
  return Boolean(evt.interacted || (evt.eventCount ?? 0) > 0 || evt.zoomed || (evt.zoomCount ?? 0) > 0);
}

function applyZoomMetrics(delta: PlacementDelta, evt: PlacementTelemetryEvent): void {
  const zooms = Math.max(evt.zoomCount ?? 0, evt.zoomed ? 1 : 0);
  if (zooms > 0) {
    delta.zoomVisitors += 1;
    delta.totalZoomEvents += zooms;
  }
}

function applyEngagementEvent(delta: PlacementDelta, evt: PlacementTelemetryEvent): void {
  delta.totalActiveDwellMs += Math.round(evt.dwellMs);
  if (isHumanInteractionEvent(evt)) delta.interactiveVisitors += 1;
  if (evt.scrolledOffer1 || isVerifiedMicroEngagement(evt)) delta.scrollToOffer1Count += 1;
  if (evt.lpClicked) delta.lpClicks += 1;
  if (typeof evt.maxScrollPct === "number" && Number.isFinite(evt.maxScrollPct)) {
    delta.totalMaxScrollPct += Math.round(Math.min(100, Math.max(0, evt.maxScrollPct)));
  }
  applyZoomMetrics(delta, evt);
}

function applyConversionEvent(delta: PlacementDelta, evt: PlacementTelemetryEvent): void {
  delta.conversions += 1;
  delta.revenue += evt.revenue;
  if (evt.payout && evt.payout > 0) delta.payoutSample = evt.payout;
  else if (evt.revenue > 0) delta.payoutSample = evt.revenue;
}

const EVENT_HANDLERS: Record<
  PlacementTelemetryEvent["eventType"],
  (d: PlacementDelta, e: PlacementTelemetryEvent) => void
> = {
  pageview(delta) {
    delta.clicks += 1;
    delta.uniqueClicks += 1;
  },
  engagement: applyEngagementEvent,
  scroll_offer1(delta) {
    delta.scrollToOffer1Count += 1;
  },
  lp_click(delta) {
    delta.lpClicks += 1;
  },
  call_intent(delta, evt) {
    if (evt.hasHumanInput !== false) {
      delta.lpClicks += 1;
      delta.interactiveVisitors += 1;
    }
  },
  micro_engaged(delta, evt) {
    if (isVerifiedMicroEngagement(evt)) {
      delta.interactiveVisitors += 1;
      delta.scrollToOffer1Count += 1;
    }
  },
  conversion: applyConversionEvent,
};

function applyEventToDelta(delta: PlacementDelta, evt: PlacementTelemetryEvent, allowClientSpend = false): void {
  if (evt.sourceId) delta.sourceId = evt.sourceId;
  if (allowClientSpend && evt.spend > 0) delta.spend += evt.spend;
  EVENT_HANDLERS[evt.eventType](delta, evt);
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
      delta.totalMaxScrollPct,
      delta.zoomVisitors,
      delta.totalZoomEvents,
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
