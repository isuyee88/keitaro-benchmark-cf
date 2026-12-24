/**
 * src/lib/click-kernel-canary.ts —— Phase 3 点击热路径 0-D1 纯核灰度执行适配器。
 *
 * 契约：
 * - 仅当 `CLICK_KERNEL_MODE=canary` 且当前 Campaign 命中 `CLICK_KERNEL_CANARY_CAMPAIGNS` 白名单时接管选流；
 * - 同步执行零 D1/KV/AE 读写：将已缓存 `LiveConfig` 投影为单键 `ClickKernelBundle`，交由 `evaluateClickKernel` 纯核裁决；
 * - #1510：liveConfig 已加载时 L0 miss 直接本地编译 bundle（实测 c59 0.55ms / c61 0.11ms），不再为 ~1KB
 *   预编译快照付冷 colo 160–240ms 的跨区 KV 读；KV 单键快照仅作 liveConfig 不可用/编译失败时的回退；
 * - 支持紧急熔断列表 `CLICK_KERNEL_BLOCKED_OFFERS`（命中即 fail-closed 返回 `not_found`，0 超投）。
 */
import {
  FLAG_ABSENT_SENTINEL,
  compileClickKernelBundle,
  evaluateClickKernel,
  resolveClickKernelFlags,
  type ClickKernelBundle,
  type ClickKernelDecision,
  type ClickKernelRuntimeFlags,
  type FlagshipBindingLike,
  type FlagshipEvaluationContext,
  type FlagshipProviderPort,
} from "../core/click-kernel";
import type { NormalizedClickInput } from "./click-input";
import {
  parseCanaryCampaignIds,
  readClickKernelBundleCached,
  shouldUseClickKernelCanary,
  type BundleReadOptions,
  type ClickKernelCanaryEnv,
} from "./click-kernel-store";
import type { FlowConfig } from "./flow-config";
import type { FlowFilterDependencies } from "./flow-filter-runtime";
import type { LiveConfig } from "./live-config-cache";
import { TieredCache, type KvLike } from "../infra/cache";
import { contentKvCacheTtlSeconds, l0MemoTtlMs } from "./env-tuning";

export function resolveBundleEpochFromConfigReads(
  reads: Partial<Record<string, { state?: string; token?: string | null }>> | undefined,
): string | null {
  const version = reads?.version?.token?.trim();
  if (!version) return null;
  const epoch = reads?.epoch?.token?.trim();
  return epoch ? `${version}:${epoch}` : version;
}

export async function readCanaryBundleFromKv(
  kv: KvLike | null | undefined,
  campaignId: string,
  epoch?: string | null,
  options?: BundleReadOptions,
): Promise<{ source: "memo" | "kv" | "compiled" | "miss"; bundle: ClickKernelBundle | null }> {
  const targetEpoch = epoch?.trim();
  if (!targetEpoch) return { source: "miss", bundle: null };
  return readClickKernelBundleCached(kv, targetEpoch, campaignId, options);
}

export interface ClickKernelCanaryExecEnv extends ClickKernelCanaryEnv {
  CLICK_KERNEL_BLOCKED_OFFERS?: string;
  /** 覆盖聚合 flag 键名（默认 `click-kernel-routing`），无需改代码即可指向真实 flag。 */
  CLICK_KERNEL_FLAG_KEY?: string;
  /** 内容键 KV 读 cacheTtl（秒）；作为 kernel 快照 KV 读的边缘缓存 TTL。 */
  CLICK_CONFIG_KV_CACHE_TTL_SEC?: string;
  FLAGS?: FlagshipBindingLike;
}

export function parseBlockedOfferIds(raw: string | undefined): Set<string> {
  return new Set(parseCanaryCampaignIds(raw));
}

function normalizeKernelMode(raw: string | undefined): "off" | "shadow" | "canary" {
  const mode = (raw ?? "").trim().toLowerCase();
  if (mode === "canary" || mode === "shadow") return mode;
  return "off";
}

export function createFlagshipProvider(binding: FlagshipBindingLike | undefined): FlagshipProviderPort | null {
  if (!binding || typeof binding.getObjectDetails !== "function") return null;
  return {
    async getJsonFlag<T extends object>(
      key: string,
      context?: FlagshipEvaluationContext,
    ): Promise<{ found: true; value: T } | { found: false }> {
      const details = await binding.getObjectDetails<T>(key, FLAG_ABSENT_SENTINEL as unknown as T, {
        ...(context?.campaignId ? { campaignId: context.campaignId } : {}),
        ...(context?.host ? { host: context.host } : {}),
        ...(context?.country ? { country: context.country } : {}),
      });
      // 诚实判定：flag 缺失（errorCode）或 SDK 原样回传哨兵默认值 → 未真实命中。
      if (details.errorCode || details.value === FLAG_ABSENT_SENTINEL) {
        return { found: false };
      }
      return { found: true, value: details.value };
    },
  };
}

