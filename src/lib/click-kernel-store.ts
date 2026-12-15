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
  /**
   * memo=L0 命中；kv=冷读 KV 单键快照；compiled=L0 miss 时由调用方提供的 liveConfig 本地编译
   * （#1510，实测 <1ms，替代冷 colo 160–240ms 的跨区 KV 读）；miss=无可用快照。
   */
  source: "memo" | "kv" | "compiled" | "miss";
  bundle: ClickKernelBundle | null;
}

export interface BundleReadOptions {
  /** KV 边缘缓存 TTL（秒）；缺省按平台默认 60s。key 含 epoch，调长不引入跨版本陈旧。 */
  cacheTtlSeconds?: number;
  /** L0（isolate memo）TTL 覆盖（毫秒）；缺省用 TieredCache 的 15s。 */
  l0TtlMs?: number;
  /**
   * #1510：L0 miss 时的本地编译回退（仅当调用方已有与 epoch 同代的 liveConfig 时提供）。
   * 冷 isolate 首次点击不再为 ~1KB 预编译 bundle 付跨区 KV 读；编译结果回填 L0 并回报
   * `source: "compiled"`。抛错 / 返回 null / epoch 或 campaignId 不匹配时回退既有 KV 读取，
   * 保留 kv/miss 语义与损坏快照不污染 L0 的约束。
   */
  compile?: () => ClickKernelBundle | null;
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
  // L0 命中时 loader 不执行，保持 "memo"；loader 内按实际来源改写为 "compiled" 或 "kv"。
  let source: BundleReadResult["source"] = "memo";
  const loaded = await bundleL0.get(
    key,
    async () => {
      if (options.compile) {
        try {
          const compiled = options.compile();
          if (compiled) {
            const parsed = clickKernelBundleSchema.safeParse(compiled);
            // 只接受与本次 key 同代的快照：防止 liveConfig/epoch 错配污染 L0 或串代。
            if (parsed.success && parsed.data.epoch === epoch && parsed.data.campaignId === campaignId) {
              source = "compiled";
              return parsed.data;
            }
          }
        } catch {
          /* 本地编译失败不阻断点击：回退 KV（若可用）或 miss，由上层走旧选流兜底。 */
        }
      }
      source = "kv";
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
  return { source, bundle: loaded };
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
