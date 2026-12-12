/**
 * src/lib/click-kernel-canary.ts —— Phase 3 点击热路径 0-D1 纯核灰度执行适配器。
 *
 * 契约：
 * - 仅当 `CLICK_KERNEL_MODE=canary` 且当前 Campaign 命中 `CLICK_KERNEL_CANARY_CAMPAIGNS` 白名单时接管选流；
 * - 同步执行零 D1/KV/AE 读写：将已缓存 `LiveConfig` 投影为单键 `ClickKernelBundle`，交由 `evaluateClickKernel` 纯核裁决；
 * - 支持紧急熔断列表 `CLICK_KERNEL_BLOCKED_OFFERS`（命中即 fail-closed 返回 `not_found`，0 超投）。
 */
import {
  compileClickKernelBundle,
  evaluateClickKernel,
  type ClickKernelBundle,
  type ClickKernelDecision,
} from "../core/click-kernel";
import type { NormalizedClickInput } from "./click-input";
import {
  parseCanaryCampaignIds,
  readClickKernelBundleCached,
  shouldUseClickKernelCanary,
  type ClickKernelCanaryEnv,
} from "./click-kernel-store";
import type { FlowConfig } from "./flow-config";
import type { FlowFilterDependencies } from "./flow-filter-runtime";
import type { LiveConfig } from "./live-config-cache";
import type { KvLike } from "../infra/cache";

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
): Promise<{ source: "memo" | "kv" | "miss"; bundle: ClickKernelBundle | null }> {
  const targetEpoch = epoch?.trim();
  if (!targetEpoch) return { source: "miss", bundle: null };
  return readClickKernelBundleCached(kv, targetEpoch, campaignId);
}

export interface ClickKernelCanaryExecEnv extends ClickKernelCanaryEnv {
  CLICK_KERNEL_BLOCKED_OFFERS?: string;
}

export function parseBlockedOfferIds(raw: string | undefined): Set<string> {
  return new Set(parseCanaryCampaignIds(raw));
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

export function trySelectFlowWithClickKernel(opts: TrySelectCanaryInput): CanaryKernelSelection | null {
  if (!shouldUseClickKernelCanary(opts.env, opts.campaignId)) return null;
  const live = opts.liveConfig;
  if (!opts.bundle && !live?.campaign) return null;

  const bundle = opts.bundle ?? compileBundleFromLiveConfig(opts.campaignId, "canary", live!);

  const decision = evaluateClickKernel(bundle, {
    clickId: opts.clickId,
    input: opts.input,
    filterDeps: opts.filterDeps,
    blockedOfferIds: parseBlockedOfferIds(opts.env?.CLICK_KERNEL_BLOCKED_OFFERS),
  });

  const selectedFlow =
    decision.outcome === "not_found" || !decision.flowId
      ? undefined
      : opts.flows.find((f) => f.flowId === decision.flowId);
  return { handled: true, decision, selectedFlow };
}

export async function trySelectFlowWithClickKernelFromKv(
  opts: Omit<TrySelectCanaryInput, "bundle"> & {
    kv: KvLike | null | undefined;
    epoch?: string | null;
  },
): Promise<(CanaryKernelSelection & { bundleSource: "memo" | "kv" | "compiled" }) | null> {
  if (!shouldUseClickKernelCanary(opts.env, opts.campaignId)) return null;
  const cached = await readCanaryBundleFromKv(opts.kv, opts.campaignId, opts.epoch).catch(() => ({
    source: "miss" as const,
    bundle: null,
  }));
  const selection = trySelectFlowWithClickKernel({
    ...opts,
    bundle: cached.bundle,
  });
  if (!selection) return null;
  return {
    ...selection,
    bundleSource: cached.bundle && cached.source !== "miss" ? cached.source : "compiled",
  };
}
