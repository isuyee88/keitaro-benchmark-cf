// runtime-version-cache.ts —— #379 读侧 KV 缓存（运行版本，内容寻址、不可变 → 无失效风险）。
// loadFlowRuntimeVersion/loadLandingRuntimeVersion 以 (id, versionId) 精确定位；versionId 是内容哈希，
// 版本一旦写入即不可变。因此按 KV(key=(type,id,versionId)) 缓存缓存是全程正确的（无需失效）。
// 命中 KV≈5ms，miss 落到 D1≈170ms（#379 根因）。写失败降级读 D1（不回退错误、不抛）。
import type { KVNamespace } from "@cloudflare/workers-types";
import type { D1Database } from "@cloudflare/workers-types";
import { loadFlowRuntimeVersion, loadLandingRuntimeVersion } from "./runtime-versions";

const DEFAULT_TTL_SECONDS = 300;

export interface RuntimeCacheKV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

function key(type: string, id: string, versionId: string): string {
  return `rv:${type}:${id}:${versionId}`;
}

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** KV-first 读 flow 运行版本；miss 回退 D1 并回填 KV（写失败不阻断）。 */
export async function loadFlowRuntimeVersionCached(
  db: D1Database,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  flowId: string,
  flowVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
): Promise<ReturnType<typeof loadFlowRuntimeVersion>> {
  if (kv) {
    const cached = parse<Awaited<ReturnType<typeof loadFlowRuntimeVersion>>>(
      await kv.get(key("flow", flowId, flowVersionId)),
    );
    if (cached) return cached;
  }
  const row = await loadFlowRuntimeVersion(db, flowId, flowVersionId);
  if (row && kv) {
    await kv
      .put(key("flow", flowId, flowVersionId), JSON.stringify(row), { expirationTtl: ttlSeconds })
      .catch(() => {});
  }
  return row;
}

/** KV-first 读 landing 运行版本；同上。 */
export async function loadLandingRuntimeVersionCached(
  db: D1Database,
  kv: RuntimeCacheKV | KVNamespace | undefined,
  landingId: string,
  landingVersionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
): Promise<ReturnType<typeof loadLandingRuntimeVersion>> {
  if (kv) {
    const cached = parse<Awaited<ReturnType<typeof loadLandingRuntimeVersion>>>(
      await kv.get(key("landing", landingId, landingVersionId)),
    );
    if (cached) return cached;
  }
  const row = await loadLandingRuntimeVersion(db, landingId, landingVersionId);
  if (row && kv) {
    await kv
      .put(key("landing", landingId, landingVersionId), JSON.stringify(row), { expirationTtl: ttlSeconds })
      .catch(() => {});
  }
  return row;
}

export function runtimeVersionCacheKey(type: string, id: string, versionId: string): string {
  return key(type, id, versionId);
}
