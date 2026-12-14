/**
 * src/lib/click-kernel-store.ts —— Phase 3 单键编译快照 KV 读写层与 Campaign 灰度门控。
 *
 * 架构不变量：
 * - KV 读写一律经 `src/infra/cache`（`readKvJson` / `writeKvJson`），禁止散落裸调用；
 * - TTL：由调用方传入生效 TTL（版本化内容键用 contentWriteTtlSeconds；默认 3600s）；
 * - 损坏快照绝不污染 L0 memo，安全降级返回 `source: "miss"`。
 */
import { clickKernelBundleSchema, type ClickKernelBundle } from "../core/click-kernel";
import { TieredCache, readKvJson, writeKvJson, type KvLike } from "../infra/cache";
import { CACHE_L0_MAX_ENTRIES, CACHE_L0_TTL_MS } from "./tiered-cache";

export const CLICK_KERNEL_BUNDLE_PREFIX = "bundle:v1";
const DEFAULT_BUNDLE_TTL_SECONDS = 3600;

const bundleL0 = new TieredCache<string, ClickKernelBundle | null>({
  ttlMs: CACHE_L0_TTL_MS,
  maxEntries: CACHE_L0_MAX_ENTRIES,
});

export function resetClickKernelBundleL0(): void {
  bundleL0.invalidateAll();
}

export function clickKernelBundleKey(epoch: string, campaignId: string): string {
  return `${CLICK_KERNEL_BUNDLE_PREFIX}:${epoch}:${campaignId}`;
}

export interface BundleReadResult {
  source: "memo" | "kv" | "miss";
  bundle: ClickKernelBundle | null;
}

export interface BundleReadOptions {
  /** KV 边缘缓存 TTL（秒）；缺省按平台默认 60s。key 含 epoch，调长不引入跨版本陈旧。 */
  cacheTtlSeconds?: number;
  /** L0（isolate memo）TTL 覆盖（毫秒）；缺省用 TieredCache 的 15s。 */
  l0TtlMs?: number;
}

export async function publishClickKernelBundle(
  kv: KvLike | null | undefined,
  bundle: ClickKernelBundle,
  ttlSeconds = DEFAULT_BUNDLE_TTL_SECONDS,
): Promise<boolean> {
  const parsed = clickKernelBundleSchema.safeParse(bundle);
  if (!parsed.success) return false;
  const key = clickKernelBundleKey(parsed.data.epoch, parsed.data.campaignId);
  const ok = await writeKvJson(kv, key, parsed.data, ttlSeconds);
  if (ok) bundleL0.set(key, parsed.data);
  return ok;
}

export async function readClickKernelBundleCached(
  kv: KvLike | null | undefined,
  epoch: string,
  campaignId: string,
  options: BundleReadOptions = {},
): Promise<BundleReadResult> {
  if (!epoch || !campaignId) return { source: "miss", bundle: null };
  const key = clickKernelBundleKey(epoch, campaignId);
  let ranLoader = false;
  const loaded = await bundleL0.get(
    key,
    async () => {
      ranLoader = true;
      if (!kv) return null;
      const raw = await readKvJson<unknown>(
        kv,
        key,
        options.cacheTtlSeconds ? { cacheTtl: options.cacheTtlSeconds } : undefined,
      );
      if (raw === null) return null;
      const parsed = clickKernelBundleSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },
    options.l0TtlMs ? { ttlMs: options.l0TtlMs } : undefined,
  );
  if (!loaded) {
    bundleL0.invalidate(key);
    return { source: "miss", bundle: null };
  }
  return { source: ranLoader ? "kv" : "memo", bundle: loaded };
}

export interface ClickKernelCanaryEnv {
  CLICK_KERNEL_MODE?: string;
  CLICK_KERNEL_CANARY_CAMPAIGNS?: string;
}

export function parseCanaryCampaignIds(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (id) seen.add(id);
  }
  return Array.from(seen);
}

export function shouldUseClickKernelCanary(env: ClickKernelCanaryEnv | undefined, campaignId: string): boolean {
  if (!campaignId) return false;
  const mode = String(env?.CLICK_KERNEL_MODE ?? "off")
    .trim()
    .toLowerCase();
  if (mode !== "canary") return false;
  const ids = parseCanaryCampaignIds(env?.CLICK_KERNEL_CANARY_CAMPAIGNS);
  return ids.includes("*") || ids.includes(campaignId);
}
