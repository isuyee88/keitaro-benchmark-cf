import { clickAeDataset } from "./ae-dataset";

const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/**
 * #977(S4) 报表缓存键稳定化：将秒/毫秒级 ISO 时间戳按 60 秒向下对齐到整分，
 * 避免同一分钟内连续刷新 Dashboard / Trends / Report 时因 `since_iso` 相差几秒导致缓存键全 miss、反复打 AE SQL。
 * 整小时/整天边界（如 00:00:00.000Z）对齐后保持原值，不影响精确历史窗口。
 */
export function bucketCacheTimestamp(value: unknown, bucketMs = 60_000): unknown {
  if (typeof value === "string" && ISO_TS_RE.test(value)) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(Math.floor(ms / bucketMs) * bucketMs).toISOString();
  }
  if (Array.isArray(value)) return value.map((v) => bucketCacheTimestamp(v, bucketMs));
  return value;
}

export async function stableJsonHash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Bounded ASCII keys include environment and dataset even when KV is shared. */
export async function reportCacheKey(scope: string, environment: string | undefined, values: unknown): Promise<string> {
  const normalized = bucketCacheTimestamp(values);
  return `stats:v7:${scope}:${await stableJsonHash([environment ?? "production", clickAeDataset(environment), normalized])}`;
}
