/**
 * src/core/click-kernel/flags.ts —— Phase 3 Flagship (`cf-track`) 单聚合 Flag 端口与降级解析器。
 *
 * 契约：
 * - 热路径单次请求最多求值 1 个聚合 JSON Flag (`CLICK_KERNEL_FLAG_KEY`)；
 * - Flagship 不可用/超时/返回非法结构时 fail-safe 回退到 `envFallback`；
 * - 严格类型校验，禁止把非法字符串/非数组塞进运行时决策。
 */
import { z } from "zod";

export const CLICK_KERNEL_FLAG_KEY = "click-kernel-routing";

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
  getJsonFlag<T>(key: string, fallback: T, context?: FlagshipEvaluationContext): Promise<T>;
}

/**
 * Cloudflare Flagship binding 的结构化最小契约（`env.FLAGS`）。
 * 只依赖官方 `getObjectValue` 单一方法，便于本地 fixture / 单测注入假实现；
 * 真实 binding 类型见 `worker-configuration.d.ts` 的 `Flagship`。
 */
export interface FlagshipBindingLike {
  getObjectValue<T extends object>(
    flagKey: string,
    defaultValue: T,
    context?: Record<string, unknown>,
  ): Promise<unknown>;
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

export async function resolveClickKernelFlags(opts: {
  provider?: FlagshipProviderPort | null;
  envFallback?: Partial<ClickKernelRuntimeFlags>;
  context?: FlagshipEvaluationContext;
}): Promise<ResolvedClickKernelFlags> {
  const fallback = clickKernelRuntimeFlagsSchema.parse({
    ...DEFAULT_CLICK_KERNEL_FLAGS,
    ...opts.envFallback,
  });

  if (!opts.provider) {
    return { source: "fallback", flags: fallback };
  }

  try {
    const raw = await opts.provider.getJsonFlag(CLICK_KERNEL_FLAG_KEY, fallback, opts.context);
    const parsed = clickKernelRuntimeFlagsSchema.safeParse(raw);
    if (!parsed.success) {
      return { source: "fallback", flags: fallback };
    }
    return { source: "flagship", flags: parsed.data };
  } catch {
    return { source: "fallback", flags: fallback };
  }
}
