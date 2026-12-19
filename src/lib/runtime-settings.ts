// runtime-settings.ts —— 设置运行时读取层（#30）。
// 写入：settings 路由 GET/PUT 后把「D1 合并结果」发布为持久 KV 快照。
// 点击实时分配通过 live-click-config 从 primary D1 读取，再复用 buildRuntimeSettings。
// 此处 KV loader 保留给其他消费者和无 DB 的单测；未命中时由管理保存与 Cron 回填。
import type { Env } from "../types";
import { stripControlChars } from "./control-chars";
import { readKvTextStrict, writeKvText } from "../infra/cache";
import { queryAll } from "../infra/db";
import {
  botSettingsSchema,
  conversionTypesSchema,
  customMetricsSchema,
  defaultSettings,
  ipReputationSchema,
  mainSettingsSchema,
  mergeStoredSettings,
  postbackSettingsSchema,
  privacySettingsSchema,
  systemSettingsSchema,
  type BotSettings,
  type ConsentMode,
  type ConversionType,
  type ConversionTypes,
  type IpMode,
  type MainSettings,
  type PostbackAliases,
  type SystemSettings,
} from "./settings";
import type { IpReputationSettings } from "../../shared/ip-reputation";
import type { z } from "zod";
import { matchesConfiguredUa } from "../../shared/bot-ua";

export interface PrivacySettings {
  allowCollectingData: boolean;
  ipMode?: IpMode;
  consentMode?: ConsentMode;
  honorGpc?: boolean;
}

/** #14：报表页可消费的自定义指标定义（公式由客户端 shared/custom-metrics.ts 求值）。 */
export interface RuntimeCustomMetric {
  id: string;
  name: string;
  formula: string;
  format: "number" | "money" | "percent";
  decimals: number;
  /** #48 Highlighting：条件格式规则（规则求值见 shared/custom-metrics.ts highlightTone）。 */
  highlighting: Array<{ op: "<" | "<=" | ">" | ">="; threshold: number; tone: "neg" | "pos" }>;
}

export interface RuntimeSettings {
  version: 1;
  /** Runtime-only evidence; defaults never authorize the new raw visitor-context store. */
  privacySnapshotConfirmed?: boolean;
  main: MainSettings;
  postbackAliases: PostbackAliases;
  bots: BotSettings;
  ipReputation: IpReputationSettings;
  system: SystemSettings;
  privacy: PrivacySettings;
  conversionTypes: ConversionType[];
  customMetrics: RuntimeCustomMetric[];
}

/** 与 ENVIRONMENT 绑定：同一 KV 命名空间可同时服务 staging/prod。 */
export function runtimeSettingsKey(env: Env): string {
  return `settings:runtime:v1:${env.ENVIRONMENT || "production"}`;
}

export function defaultRuntimeSettings(): RuntimeSettings {
  return {
    version: 1,
    main: defaultSettings("main") as MainSettings,
    postbackAliases: (defaultSettings("postback") as { aliases: PostbackAliases }).aliases,
    bots: defaultSettings("bots") as BotSettings,
    ipReputation: defaultSettings("ip_reputation") as IpReputationSettings,
    system: defaultSettings("system") as SystemSettings,
    privacy: defaultSettings("privacy") as PrivacySettings,
    conversionTypes: (defaultSettings("conversion_types") as ConversionTypes).items,
    customMetrics: (defaultSettings("custom_metrics") as { items: RuntimeCustomMetric[] }).items,
  };
}

/** 单段校验失败只回落该段默认值，不让一处坏数据拖垮整份运行时配置。 */
function parseSection<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

export function buildRuntimeSettings(rows: Array<{ key: string; value: string }>): RuntimeSettings {
  const merged = mergeStoredSettings(rows);
  const fallback = defaultRuntimeSettings();
  return {
    version: 1,
    main: parseSection(mainSettingsSchema, merged.main, fallback.main),
    postbackAliases: parseSection(postbackSettingsSchema, merged.postback, {
      aliases: fallback.postbackAliases,
    }).aliases,
    bots: parseSection(botSettingsSchema, merged.bots, fallback.bots),
    ipReputation: parseSection(ipReputationSchema, merged.ip_reputation, fallback.ipReputation),
    system: parseSection(systemSettingsSchema, merged.system, fallback.system),
    privacy: parseSection(privacySettingsSchema, merged.privacy, fallback.privacy),
    conversionTypes: parseSection(conversionTypesSchema, merged.conversion_types, {
      items: fallback.conversionTypes,
    }).items,
    customMetrics: parseSection(customMetricsSchema, merged.custom_metrics, {
      items: fallback.customMetrics,
    }).items,
  };
}

