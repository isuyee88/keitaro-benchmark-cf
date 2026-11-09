import { apiFetch } from "./api";

// G7 汇总契约（src/routes/stats.ts）：点击/成本走 AE 加权，转化/收入走 D1 approved。
export interface Summary {
  since: string;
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

export async function fetchSummary(sinceIso: string, untilIso?: string): Promise<Summary> {
  const qs = new URLSearchParams({ since_iso: sinceIso });
  if (untilIso) qs.set("until_iso", untilIso);
  return apiFetch<RawSummary>(`/api/stats/summary?${qs.toString()}`);
}
