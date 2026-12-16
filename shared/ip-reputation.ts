/**
 * @module shared/ip-reputation
 * IP reputation classification, proxy detection types, and scoring defaults.
 */
// ip-reputation.ts —— IP 信誉轴（B 阶段）：分类、评分、代理判定（纯共享，无运行时依赖）。
// 与 isBot 正交：本模块不修改 isBot；observe 模式只产出标记。
// 分类优先级：trust > tor > vpn > abuse > hosting > clean；unclassified 表示索引不可用，不是“干净”。

/** Risk categories tracked by the IP reputation engine. */
export const IP_REPUTATION_CLASSES = ["tor", "vpn", "abuse", "hosting"] as const;
/** Flow 的 ip_class 过滤器可配置值（unclassified 不可配；不可用由三态处理）。 */
export const IP_CLASS_FILTER_VALUES = ["clean", "hosting", "abuse", "vpn", "tor"] as const;
/** Specific risk class assigned to a flagged IP. */
export type IpReputationClass = (typeof IP_REPUTATION_CLASSES)[number];
/** Overall IP classification including clean and unclassified states. */
export type IpClass = IpReputationClass | "clean" | "unclassified";

/** 设置里可勾选“算作代理”的类别；abuse 默认不算代理，只进分类/原因。 */
export const IP_PROXY_CLASSES = ["tor", "vpn", "hosting", "abuse"] as const;
/** Detected proxy/anonymizer category for an IP address. */
export type IpProxyClass = (typeof IP_PROXY_CLASSES)[number];

/** Threshold and action settings for IP reputation scoring. */
export interface IpReputationSettings {
  enabled: boolean;
  proxyClasses: IpProxyClass[];
  /** 复用 bots.trustedIpList / trustedAsnList（命中即 clean / score 0）。 */
  useTrustedLists: boolean;
  /** true = 只写标记，不参与任何放行/跳转决策。 */
  observeOnly: boolean;
}

/** Default IP reputation thresholds and feature flags. */
export const DEFAULT_IP_REPUTATION_SETTINGS: IpReputationSettings = {
  enabled: false,
  proxyClasses: ["tor", "vpn", "hosting"],
  useTrustedLists: true,
  observeOnly: true,
};

/** 宽容归一化：非法/缺失字段回落默认，proxyClasses 去重并丢弃未知值。 */
export function normalizeIpReputationSettings(value: unknown): IpReputationSettings {
  const raw = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const proxyClasses = Array.isArray(raw.proxyClasses)
    ? IP_PROXY_CLASSES.filter((c) => raw.proxyClasses instanceof Array && raw.proxyClasses.includes(c))
    : [...DEFAULT_IP_REPUTATION_SETTINGS.proxyClasses];
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_IP_REPUTATION_SETTINGS.enabled,
    proxyClasses: proxyClasses.length ? proxyClasses : [...DEFAULT_IP_REPUTATION_SETTINGS.proxyClasses],
    useTrustedLists:
      typeof raw.useTrustedLists === "boolean" ? raw.useTrustedLists : DEFAULT_IP_REPUTATION_SETTINGS.useTrustedLists,
    observeOnly: typeof raw.observeOnly === "boolean" ? raw.observeOnly : DEFAULT_IP_REPUTATION_SETTINGS.observeOnly,
  };
}

/** 单源命中：一条索引条目对应一个原因 token 与一个来源 id。 */
export interface IpReputationHit {
  class: IpReputationClass;
  reason: string;
  source: string;
}

/** Evaluated IP reputation verdict attached to a click. */
export interface IpReputation {
  ipClass: IpClass;
  proxy: boolean;
  score: number;
  reasons: string[];
  sources: string[];
  trust: boolean;
}

const BASE_SCORE: Record<IpReputationClass, number> = { tor: 95, vpn: 80, abuse: 70, hosting: 40 };
const MAX_REASONS = 8;
const MAX_SOURCES = 4;

/**
 * Returns a neutral default `IpReputation` object when reputation lookup is skipped or unavailable.
 * @returns Neutral IP reputation record.
 */
export function emptyIpReputation(): IpReputation {
  return { ipClass: "unclassified", proxy: false, score: 0, reasons: [], sources: [], trust: false };
}

/**
 * 汇总命中项。class 取最高优先级；原因/来源去重后有界；
 * 分数 = 最高类基础分 + 每多一个不同来源 +5（封顶 100）。
 * trust=true 时强制 clean/0，只保留 trust:excluded 原因。
 */
export function summarizeIpReputation(
  hits: readonly IpReputationHit[],
  settings: IpReputationSettings,
  trust = false,
): IpReputation {
  if (trust) {
    return { ipClass: "clean", proxy: false, score: 0, reasons: ["trust:excluded"], sources: [], trust: true };
  }
  const reasons: string[] = [];
  const sources: string[] = [];
  let top: IpReputationClass | null = null;
  for (const cls of IP_REPUTATION_CLASSES) {
    if (!hits.some((hit) => hit.class === cls)) continue;
    top = cls;
    break;
  }
  // 原因按严重度排序（tor→vpn→abuse→hosting），同类保持输入顺序；来源保持输入顺序。
  const ordered = IP_REPUTATION_CLASSES.flatMap((cls) => hits.filter((hit) => hit.class === cls));
  for (const hit of ordered) {
    if (!reasons.includes(hit.reason) && reasons.length < MAX_REASONS) reasons.push(hit.reason);
  }
  for (const hit of hits) {
    if (!sources.includes(hit.source) && sources.length < MAX_SOURCES) sources.push(hit.source);
  }
  if (!top) return { ipClass: "clean", proxy: false, score: 0, reasons: [], sources: [], trust: false };
  const extraSources = Math.max(0, sources.length - 1);
  const score = Math.min(100, BASE_SCORE[top] + extraSources * 5);
  // 代理判定看“任意命中类别”，不只看最高优先级类别：
  // 同时命中 hosting 与 abuse 的 IP 仍算代理（abuse 只决定 class 严重度）。
  const proxy = hits.some((hit) => settings.proxyClasses.includes(hit.class));
  return {
    ipClass: top,
    proxy,
    score,
    reasons,
    sources,
    trust: false,
  };
}