/** 点击热路径读取：任何异常都降级默认值，永不抛错。 */
export async function loadRuntimeSettings(env: Env): Promise<RuntimeSettings> {
  const fallback = defaultRuntimeSettings();
  try {
    const raw = await readKvTextStrict(env.DOMAIN_CONFIG_CACHE, runtimeSettingsKey(env));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<RuntimeSettings>;
    return {
      version: 1,
      privacySnapshotConfirmed:
        parsed.privacy !== null &&
        typeof parsed.privacy === "object" &&
        Object.hasOwn(parsed.privacy, "allowCollectingData") &&
        typeof parsed.privacy.allowCollectingData === "boolean",
      main: parseSection(mainSettingsSchema, parsed.main, fallback.main),
      postbackAliases: parseSection(
        postbackSettingsSchema,
        { aliases: parsed.postbackAliases },
        {
          aliases: fallback.postbackAliases,
        },
      ).aliases,
      bots: parseSection(botSettingsSchema, parsed.bots, fallback.bots),
      ipReputation: parseSection(ipReputationSchema, parsed.ipReputation, fallback.ipReputation),
      system: parseSection(systemSettingsSchema, parsed.system, fallback.system),
      privacy: parseSection(privacySettingsSchema, parsed.privacy, fallback.privacy),
      conversionTypes: parseSection(
        conversionTypesSchema,
        { items: parsed.conversionTypes },
        {
          items: fallback.conversionTypes,
        },
      ).items,
      customMetrics: parseSection(
        customMetricsSchema,
        { items: parsed.customMetrics },
        {
          items: fallback.customMetrics,
        },
      ).items,
    };
  } catch (e) {
    console.warn("[settings] runtime settings read failed; using defaults", e);
    return fallback;
  }
}

/** 运行时 KV 快照瘦身：剥离未启用的 Bot UA 规则与后台 UI 专用元数据（comment/source/category），
 *  完整规则仍保留在 D1 app_settings 供管理页读取。降低冷启动 JSON.parse() CPU 与 isolate 堆内存。 */
export function compactRuntimeSettingsForKv(settings: RuntimeSettings): RuntimeSettings {
  const uaRules = settings.bots.uaRules;
  if (!Array.isArray(uaRules) || uaRules.length === 0) return settings;
  const compactRules = uaRules
    .filter((rule) => rule.enabled === true)
    .map(({ id, pattern, match, enabled }) => ({ id, pattern, match, enabled, category: "", source: "", comment: "" }));
  return {
    ...settings,
    bots: {
      ...settings.bots,
      uaRules: compactRules,
    },
  };
}

/** D1 remains committed on publication failure; bounded Cron reconciliation repairs stale as well as missing snapshots. */
export async function putRuntimeSettings(env: Env, settings: RuntimeSettings): Promise<void> {
  const ok = await writeKvText(
    env.DOMAIN_CONFIG_CACHE,
    runtimeSettingsKey(env),
    JSON.stringify(compactRuntimeSettingsForKv(settings)),
  );
  if (!ok) {
    console.warn("[settings] runtime settings cache write failed");
  }
}

/** 从 D1 重建并写穿；GET/PUT 后调用。D1 失败向上抛，由路由转 502。 */
export async function refreshRuntimeSettings(env: Env): Promise<RuntimeSettings> {
  const rows = await queryAll<{ key: string; value: string }>(env.DB, "SELECT key, value FROM app_settings");
  const runtime = buildRuntimeSettings(rows);
  await putRuntimeSettings(env, runtime);
  return runtime;
}

// ---------- 点击参数别名 / Bot 判定（纯函数，便于单测） ----------

