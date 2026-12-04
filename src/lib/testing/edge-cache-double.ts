import { resetEdgeCacheL0 } from "../edge-cache";

// Test double seam for src/lib/edge-cache.ts: tests keep their KV-shaped cache doubles and route them
// through a mocked edgeCache(). Use inside env literals as `...withEdgeCache(kv)` (spreads nothing into env).
// Each test file mocks "edge-cache" to return `edgeCacheDouble.kv` and resets it in afterEach.
export const edgeCacheDouble: { kv: unknown } = { kv: undefined };

export function withEdgeCache(kv: unknown): Record<string, never> {
  edgeCacheDouble.kv = kv;
  return {};
}

export function resetEdgeCache(): void {
  edgeCacheDouble.kv = undefined;
  resetEdgeCacheL0();
}
