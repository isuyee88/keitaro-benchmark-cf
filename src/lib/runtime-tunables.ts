// runtime-tunables.ts —— 运行时调参单一真源（Flagship 免部署调参 + env 兜底）。
//
// 用户定案（2026-12-13）：**同一类型、同一层的缓存共用一个 TTL 与一个参数名**，禁止在 7-8 个调用点
// 各配一个名字/TTL；所有可调参数尽可能集中到环境变量与 Flagship，改值即可验证、无需重部署/改代码。
//
// 契约：
// - 一个聚合 JSON flag（默认键 `runtime-tunables`，可经 `RUNTIME_TUNABLES_FLAG_KEY` env 覆盖）；
// - 通过 `getObjectDetails` 诚实判定：flag 缺失/求值失败/返回哨兵 → null（getter 继续走 env 兜底），
//   绝不把"SDK 回传默认值"误判成真实命中；
// - isolate memo（5s）避免每击求值；同一时刻单飞（一次过期一次回源）；热路径只读同步 memo，不 await。
// - 任何非法结构 fail-open 为 null（绝不把坏值塞进 TTL 决策）。
import { FLAG_ABSENT_SENTINEL, type FlagshipBindingLike } from "../core/click-kernel/flags";

export const RUNTIME_TUNABLES_FLAG_KEY = "runtime-tunables";

export interface RuntimeTunables {
  /** 内容缓存层（config / landing / 容量）基础 TTL（秒）。 */
  configCacheTtlSeconds?: number;
  /** 内容键 KV 读的边缘缓存 TTL（秒）。 */
  contentKvCacheTtlSeconds?: number;
  /** 失效选择器 KV 读的边缘缓存 TTL（秒，0=关闭）。 */
  selectorEdgeTtlSeconds?: number;
  /** 失效选择器（version / epoch）memo 重读间隔（毫秒）。 */
  configSelectorMemoMs?: number;
  /** 失效选择器 SWR 宽限（秒）。 */
  configSelectorSwrSeconds?: number;
  /** 容量层：高水位（≥90%）收窄后的 TTL（秒）。 */
  capacityHighWatermarkTtlSeconds?: number;
  /** IPDB 代际指针 TTL（秒）。 */
  ipdbGenerationTtlSeconds?: number;
  /** IPDB 分桶边缘缓存 TTL（秒）。 */
  ipdbBucketCacheTtlSeconds?: number;
  /** 流量点击计数层 TTL（毫秒，短窗口 AE 估计）。 */
  flowClickCountTtlMs?: number;
  /** 统一 L0（isolate memo）TTL（毫秒）。 */
  l0TtlMs?: number;
  /** bot_enforce 冷 colo IPDB 同步等待预算（毫秒，0=strict 严格等待；允许 0..1000）。 */
  botIpdbSyncBudgetMs?: number;
}

const TUNABLE_INT_BOUNDS: Record<keyof RuntimeTunables, readonly [number, number]> = {
  configCacheTtlSeconds: [1, 86_400],
  contentKvCacheTtlSeconds: [30, 86_400],
  selectorEdgeTtlSeconds: [0, 300],
  configSelectorMemoMs: [1, 60_000],
  configSelectorSwrSeconds: [0, 600],
  capacityHighWatermarkTtlSeconds: [1, 3_600],
  ipdbGenerationTtlSeconds: [5, 604_800],
  ipdbBucketCacheTtlSeconds: [60, 604_800],
  flowClickCountTtlMs: [1, 60_000],
  l0TtlMs: [1, 60_000],
  botIpdbSyncBudgetMs: [0, 1_000],
};

type SafeParseResult<T> = { success: true; data: T } | { success: false; error: Error };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeParseRuntimeTunables(value: unknown): SafeParseResult<RuntimeTunables> {
  if (!isPlainRecord(value)) {
    return { success: false, error: new Error("runtimeTunables must be an object") };
  }
  const out: RuntimeTunables = {};
  for (const [key, [min, max]] of Object.entries(TUNABLE_INT_BOUNDS) as Array<
    [keyof RuntimeTunables, readonly [number, number]]
  >) {
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
      return { success: false, error: new Error(`Invalid runtime tunable: ${key}`) };
    }
    out[key] = raw;
  }
  return { success: true, data: out };
}

/**
 * 规范参数名（每层一个）；env 变量同名（秒/毫秒语义见后缀），Flagship JSON 亦同名。
 * 各层 getter 先读 Flagship 覆盖值，再读 env，最后默认——唯一变量名，无第二份命名。
 * 忽略未知键（已知键仍逐个校验），避免 Dashboard 手工编辑多敲一个键拖垮整份调参。
 */
export const runtimeTunablesSchema = {
  safeParse: safeParseRuntimeTunables,
  parse(value: unknown): RuntimeTunables {
    const parsed = safeParseRuntimeTunables(value);
    if (!parsed.success) throw parsed.error;
    return parsed.data;
  },
};

