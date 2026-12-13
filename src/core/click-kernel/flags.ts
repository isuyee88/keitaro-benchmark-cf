/**
 * src/core/click-kernel/flags.ts —— Phase 3 Flagship (`cf-track`) 单聚合 Flag 端口与降级解析器。
 *
 * 契约（诚实判定）：
 * - 热路径单次请求最多求值 1 个聚合 JSON Flag (`CLICK_KERNEL_FLAG_KEY`，可用 `CLICK_KERNEL_FLAG_KEY` env 覆盖)；
 * - 通过 `getObjectDetails` 判定真实命中：flag 缺失（errorCode 或返回哨兵默认值）→ `source: "fallback"`，
 *   绝不在"flag 不存在但 SDK 回传默认值"时误标 `source: "flagship"`；
 * - Flagship 不可用/超时/返回非法结构时 fail-safe 回退到 `envFallback`；
 * - 严格类型校验，禁止把非法字符串/非数组塞进运行时决策。
 */
import { z } from "zod";

export const CLICK_KERNEL_FLAG_KEY = "click-kernel-routing";
/** 环境变量覆盖键：无需改代码即可指向真实存在的 flag。 */
export const CLICK_KERNEL_FLAG_KEY_ENV = "CLICK_KERNEL_FLAG_KEY";
/** Sentinel 默认值：SDK 在 flag 缺失/求值失败时原样回传它，据此区分「真实命中」与「回退默认」。 */
export const FLAG_ABSENT_SENTINEL = Object.freeze({ __flagship_absent: true } as const);

export const clickKernelRuntimeFlagsSchema = z.object({
  mode: z.enum(["off", "shadow", "canary"]).default("off"),
  canaryCampaignIds: z.array(z.string().min(1).max(128)).max(500).default([]),
  blockedOfferIds: z.array(z.string().min(1).max(128)).max(500).default([]),
});
export type ClickKernelRuntimeFlags = z.infer<typeof clickKernelRuntimeFlagsSchema>;

export interface FlagshipEvaluationContext {
  campaignId: string;
  host?: string;
  country?: string;
}

export interface FlagshipProviderPort {
  /**
   * 求值一个 JSON flag。返回 `{ found: true; value }` 表示真实命中并解析出的值，
   * `{ found: false }` 表示 flag 缺失/求值失败/返回哨兵——调用方据此回退，不误标来源。
   */
  getJsonFlag<T extends object>(
    key: string,
    context?: FlagshipEvaluationContext,
  ): Promise<{ found: true; value: T } | { found: false }>;
}

/**
 * Cloudflare Flagship binding 的结构化最小契约（`env.FLAGS`）。
 * 只依赖官方 `getObjectDetails` 单一方法（它暴露 errorCode/reason，能诚实区分缺失与命中）；
 * 真实 binding 类型见 `worker-configuration.d.ts` 的 `Flagship`。
 */
export interface FlagshipBindingLike {
  getObjectDetails<T extends object>(
    flagKey: string,
    defaultValue: T,
    context?: Record<string, unknown>,
  ): Promise<{
    flagKey: string;
    value: T;
    variant?: string | undefined;
    reason?: string | undefined;
    errorCode?: string | undefined;
    errorMessage?: string | undefined;
  }>;
}

export interface ResolvedClickKernelFlags {
  source: "flagship" | "fallback";
  flags: ClickKernelRuntimeFlags;
}

export const DEFAULT_CLICK_KERNEL_FLAGS: ClickKernelRuntimeFlags = Object.freeze({
  mode: "off",
  canaryCampaignIds: [],
  blockedOfferIds: [],
});

export function resolveFlagKey(flagKey?: string): string {
  return (flagKey ?? "").trim() || CLICK_KERNEL_FLAG_KEY;
}

export async function resolveClickKernelFlags(opts: {
  provider?: FlagshipProviderPort | null;
  envFallback?: Partial<ClickKernelRuntimeFlags>;
  context?: FlagshipEvaluationContext;
  flagKey?: string;
}): Promise<ResolvedClickKernelFlags> {
  const fallback = clickKernelRuntimeFlagsSchema.parse({
    ...DEFAULT_CLICK_KERNEL_FLAGS,
    ...opts.envFallback,
  });

  if (!opts.provider) {
    return { source: "fallback", flags: fallback };
  }

  try {
    const result = await opts.provider.getJsonFlag(resolveFlagKey(opts.flagKey), opts.context);
    if (!result.found) {
      return { source: "fallback", flags: fallback };
    }
    const parsed = clickKernelRuntimeFlagsSchema.safeParse(result.value);
    if (!parsed.success) {
      return { source: "fallback", flags: fallback };
    }
    return { source: "flagship", flags: parsed.data };
  } catch {
    return { source: "fallback", flags: fallback };
  }
}
