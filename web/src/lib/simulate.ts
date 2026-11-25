// simulate.ts（web）—— Admin Simulate traffic 客户端。
import { apiFetch } from "./api";

export interface SimulateReputation {
  ipClass: "clean" | "hosting" | "abuse" | "vpn" | "tor" | "unclassified";
  proxy: boolean;
  score: number;
  reasons: string[];
  sources: string[];
  trust: boolean;
}

export interface SimulateResult {
  httpStatus: number;
  destination: string | null;
  flowId: string | null;
  offerId: string | null;
  landingId: string | null;
  clickId: string | null;
  type: string | null;
  isBot: boolean | null;
  unique: boolean | null;
  streamUnique: boolean | null;
  globalUnique: boolean | null;
  reputation: SimulateReputation | null;
  /** asserted IP 无 request.cf；ASN 名单未参与判断。 */
  asnEvaluated: false;
}

export interface SimulateInput {
  campaignId: string;
  ip: string;
  userAgent?: string;
  referrer?: string;
  language?: string;
}

export function simulateTraffic(input: SimulateInput): Promise<{ ok: true; result: SimulateResult }> {
  return apiFetch("/api/admin/simulate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}
