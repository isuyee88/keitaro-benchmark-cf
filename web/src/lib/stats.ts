import { apiFetch } from "./api";

// G7 汇总契约（src/routes/stats.ts）：点击走 AE 加权，转化/收入走 D1 approved。
export interface Summary {
  since: string;
  clicks: number;
  uniques: number;
  conversions: number;
  rejected: number;
  revenue: number;
  payout: number;
  conversionRate: number;
}

interface RawSummary extends Summary {
  ok: true;
}

export async function fetchSummary(sinceIso: string): Promise<Summary> {
  const qs = new URLSearchParams({ since_iso: sinceIso });
  return apiFetch<RawSummary>(`/api/stats/summary?${qs.toString()}`);
}
