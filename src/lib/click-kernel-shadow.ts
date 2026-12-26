/**
 * src/lib/click-kernel-shadow.ts —— Phase 3 点击热路径 0 副作用影子评估适配器。
 *
 * 职责：
 * - 位于 src/lib/ 适配层，把现役 LiveConfig 投影为 0-D1 的 ClickKernelBundle；
 * - 调用 src/core/click-kernel/ 纯核求值并与现役决策做字段级对比；
 * - 仅经 waitUntil 异步输出结构化无敏感遥测事件 `click_kernel_shadow_diff`，
 *   任何异常均被吞掉，绝不影响 302 响应与主路径延迟。
 */
import {
  compareShadowDecision,
  evaluateClickKernel,
  type ShadowComparableDecision,
  type ShadowDecisionDiff,
} from "../core/click-kernel";
import type { NormalizedClickInput } from "./click-input";
import { compileBundleFromLiveConfig } from "./click-kernel-canary";
import type { FlowFilterDependencies } from "./flow-filter-runtime";
import type { LiveConfig } from "./live-config-cache";

export interface ClickKernelShadowEnv {
  CLICK_KERNEL_MODE?: string;
}

export interface ClickKernelShadowEvent {
  event: "click_kernel_shadow_diff";
  campaignId: string;
  clickId: string;
  matched: boolean;
  mismatchedFields: Array<keyof ShadowComparableDecision>;
  legacyOutcome: ShadowComparableDecision["outcome"];
  shadowOutcome: ShadowComparableDecision["outcome"];
  shadowReason: string | null;
}

export function isClickKernelShadowEnabled(env: ClickKernelShadowEnv | undefined): boolean {
  const mode = String(env?.CLICK_KERNEL_MODE ?? "off")
    .trim()
    .toLowerCase();
  // Only run dual-engine shadow comparison when explicitly in `shadow` mode;
  // in `canary` mode, non-whitelisted campaigns must incur zero extra bundle-compile / double-eval CPU.
  return mode === "shadow";
}

export interface RunClickKernelShadowInput {
  campaignId: string;
  clickId: string;
  liveConfig: LiveConfig | null | undefined;
  input: NormalizedClickInput;
  legacy: ShadowComparableDecision;
  filterDeps?: FlowFilterDependencies;
  blockedOfferIds?: ReadonlySet<string>;
  emit?: (event: ClickKernelShadowEvent) => void;
}

function defaultEmit(event: ClickKernelShadowEvent): void {
  console.log(JSON.stringify(event));
}

const shadowBundleCache = new WeakMap<
  object,
  { campaignId: string; bundle: ReturnType<typeof compileBundleFromLiveConfig> }
>();

function getOrCompileShadowBundle(
  campaignId: string,
  liveConfig: NonNullable<LiveConfig>,
): ReturnType<typeof compileBundleFromLiveConfig> {
  const cached = shadowBundleCache.get(liveConfig as object);
  if (cached && cached.campaignId === campaignId) return cached.bundle;
  const bundle = compileBundleFromLiveConfig(campaignId, "shadow", liveConfig);
  shadowBundleCache.set(liveConfig as object, { campaignId, bundle });
  return bundle;
}

export function runClickKernelShadowCompare(opts: RunClickKernelShadowInput): ShadowDecisionDiff | null {
  try {
    if (!opts.liveConfig?.campaign) return null;
    const bundle = getOrCompileShadowBundle(opts.campaignId, opts.liveConfig);

    const shadow = evaluateClickKernel(bundle, {
      clickId: opts.clickId,
      input: opts.input,
      filterDeps: opts.filterDeps,
      blockedOfferIds: opts.blockedOfferIds,
    });
    const diff = compareShadowDecision(opts.legacy, shadow);

    const emitter = opts.emit ?? defaultEmit;
    try {
      emitter({
        event: "click_kernel_shadow_diff",
        campaignId: opts.campaignId,
        clickId: opts.clickId,
        matched: diff.matched,
        mismatchedFields: diff.mismatchedFields,
        legacyOutcome: opts.legacy.outcome,
        shadowOutcome: shadow.outcome,
        shadowReason: shadow.reason,
      });
    } catch {
      // 影子遥测失败绝不外抛
    }

    return diff;
  } catch {
    return null;
  }
}