/** 逗号分隔的别名列表 → 去空、去重、限长参数名。 */
export function aliasParamNames(settings: RuntimeSettings, key: string): string[] {
  const aliases = settings.main.aliases as Record<string, string | undefined>;
  const raw = aliases[key] || "";
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const name = part.trim();
    if (!name || name.length > 64 || seen.has(name)) continue;
    seen.add(name);
  }
  return [...seen];
}

function cleanParam(v: string | null): string {
  if (!v) return "";
  return stripControlChars(v).trim().slice(0, 128);
}

/** #102：按 Global aliases 配置的别名列表取单个查询参数（首个非空命中）。
 * 用于 Keyword 等单一取值的维度；sourceId/subId 因有固定优先键仍走各自专用函数。 */
export function resolveAliasParam(url: URL, settings: RuntimeSettings, key: string): string {
  for (const name of aliasParamNames(settings, key)) {
    const value = cleanParam(url.searchParams.get(name));
    if (value) return value;
  }
  return "";
}

/** source_id 固定优先，其后按 Global aliases 的 source 配置顺序取值。 */
export function resolveSourceId(url: URL, settings: RuntimeSettings): string {
  const names = ["source_id", ...aliasParamNames(settings, "source")];
  for (const name of names) {
    const value = cleanParam(url.searchParams.get(name));
    if (value) return value;
  }
  return "";
}

/** sub_id 固定优先，其后按 sub_id_1..30 别名配置顺序取值（AE 只落一个 subId）。 */
export function resolveSubId(url: URL, settings: RuntimeSettings): string {
  const names = ["sub_id", "subid", "s1", ...aliasParamNames(settings, "sub_id_1")];
  for (let i = 2; i <= 30; i++) {
    names.push(...aliasParamNames(settings, `sub_id_${i}`));
  }
  for (const name of names) {
    const value = cleanParam(url.searchParams.get(name));
    if (value) return value;
  }
  return "";
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out = out * 256 + n;
  }
  return out >>> 0;
}

/** 支持精确 IP 与 IPv4 CIDR（如 10.0.0.0/8）；无法解析的条目忽略。 */
export function ipMatchesList(ip: string, rawList: string): boolean {
  const target = ip.trim();
  if (!target) return false;
  const targetInt = ipv4ToInt(target);
  for (const entry of rawList.split(/[\s,]+/)) {
    const rule = entry.trim();
    if (!rule) continue;
    const slash = rule.indexOf("/");
    if (slash === -1) {
      if (rule === target) return true;
      continue;
    }
    if (targetInt === null) continue;
    const base = ipv4ToInt(rule.slice(0, slash));
    const bits = Number(rule.slice(slash + 1));
    if (base === null || !Number.isInteger(bits) || bits < 0 || bits > 32) continue;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((targetInt & mask) === (base & mask)) return true;
  }
  return false;
}

/**
 * Bot 判定：内建 UA 规则 + 设置里的空 UA/UA 签名/IP 列表。
 * 影子期（#304 阶段1）：isBot 布尔保持既有口径，不含 ASN（ASN 只进影子证据，
 * 由 bot-evidence.ts 消费，不在此驱动 isBot）。
 */
export function isConfiguredBot(ua: string, ip: string, settings: RuntimeSettings): boolean {
  const bots = settings.bots;
  const rawUa = ua || "";
  if (bots.emptyUaAsBot && !rawUa.trim()) return true;
  if (matchesConfiguredUa(rawUa, bots)) return true;
  if (bots.enableIpList && ip) {
    if (ipMatchesList(ip, bots.extraIpList)) return true;
  }
  return false;
}

/** ASN 名单成员判定。语义与 IP/CIDR 分开：ASN 是登记号码（整数），不做掩码/前缀匹配。
 * 与 ipMatchesList 并列，供 bot-evidence 影子证据复用；非法 token 一律忽略。 */
export function asnInList(asn: string | number | undefined, rawList: string): boolean {
  if (asn === undefined || asn === null || asn === "") return false;
  const n = typeof asn === "number" ? asn : Number(asn);
  if (!Number.isSafeInteger(n) || n <= 0) return false;
  for (const token of rawList.split(/[\s,]+/)) {
    if (!token) continue;
    if (/^\d{1,10}$/.test(token) && Number(token) === n) return true;
  }
  return false;
}
