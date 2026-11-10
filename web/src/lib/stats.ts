import { apiFetch } from "./api";

// G7 汇总契约（src/routes/stats.ts）：点击/成本走 AE 加权，转化/收入走 D1 approved。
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
