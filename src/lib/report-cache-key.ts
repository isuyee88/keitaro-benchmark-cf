import { clickAeDataset } from "./ae-dataset";
import { sha256HexText } from "./crypto-primitives";

const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively canonicalizes JSON-serializable values so plain objects have
 * lexicographically sorted keys and omitted `undefined` entries.
 */
export function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalizeJsonValue(item));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = value[key];
      if (entry !== undefined) out[key] = canonicalizeJsonValue(entry);
    }
    return out;
  }
  return value;
}

/**
 * #977(S4) 报表缓存键稳定化：将秒/毫秒级 ISO 时间戳按 60 秒向下对齐到整分，
 * 避免同一分钟内连续刷新 Dashboard / Trends / Report 时因 `since_iso` 相差几秒导致缓存键全 miss、反复打 AE SQL。
 * 整小时/整天边界（如 00:00:00.000Z）对齐后保持原值，不影响精确历史窗口。
 * 同时递归规范化数组与普通对象（键字典序排序、剔除 undefined），避免参数顺序差异导致缓存击穿。
 */
export function bucketCacheTimestamp(value: unknown, bucketMs = 60_000): unknown {
  if (typeof value === "string" && ISO_TS_RE.test(value)) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(Math.floor(ms / bucketMs) * bucketMs).toISOString();
  }
  if (Array.isArray(value)) return value.map((v) => bucketCacheTimestamp(v, bucketMs));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = value[key];
      if (entry !== undefined) out[key] = bucketCacheTimestamp(entry, bucketMs);
    }
    return out;
  }
  return value;
}

export async function stableJsonHash(value: unknown): Promise<string> {
  return sha256HexText(JSON.stringify(canonicalizeJsonValue(value)));
}

/** Bounded ASCII keys include environment and dataset even when KV is shared. */
export async function reportCacheKey(scope: string, environment: string | undefined, values: unknown): Promise<string> {
  const normalized = bucketCacheTimestamp(values);
  return `stats:v7:${scope}:${await stableJsonHash([environment ?? "production", clickAeDataset(environment), normalized])}`;
}
