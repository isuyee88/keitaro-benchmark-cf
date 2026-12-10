/**
 * sources/connector/normalize.ts —— 流量源报表行通用归一辅助（去重 + 降低各适配器圈复杂度）。
 */
import type { SourceCostRecord } from "./types";

export function toNum(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "string") {
    const cleaned = v
      .trim()
      .replace(/[$€£¥,\s]/g, "")
      .replace(/^[A-Za-z]{3}(?=[+-]?\d)/, "")
      .replace(/[A-Za-z]{3}$/, "");
    if (!cleaned) return 0;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function toStr(v: unknown): string {
  return v == null ? "" : String(v).trim();
}

export function pickFirst(row: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const v = row[key];
    if (v !== undefined && v !== null && String(v).trim() !== "") return v;
  }
  return undefined;
}

export function extractArrayRows(payload: unknown, keys: readonly string[]): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  if (!payload || typeof payload !== "object") return [];
  const obj = payload as Record<string, unknown>;
  for (const key of keys) {
    const val = obj[key];
    if (Array.isArray(val)) return val.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  }
  return [];
}

export interface RowFieldMapping {
  campaignId: readonly string[];
  campaignName?: readonly string[];
  date: readonly string[];
  clicks: readonly string[];
  impressions?: readonly string[];
  spend: readonly string[];
  zoneId?: readonly string[];
}

function optStr(row: Record<string, unknown>, keys?: readonly string[]): string | undefined {
  if (!keys) return undefined;
  const val = toStr(pickFirst(row, keys));
  return val || undefined;
}

export function normalizeCostRow(
  row: Record<string, unknown>,
  mapping: RowFieldMapping,
  fallbackDate: string,
  currency: string,
): SourceCostRecord | null {
  const externalCampaignId = toStr(pickFirst(row, mapping.campaignId));
  const externalCampaignName = optStr(row, mapping.campaignName);
  const clicks = Math.max(0, Math.round(toNum(pickFirst(row, mapping.clicks))));
  const spend = Math.max(0, toNum(pickFirst(row, mapping.spend)));
  if (!externalCampaignId && !externalCampaignName && spend === 0 && clicks === 0) return null;

  const date = toStr(pickFirst(row, mapping.date)).slice(0, 10) || fallbackDate;
  const impressions = mapping.impressions ? Math.round(toNum(pickFirst(row, mapping.impressions))) : 0;
  const zoneId = optStr(row, mapping.zoneId);
  const rec: SourceCostRecord = {
    date,
    externalCampaignId: externalCampaignId || externalCampaignName || "default",
    clicks,
    spend,
    currency,
    cpc: clicks > 0 ? Number((spend / clicks).toFixed(6)) : 0,
  };
  if (externalCampaignName) rec.externalCampaignName = externalCampaignName;
  if (zoneId) rec.zoneId = zoneId;
  if (impressions > 0) rec.impressions = impressions;
  return rec;
}
