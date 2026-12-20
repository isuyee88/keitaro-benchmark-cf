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
export const CLICK_KERNEL_FLAG_KEY = "click-kernel-routing";
/** 环境变量覆盖键：无需改代码即可指向真实存在的 flag。 */
export const CLICK_KERNEL_FLAG_KEY_ENV = "CLICK_KERNEL_FLAG_KEY";
/** Sentinel 默认值：SDK 在 flag 缺失/求值失败时原样回传它，据此区分「真实命中」与「回退默认」。 */
export const FLAG_ABSENT_SENTINEL = Object.freeze({ __flagship_absent: true } as const);

export type ClickKernelMode = "off" | "shadow" | "canary";

export interface ClickKernelRuntimeFlags {
  mode: ClickKernelMode;
  canaryCampaignIds: string[];
  blockedOfferIds: string[];
}

const VALID_CLICK_KERNEL_MODES = new Set<string>(["off", "shadow", "canary"]);

type SafeParseResult<T> = { success: true; data: T } | { success: false; error: Error };

function parseIdList(raw: unknown, field: string): { ok: true; value: string[] } | { ok: false; error: Error } {
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw) || raw.length > 500) {
    return { ok: false, error: new Error(`Invalid ${field}`) };
  }
  for (const item of raw) {
    if (typeof item !== "string" || item.length < 1 || item.length > 128) {
      return { ok: false, error: new Error(`Invalid ${field} entry`) };
    }
  }
  return { ok: true, value: [...raw] };
}

function safeParseClickKernelFlags(value: unknown): SafeParseResult<ClickKernelRuntimeFlags> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { success: false, error: new Error("clickKernelRuntimeFlags must be an object") };
  }
  const rec = value as Record<string, unknown>;
  const rawMode = rec.mode === undefined ? "off" : rec.mode;
  if (typeof rawMode !== "string" || !VALID_CLICK_KERNEL_MODES.has(rawMode)) {
    return { success: false, error: new Error("Invalid clickKernelRuntimeFlags.mode") };
  }
  const canary = parseIdList(rec.canaryCampaignIds, "canaryCampaignIds");
  if (!canary.ok) return { success: false, error: canary.error };
  const blocked = parseIdList(rec.blockedOfferIds, "blockedOfferIds");
  if (!blocked.ok) return { success: false, error: blocked.error };
  return {
    success: true,
    data: {
      mode: rawMode as ClickKernelMode,
      canaryCampaignIds: canary.value,
      blockedOfferIds: blocked.value,
    },
  };
}

export const clickKernelRuntimeFlagsSchema = {
  safeParse: safeParseClickKernelFlags,
  parse(value: unknown): ClickKernelRuntimeFlags {
    const parsed = safeParseClickKernelFlags(value);
    if (!parsed.success) throw parsed.error;
    return parsed.data;
  },
};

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
