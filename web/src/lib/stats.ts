import { apiFetch } from "./api";

// G7 汇总契约（src/routes/stats.ts）：点击/成本走 AE 加权，转化/收入走 D1 approved。
// #346 币种携带：currencies = 窗口内 DISTINCT currency（去重排序）；多币种时合计是
// 「混算」值（服务端不做静默换汇，汇率源待用户决策），UI 需提示。
export interface CurrencyBreakdownRow {
  currency: string;
  conversions: number;
  sales?: number;
  leads?: number;
  rejected?: number;
  revenue: number;
  payout: number;
}

export interface Summary {
  since: string;
  until?: string;
  campaignId?: string;
  clicks: number;
  uniques: number;
  conversions: number;
  rejected: number;
  cost: number;
  revenue: number;
  payout: number;
  profit: number;
  roi: number;
  conversionRate: number;
  ttbAvg?: number;
  ttfbP50?: number;
  ttfbP75?: number;
  lcpP75?: number;
  clsP75?: number;
  inpP75?: number;
  fcpP75?: number;
  rumSamples?: number;
  currencies?: string[];
  currencyBreakdown?: CurrencyBreakdownRow[];
}

interface RawSummary extends Summary {
  ok: true;
}

export async function fetchSummary(
  sinceIso: string,
  options: { untilIso?: string; campaignId?: string } = {},
): Promise<Summary> {
  const qs = new URLSearchParams({ since_iso: sinceIso });
  if (options.untilIso) qs.set("until_iso", options.untilIso);
  if (options.campaignId) qs.set("campaign_id", options.campaignId);
  return apiFetch<RawSummary>(`/api/stats/summary?${qs.toString()}`);
}
