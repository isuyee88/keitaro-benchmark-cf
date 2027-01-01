/**
 * placement-behavior-report.ts —— 将 D1 `placement_stats` 的落地页行为遥测（停留时长、浏览深度、
 * Offer 触达、有效交互、LP 点击、缩放率）按报表维度合并到 `/api/report/over` 分组行。
 */
import { queryAll, type DbLike } from "../infra/db";
import type { GroupedRow, ReportFilters } from "./report";

export interface PlacementBehaviorMetrics {
  avgDwellMs?: number;
  avgScrollPct?: number;
  scrollOffer1Rate?: number;
  interactiveRate?: number;
  lpCtr?: number;
  zoomRate?: number;
  behaviorSamples?: number;
}

const BEHAVIOR_SUPPORTED_DIMS = new Set(["campaignId", "subId1", "subId2"]);

function canAttachBehavior(dims: readonly string[]): boolean {
  return dims.length > 0 && dims.includes("campaignId") && dims.every((d) => BEHAVIOR_SUPPORTED_DIMS.has(d));
}

function ratio4(num: number, denom: number): number {
  return denom > 0 ? Math.round((num / denom) * 10_000) / 10_000 : 0;
}

interface RawBehaviorRow {
  campaign_id: string;
  site_id: string;
  denom: number;
  dwell_ms: number;
  interactive: number;
  offer1: number;
  lp_clicks: number;
  scroll_pct: number;
  zoom_visitors: number;
}

function toBehaviorMetrics(r: RawBehaviorRow, denom: number): PlacementBehaviorMetrics {
  const n = (v: unknown) => Number(v) || 0;
  return {
    avgDwellMs: Math.round(n(r.dwell_ms) / denom),
    avgScrollPct: ratio4(n(r.scroll_pct) / 100, denom),
    scrollOffer1Rate: ratio4(n(r.offer1), denom),
    interactiveRate: ratio4(n(r.interactive), denom),
    lpCtr: ratio4(n(r.lp_clicks), denom),
    zoomRate: ratio4(n(r.zoom_visitors), denom),
    behaviorSamples: denom,
  };
}

/** 查询 D1 `placement_stats` 并按请求 `dims` 聚合行为指标，返回 `JSON.stringify(values)` → 指标映射。 */
export async function loadPlacementBehaviorGrouped(
  db: DbLike | undefined,
  dims: readonly string[],
  filters: ReportFilters = {},
): Promise<Map<string, PlacementBehaviorMetrics>> {
  const out = new Map<string, PlacementBehaviorMetrics>();
  if (!db || !canAttachBehavior(dims)) return out;

  const groupBySite = dims.includes("subId1") || dims.includes("subId2");
  const whereSql = filters.campaignId ? "WHERE campaign_id = ?" : "";
  const params = filters.campaignId ? [filters.campaignId] : [];
  const groupSql = groupBySite ? "GROUP BY campaign_id, site_id" : "GROUP BY campaign_id";
  const siteSelect = groupBySite ? "site_id" : "'' AS site_id";

  try {
    const rows = await queryAll<RawBehaviorRow>(
      db,
      `SELECT campaign_id, ${siteSelect},
              SUM(CASE WHEN unique_clicks > 0 THEN unique_clicks ELSE clicks END) AS denom,
              SUM(total_active_dwell_ms) AS dwell_ms,
              SUM(interactive_visitors) AS interactive,
              SUM(scroll_to_offer1_count) AS offer1,
              SUM(lp_clicks) AS lp_clicks,
              SUM(total_max_scroll_pct) AS scroll_pct,
              SUM(zoom_visitors) AS zoom_visitors
         FROM placement_stats
        ${whereSql}
        ${groupSql}`,
      params,
    );
    for (const r of rows) {
      const denom = Number(r.denom) || 0;
      if (denom <= 0) continue;
      const values = dims.map((d) => (d === "campaignId" ? String(r.campaign_id) : String(r.site_id)));
      out.set(JSON.stringify(values), toBehaviorMetrics(r, denom));
    }
  } catch {
    // 兼容未迁移测试库或缺失表时静默降级，不影响主报表返回。
  }
  return out;
}

/** 将行为指标映射合并进 `/api/report/over` 分组行（只附加已有行，不新增孤立行）。 */
export function mergeBehaviorIntoGroupedRows(
  rows: GroupedRow[],
  behaviorByKey: ReadonlyMap<string, PlacementBehaviorMetrics>,
): GroupedRow[] {
  if (behaviorByKey.size === 0 || rows.length === 0) return rows;
  return rows.map((row) => {
    const metrics = behaviorByKey.get(JSON.stringify(row.values));
    return metrics ? { ...row, ...metrics } : row;
  });
}