/** kernel 路由 flag 求值的 isolate memo 窗口（与 runtime-tunables 的 5s memo 一致）。 */
const KERNEL_FLAGS_MEMO_MS = 5_000;
/** 有界 LRU/单飞容量：不同 campaign/host/country 组合偶发并发时不无限增长。 */
const KERNEL_FLAGS_MEMO_MAX_ENTRIES = 64;

interface ResolvedClickKernelFlagsResult {
  source: "flagship" | "fallback";
  flags: ClickKernelRuntimeFlags;
}

/** 哨兵错误：阻断 TieredCache 缓存 env fallback（昂贵路径仅缓存真实 Flagship 命中）。 */
class FallbackFlagsNotCachedError extends Error {
  readonly result: ResolvedClickKernelFlagsResult;
  constructor(result: ResolvedClickKernelFlagsResult) {
    super("fallback_not_cached");
    this.result = result;
  }
}

/** 按 Flagship binding 实例 WeakMap 隔离 TieredCache（L0 LRU + Singleflight + 写栅栏）。 */
let kernelFlagsCaches = new WeakMap<object, TieredCache<string, ResolvedClickKernelFlagsResult>>();

function getKernelFlagsCache(binding: object): TieredCache<string, ResolvedClickKernelFlagsResult> {
  let cache = kernelFlagsCaches.get(binding);
  if (!cache) {
    cache = new TieredCache<string, ResolvedClickKernelFlagsResult>({
      ttlMs: KERNEL_FLAGS_MEMO_MS,
      maxEntries: KERNEL_FLAGS_MEMO_MAX_ENTRIES,
    });
    kernelFlagsCaches.set(binding, cache);
  }
  return cache;
}

/** 测试隔离用：替换 WeakMap 清空所有 binding 的 L0 与单飞，使在途旧求值结果不再影响后续调用。 */
export function resetClickKernelFlagsMemo(): void {
  kernelFlagsCaches = new WeakMap<object, TieredCache<string, ResolvedClickKernelFlagsResult>>();
}

export interface ClickKernelFlagsInput {
  env: ClickKernelCanaryExecEnv | undefined;
  campaignId: string;
  host?: string;
  country?: string;
  /** Flagship 求值超时（ms）；超时回退 env flags，后台在途求值完成后仍会回填 memo。 */
  flagTimeoutMs?: number;
}

/**
 * 冷 isolate 首次 Flagship `getObjectDetails` 会初始化 binding（生产实测 ~170–200ms），
 * 若在 select-flow 内 await 会把首击拖到 ~200ms；c59 的 canary 判定对 env fallback 与 Flagship
 * 当前值一致，因此设置短超时：超时先用 env fallback 完成选流，真实 Flagship 结果落地后回填 memo。
 */
export const KERNEL_FLAGS_TIMEOUT_MS = 25;

function kernelFlagsMemoKey(opts: ClickKernelFlagsInput): string {
  return [
    (opts.env?.CLICK_KERNEL_FLAG_KEY ?? "").trim() || "click-kernel-routing",
    opts.campaignId,
    opts.host ?? "",
    opts.country ?? "",
  ].join("|");
}

function resolveUncachedKernelFlags(opts: ClickKernelFlagsInput): Promise<ResolvedClickKernelFlagsResult> {
  return resolveClickKernelFlags({
    provider: createFlagshipProvider(opts.env?.FLAGS),
    envFallback: fallbackKernelFlags(opts.env),
    flagKey: opts.env?.CLICK_KERNEL_FLAG_KEY,
    context: {
      campaignId: opts.campaignId,
      ...(opts.host ? { host: opts.host } : {}),
      ...(opts.country ? { country: opts.country } : {}),
    },
  });
}

function fallbackKernelFlags(env: ClickKernelCanaryExecEnv | undefined): ClickKernelRuntimeFlags {
  return {
    mode: normalizeKernelMode(env?.CLICK_KERNEL_MODE),
    canaryCampaignIds: parseCanaryCampaignIds(env?.CLICK_KERNEL_CANARY_CAMPAIGNS),
    blockedOfferIds: parseCanaryCampaignIds(env?.CLICK_KERNEL_BLOCKED_OFFERS),
  };
}

