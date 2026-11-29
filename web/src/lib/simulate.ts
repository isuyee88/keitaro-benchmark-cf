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
  /** #530：单值模拟输入（Source/Keyword/Sub ID 1/受限任意 query parameters）。 */
  source?: string;
  keyword?: string;
  subId1?: string;
  parameters?: Record<string, string>;
}

export const MAX_SIM_PARAMS = 100;
export const SIM_PARAM_VALUE_MAX = 2048;
const SIM_PARAM_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type ParametersParseResult = { ok: true; value: Record<string, string> } | { ok: false; message: string };

/** 文本域（每行 key=value）→ 单值参数对象；键名/值长度/总数与服务端一致受限。
 * 键与值两侧 trim（保留内部空格与内部 '='，仅首个 '=' 分隔）。 */
export function parseParameters(raw: string): ParametersParseResult {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > MAX_SIM_PARAMS) {
    return { ok: false, message: `At most ${MAX_SIM_PARAMS} parameters.` };
  }
  const out: Record<string, string> = {};
  for (const line of lines) {
    const eq = line.indexOf("=");
    if (eq <= 0) return { ok: false, message: `Invalid parameter line: ${line}` };
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!SIM_PARAM_KEY_RE.test(key)) return { ok: false, message: `Invalid parameter name: ${key}` };
    if (value.length > SIM_PARAM_VALUE_MAX) return { ok: false, message: `Parameter value too long: ${key}` };
    out[key] = value;
  }
  return { ok: true, value: out };
}

export function simulateTraffic(input: SimulateInput): Promise<{ ok: true; result: SimulateResult }> {
  return apiFetch("/api/admin/simulate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}