const TUNABLES_MEMO_MS = 5_000;
let tunablesMemo: { at: number; value: RuntimeTunables | null } | null = null;
let tunablesInFlight: Promise<RuntimeTunables | null> | null = null;
/** 最近一次求值诊断（供 Server-Timing 观测根因，勿依赖此做逻辑）。 */
let tunablesDebug: string | null = null;

/** 测试隔离用：清空 memo 与单飞。 */
export function resetRuntimeTunables(): void {
  tunablesMemo = null;
  tunablesInFlight = null;
  tunablesDebug = null;
}

/** 最近一次求值结果诊断：ok:<ttl> / err:<errorCode> / sentinel / noload / throw:<msg> / nobinding。 */
export function getRuntimeTunablesDebug(): string | null {
  return tunablesDebug;
}

/** 同步读取当前生效的 Flagship 调参（memo 过期/未加载 → null，getter 自动走 env 兜底）。 */
export function getRuntimeTunablesSync(now = Date.now()): RuntimeTunables | null {
  if (!tunablesMemo) return null;
  if (now - tunablesMemo.at > TUNABLES_MEMO_MS) return null;
  return tunablesMemo.value;
}

function normalizeTunables(value: unknown): RuntimeTunables | null {
  const parsed = runtimeTunablesSchema.safeParse(value);
  if (!parsed.success) return null;
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(parsed.data)) {
    if (typeof raw === "number" && Number.isFinite(raw)) out[key] = raw;
  }
  return Object.keys(out).length > 0 ? (out as RuntimeTunables) : null;
}

async function fetchRuntimeTunables(
  binding: FlagshipBindingLike | undefined,
  flagKey: string,
  context?: Record<string, unknown>,
): Promise<RuntimeTunables | null> {
  if (!binding || typeof binding.getObjectDetails !== "function") {
    tunablesDebug = "nobinding";
    return null;
  }
  try {
    const details = await binding.getObjectDetails<Record<string, unknown>>(
      flagKey,
      FLAG_ABSENT_SENTINEL as unknown as Record<string, unknown>,
      // 求值 context 缺省给空对象：SDK 对 undefined context 会按 schema 校验失败（errorCode → 我们回退 env），
      // 空对象与 click-kernel 路径（总有 context）行为一致，避免旗舰永远不生效。
      context ?? {},
    );
    // 诚实判定：缺失/失败（errorCode）或原样回退哨兵 → 视为未配置。
    if (details.errorCode) {
      tunablesDebug = `err:${details.errorCode}`;
      return null;
    }
    if (details.value === FLAG_ABSENT_SENTINEL) {
      tunablesDebug = "sentinel";
      return null;
    }
    const value = normalizeTunables(details.value);
    tunablesDebug =
      value && value.configCacheTtlSeconds !== undefined ? `ok:${value.configCacheTtlSeconds}` : "unparseable";
    return value;
  } catch (error) {
    tunablesDebug = `throw:${error instanceof Error ? error.message.slice(0, 60) : String(error)}`;
    return null;
  }
}

/**
 * 读取运行时调参（5s memo；过期后单飞回源）。返回 null 表示 Flagship 未配置/不可用 → 全部走 env 兜底。
 * 热路径不要 await 本函数，使用 `preloadRuntimeTunables` 预热后由 `getRuntimeTunablesSync` 同步读取。
 */
export async function readRuntimeTunables(
  binding: FlagshipBindingLike | undefined,
  opts: { flagKey?: string; context?: Record<string, unknown>; now?: number } = {},
): Promise<RuntimeTunables | null> {
  const now = opts.now ?? Date.now();
  if (tunablesMemo && now - tunablesMemo.at <= TUNABLES_MEMO_MS) return tunablesMemo.value;
  if (tunablesInFlight) return tunablesInFlight;
  tunablesInFlight = fetchRuntimeTunables(
    binding,
    (opts.flagKey ?? "").trim() || RUNTIME_TUNABLES_FLAG_KEY,
    opts.context,
  )
    .then((value) => {
      tunablesMemo = { at: now, value };
      return value;
    })
    .finally(() => {
      tunablesInFlight = null;
    });
  return tunablesInFlight;
}

/** 热路径预热：memo 新鲜时立即返回（0 开销）；过期则 fire-and-forget 后台求值（defer 可挂 waitUntil）。 */
export function preloadRuntimeTunables(
  binding: FlagshipBindingLike | undefined,
  opts: { flagKey?: string; context?: Record<string, unknown>; defer?: (task: Promise<unknown>) => void } = {},
): void {
  if (tunablesMemo && Date.now() - tunablesMemo.at <= TUNABLES_MEMO_MS) return;
  const task = readRuntimeTunables(binding, opts).catch(() => null);
  if (opts.defer) opts.defer(task);
}