function fallbackKernelFlagsResult(opts: ClickKernelFlagsInput): ResolvedClickKernelFlagsResult {
  return { source: "fallback", flags: fallbackKernelFlags(opts.env) };
}

function withFlagsTimeout(
  task: Promise<ResolvedClickKernelFlagsResult>,
  timeoutMs: number,
  fallback: ResolvedClickKernelFlagsResult,
): Promise<ResolvedClickKernelFlagsResult> {
  if (!(timeoutMs > 0)) return task;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    task,
    new Promise<ResolvedClickKernelFlagsResult>((resolve) => {
      timer = setTimeout(() => resolve(fallback), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export async function resolveRuntimeClickKernelFlags(
  opts: ClickKernelFlagsInput,
): Promise<ResolvedClickKernelFlagsResult> {
  const fallback = fallbackKernelFlagsResult(opts);
  const binding = opts.env?.FLAGS;
  if (!binding || typeof binding !== "object") return fallback;
  const cache = getKernelFlagsCache(binding);
  const key = kernelFlagsMemoKey(opts);
  const timeoutMs = opts.flagTimeoutMs ?? KERNEL_FLAGS_TIMEOUT_MS;
  // 只缓存真实 Flagship 命中（昂贵路径）；fallback 由 env 兜底，经哨兵错误阻断 TieredCache 回填。
  // 超时只影响本次调用（回退 env）；真实 Flagship 结果仍在后台完成并回填 L0（WeakMap + 写栅栏守卫）。
  const task = cache
    .get(key, async () => {
      const resolved = await resolveUncachedKernelFlags(opts);
      if (resolved.source !== "flagship") throw new FallbackFlagsNotCachedError(resolved);
      return resolved;
    })
    .catch((err: unknown) => {
      if (err instanceof FallbackFlagsNotCachedError) return err.result;
      throw err;
    });
  return withFlagsTimeout(task, timeoutMs, fallback);
}

export interface TrySelectCanaryInput {
  env: ClickKernelCanaryExecEnv | undefined;
  campaignId: string;
  clickId: string;
  liveConfig: LiveConfig | null | undefined;
  bundle?: ClickKernelBundle | null;
  input: NormalizedClickInput;
  flows: readonly FlowConfig[];
  filterDeps?: FlowFilterDependencies;
  resolvedFlags?: ClickKernelRuntimeFlags;
}

export interface CanaryKernelSelection {
  handled: true;
  decision: ClickKernelDecision;
  selectedFlow: FlowConfig | undefined;
}

function buildOfferSnapshots(live: NonNullable<LiveConfig>) {
  const uncapped =
    (
      live as {
        uncappedOffers?: Record<string, { offerId: string; url: string; status: string; redirectType?: string }>;
      }
    ).uncappedOffers ?? {};
  return Object.values(uncapped).map((o) => ({
    offerId: o.offerId,
    url: o.url,
    status: o.status,
    redirectType: (o.redirectType ?? "302") as "301" | "302" | "meta" | "js" | "remote" | "formsubmit" | "curl",
    capped: false,
  }));
}

function extractCampaignMeta(live: NonNullable<LiveConfig>) {
  const campaign = live.campaign as {
    state?: string;
    flowRotation?: "weighted" | "sequential" | "random";
    flow_rotation?: "weighted" | "sequential" | "random";
    defaultOfferId?: string | null;
    default_offer_id?: string | null;
    defaultSourceId?: string;
    default_source_id?: string;
  };
  const cfg = live.campaignConfig as {
    state?: string;
    flowRotation?: "weighted" | "sequential" | "random";
    defaultSourceId?: string;
  } | null;
  const topDefaultOfferId = (live as { defaultOfferId?: string | null }).defaultOfferId;
  return {
    state: cfg?.state ?? campaign.state ?? "active",
    flowRotation: cfg?.flowRotation ?? campaign.flowRotation ?? campaign.flow_rotation ?? "weighted",
    defaultOfferId: topDefaultOfferId ?? campaign.defaultOfferId ?? campaign.default_offer_id ?? null,
    defaultSourceId: cfg?.defaultSourceId ?? campaign.defaultSourceId ?? campaign.default_source_id ?? "",
  };
}

export function compileBundleFromLiveConfig(
  campaignId: string,
  epoch: string,
  live: NonNullable<LiveConfig>,
): ClickKernelBundle {
  const meta = extractCampaignMeta(live);
  return compileClickKernelBundle({
    campaignId,
    epoch,
    state: meta.state,
    flowRotation: meta.flowRotation,
    defaultOfferId: meta.defaultOfferId,
    defaultSourceId: meta.defaultSourceId,
    flows: live.flows ?? [],
    offers: buildOfferSnapshots(live),
  });
}

function shouldFallbackFromCanaryDecision(decision: ClickKernelDecision): boolean {
  if (decision.outcome !== "not_found") return false;
  // Capped offers (absent from `live.uncappedOffers`) and v2/independent flows (pools stored in
  // `flow_runtime_versions`, `offerId: null`) cannot be resolved inside the uncapped-only bundle;
  // fall back to Legacy rather than serving a false 404, while keeping kill-switch (`offer_blocked`)
  // and explicit inactive/capped decisions fail-closed (#1746 C3-1).
  return decision.reason === "offer_missing" || (decision.flowId !== null && decision.reason === "no_offer_target");
}

export function trySelectFlowWithClickKernel(opts: TrySelectCanaryInput): CanaryKernelSelection | null {
  const flags = opts.resolvedFlags;
  const enabled = flags
    ? flags.mode === "canary" &&
      (flags.canaryCampaignIds.includes("*") || flags.canaryCampaignIds.includes(opts.campaignId))
    : shouldUseClickKernelCanary(opts.env, opts.campaignId);
  if (!enabled) return null;
  const live = opts.liveConfig;
  if (!opts.bundle && !live?.campaign) return null;

  const bundle = opts.bundle ?? compileBundleFromLiveConfig(opts.campaignId, "canary", live!);
  const blockedOfferIds = flags
    ? new Set(flags.blockedOfferIds)
    : parseBlockedOfferIds(opts.env?.CLICK_KERNEL_BLOCKED_OFFERS);

  const decision = evaluateClickKernel(bundle, {
    clickId: opts.clickId,
    input: opts.input,
    filterDeps: opts.filterDeps,
    blockedOfferIds,
  });

  if (shouldFallbackFromCanaryDecision(decision)) return null;

  const selectedFlow =
    decision.outcome === "not_found" || !decision.flowId
      ? undefined
      : opts.flows.find((f) => f.flowId === decision.flowId);
  return { handled: true, decision, selectedFlow };
}

export async function trySelectFlowWithClickKernelFromKv(
  opts: Omit<TrySelectCanaryInput, "bundle" | "resolvedFlags"> & {
    kv: KvLike | null | undefined;
    epoch?: string | null;
    flagshipContext?: { host?: string; country?: string };
  },
): Promise<
  (CanaryKernelSelection & { bundleSource: "memo" | "kv" | "compiled"; flagSource: "flagship" | "fallback" }) | null
> {
  const resolved = await resolveRuntimeClickKernelFlags({
    env: opts.env,
    campaignId: opts.campaignId,
    host: opts.flagshipContext?.host,
    country: opts.flagshipContext?.country,
  });
  const flags = resolved.flags;
  const enabled =
    flags.mode === "canary" &&
    (flags.canaryCampaignIds.includes("*") || flags.canaryCampaignIds.includes(opts.campaignId));
  if (!enabled) return null;
  const targetEpoch = opts.epoch?.trim();
  const live = opts.liveConfig;
  // #1510 根因：冷 isolate 首次 canary 点击在 select-flow 内 await 跨区 KV 读 bundle:v1:<epoch>:<campaignId>
  // （实测 160–242ms，而 bundle 仅 ~1KB）；同节点热 isolate 走 L0 memo 仅 ~5ms。
  // liveConfig 已在 config 阶段加载完成且与 epoch 同代，同一纯编译函数 compileBundleFromLiveConfig
  // 实测 <1ms → L0 miss 时直接本地编译并回填 L0（source="compiled"），KV 仅作回退。
  const compile =
    live?.campaign && targetEpoch ? () => compileBundleFromLiveConfig(opts.campaignId, targetEpoch, live) : undefined;
  const cached = await readCanaryBundleFromKv(opts.kv, opts.campaignId, opts.epoch, {
    cacheTtlSeconds: contentKvCacheTtlSeconds(opts.env),
    l0TtlMs: l0MemoTtlMs(),
    ...(compile ? { compile } : {}),
  }).catch(() => ({
    source: "miss" as const,
    bundle: null,
  }));
  const selection = trySelectFlowWithClickKernel({
    ...opts,
    bundle: cached.bundle,
    resolvedFlags: flags,
  });
  if (!selection) return null;
  return {
    ...selection,
    bundleSource: cached.bundle && cached.source !== "miss" ? cached.source : "compiled",
    flagSource: resolved.source,
  };
}
