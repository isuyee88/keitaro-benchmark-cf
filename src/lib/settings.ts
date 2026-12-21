// settings.ts —— M6.4 管理后台设置（单一真源）。
// 存储：D1 app_settings(key, value JSON)，一页一个 key；缺省值在代码里，缺行即默认。
// 说明：D1 保存/读取是单一真源；点击/报表的运行时消费走 runtime-settings.ts 的 KV 写穿快照。
// 尚未接线的项见 docs/parity/cards/m6.4-settings-users.md §12 与 issue #30。
import { z } from "zod";
import { normalizeCountryValues } from "../../shared/countries";
import {
  IP_DB_DEFAULT_UPDATE_HOUR_UTC,
  IP_DB_DEFAULT_UPDATE_MINUTE_UTC,
  type IpDbSettings,
} from "../../shared/ip-db-sources";
import { DEFAULT_IP_REPUTATION_SETTINGS, type IpReputationSettings } from "../../shared/ip-reputation";
import { BOT_UA_RULE_LIMIT, BOT_SETTINGS_BYTE_LIMIT, validateUaRules } from "../../shared/bot-ua";
import { isValidMiddlewareTemplate } from "./redirection-middleware";
import { middlewareRoutingRulesSchema } from "../../shared/middleware-routing-schema";

import { CUSTOM_METRIC_MAX_LENGTH, HIGHLIGHT_RULES_MAX, formulaError } from "../../shared/custom-metrics";
import { cloneBuiltinTemplates } from "./builtin-templates";
import {
  ACTIVE_ALIAS_KEYS,
  ACTIVE_SUB_ALIAS_KEYS,
  ALIAS_KEYS,
  COMMON_ALIAS_KEYS,
  CONSENT_MODES,
  DEFAULT_ALIAS_VALUES,
  DEFAULT_ARCHIVE_RETENTION_DAYS,
  DEFAULT_CONVERSION_TYPES,
  DEFAULT_POSTBACK_ALIASES,
  IP_MODES,
  effectiveArchiveRetentionDays,
  interpretArchiveRetentionDays,
  isLegalTransition,
  normalizeAliasList,
  normalizeConversionStatus,
  type ActiveAliasKey,
  type AliasKey,
  type ConsentMode,
  type IpMode,
} from "./settings-defaults";
export {
  ACTIVE_ALIAS_KEYS,
  ACTIVE_SUB_ALIAS_KEYS,
  ALIAS_KEYS,
  COMMON_ALIAS_KEYS,
  CONSENT_MODES,
  DEFAULT_ARCHIVE_RETENTION_DAYS,
  IP_MODES,
  effectiveArchiveRetentionDays,
  interpretArchiveRetentionDays,
  isLegalTransition,
  normalizeConversionStatus,
  type ActiveAliasKey,
  type AliasKey,
  type ConsentMode,
  type IpMode,
};

const bool = z.boolean();
const nonNegInt = (max: number) => z.number().int().min(0).max(max);

const aliasDefaults = { ...DEFAULT_ALIAS_VALUES };

const aliasShape = Object.fromEntries(
  ALIAS_KEYS.map((k) => [k, z.string().max(500).default("").transform(normalizeAliasList)]),
) as unknown as z.ZodRawShape;

const aliasSchema = z.object(aliasShape).default(aliasDefaults);

export const mainSettingsSchema = z.object({
  landingPath: z
    .string()
    .trim()
    .max(200)
    .regex(/^[A-Za-z0-9/_-]+$/, "landing path may contain letters, digits, / _ -")
    .default("lander"),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/, "currency must be ISO-4217")
    .default("USD"),
  /** 成本/收入金额展示小数位数（默认 2 位；低单价 CPA/CPV 联盟可配 4–6 位以完整显示如 $0.0004）。 */
  moneyDecimals: z.number().int().min(0).max(6).default(2),
  s2sTimeoutSeconds: z.number().int().min(1).max(600).default(5),
  // #444 归因窗口（分钟）：转化回传距点击超过该窗口即不予归因（422）。
  // 默认 10080 = 7 天，与既有 ct3 TOKEN_TTL_MS 一致，升级不改变现网行为。
  // 上限 43200 = 30 天；点击上下文 DO 的 TTL 为 7 天，超 7 天的窗口只影响签名校验，
  // 上下文缺失时冗余快照仍可由回传 body 提供（见 postback.ts 注释）。
  attributionWindowMinutes: z.number().int().min(1).max(129600).default(10080),
  autosave: bool.default(false),
  adminByIp: bool.default(true),
  trackingCookies: bool.default(true),
  phpLandings: bool.default(true),
  ignorePrefetch: bool.default(true),
  // #对标：报表「今天」日界时区（IANA）；默认 Asia/Shanghai 与历史一致。
  // Q1.1/#947/#942：服务端 IANA 校验，非法时区在写入即拒绝（读取端 utcOffsetMs 已回退 UTC+8，不破坏存量）。
  reportTimezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .default("Asia/Shanghai")
    .refine((v) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: v }).format(0);
        return true;
      } catch {
        return false;
      }
    }, "reportTimezone must be an IANA zone name (e.g. Asia/Shanghai)"),
  /** 全局 Redirection Middleware URL 模板（空串=关闭，须含 `{target}` 占位符）。关闭时回退 without_referrer。 */
  redirectionMiddlewareUrl: z
    .string()
    .trim()
    .max(2048)
    .default("")
    .refine(isValidMiddlewareTemplate, "redirectionMiddlewareUrl must be an HTTPS URL containing {target}"),
  /** 托管中间页 `/lp-go` 可选目标主机白名单（逗号/换行分隔；空=仅校验 https 协议）。 */
  middlewareAllowedHosts: z.string().max(4000).default(""),
  /** 托管中间页 `/lp-go` 条件过滤与 A/B 权重分发规则（复用 Flow 过滤器）。 */
  middlewareRoutingRules: middlewareRoutingRulesSchema.default([]),
  aliases: aliasSchema,
});

export type MainSettings = z.infer<typeof mainSettingsSchema>;

const botUaRulesSchema = z
  .array(
    z.object({
      id: z.string().regex(/^[A-Za-z0-9:_-]{1,100}$/),
      pattern: z.string().min(1).max(256),
      match: z.enum(["exact", "prefix", "contains"]),
      enabled: z.boolean(),
      category: z.string().max(100),
      source: z.string().max(160),
      comment: z.string().max(500),
    }),
  )
  .max(BOT_UA_RULE_LIMIT)
  .superRefine((rules, ctx) => {
    const error = validateUaRules(rules);
    if (error) ctx.addIssue({ code: "custom", message: error });
  });

export const botSettingsSchema = z
  .object({
    enableUserAgentList: bool.default(true),
    enableIpList: bool.default(true),
    emptyUaAsBot: bool.default(false),
    skipBotCost: bool.default(false),
    extraIpList: z.string().max(20000).default(""),
    extraSignatures: z.string().max(20000).default(""),
    uaRules: botUaRulesSchema.default([]),
    // #304 数据中心 ASN 名单（内置 + 自定义）：只驱动影子观察证据，不改 isBot 布尔。
    // 缺省安全侧——关闭、名单为空 = 不拦截、不排除。
    enableDatacenterAsnList: bool.default(false),
    customAsnList: z.string().max(20000).default(""),
    // #304 信任 ASN/IP 排除名单：优先于名单拒绝；也仅作用于影子证据，不改 isBot。
    enableTrustedBotList: bool.default(false),
    trustedAsnList: z.string().max(20000).default(""),
    trustedIpList: z.string().max(20000).default(""),
    // #446：多信号证据档位。shadow=只写证据不改判定（默认，安全侧）；
    // enforce=证据分数达阈值即判 Bot。kill switch 见 env.BOT_ENFORCEMENT=off。
    evidenceMode: z.enum(["shadow", "enforce"]).default("shadow"),
    evidenceThreshold: z.number().int().min(1).max(100).default(70),
  })
  .superRefine((value, ctx) => {
    if (new TextEncoder().encode(JSON.stringify(value)).length > BOT_SETTINGS_BYTE_LIMIT)
      ctx.addIssue({
        code: "custom",
        message: `Bot settings must use at most ${BOT_SETTINGS_BYTE_LIMIT} UTF-8 bytes.`,
      });
  });

export type BotSettings = z.infer<typeof botSettingsSchema>;

// IP 信誉（B 阶段）：与 isBot 正交；默认关闭、observe-only。
// proxyClasses 决定哪些类别算“代理”；hosting 默认计入（用户 2026-11-25 决策）。
export const ipReputationSchema: z.ZodType<IpReputationSettings> = z.object({
  enabled: z.boolean().default(DEFAULT_IP_REPUTATION_SETTINGS.enabled),
  proxyClasses: z
    .array(z.enum(["tor", "vpn", "hosting", "abuse"]))
    .min(1)
    .default([...DEFAULT_IP_REPUTATION_SETTINGS.proxyClasses]),
  useTrustedLists: z.boolean().default(DEFAULT_IP_REPUTATION_SETTINGS.useTrustedLists),
  observeOnly: z.boolean().default(DEFAULT_IP_REPUTATION_SETTINGS.observeOnly),
});

export const systemSettingsSchema = z.object({
  auditLogRetentionDays: nonNegInt(3650).default(7),
  lpTokenMinutes: nonNegInt(100000).default(1440),
  archiveRetentionDays: nonNegInt(3650).default(60),
  reportDisplay: z.enum(["tree", "table"]).default("tree"),
  reportConversionDate: z.enum(["click", "conversion"]).default("click"),
  statsEnabled: bool.default(true),
  statsRetentionDays: nonNegInt(3650).default(256),
  postbackQueueDelaySeconds: nonNegInt(900).default(10),
  s2sRetryBaseSeconds: z.number().int().min(5).max(300).default(15),
  reportCacheTtlSeconds: z.number().int().min(10).max(3600).default(120),
  statsCacheTtlSeconds: z.number().int().min(10).max(1800).default(60),
  backfillIntervalMinutes: nonNegInt(60).default(5),
});

export type SystemSettings = z.infer<typeof systemSettingsSchema>;

export const privacySettingsSchema = z.object({
  allowCollectingData: bool.default(true),
  ipMode: z.enum(IP_MODES).default("full"),
  consentMode: z.enum(CONSENT_MODES).default("off"),
  honorGpc: bool.default(false),
});

export const postbackAliasesSchema = z.object({
  subid: z
    .array(z.string().trim().min(1).max(50))
    .max(20)
    .default([...DEFAULT_POSTBACK_ALIASES.subid]),
  status: z
    .array(z.string().trim().min(1).max(50))
    .max(20)
    .default([...DEFAULT_POSTBACK_ALIASES.status]),
  payout: z
    .array(z.string().trim().min(1).max(50))
    .max(20)
    .default([...DEFAULT_POSTBACK_ALIASES.payout]),
  tid: z
    .array(z.string().trim().min(1).max(50))
    .max(20)
    .default([...DEFAULT_POSTBACK_ALIASES.tid]),
  date: z
    .array(z.string().trim().min(1).max(50))
    .max(20)
    .default([...DEFAULT_POSTBACK_ALIASES.date]),
});

export type PostbackAliases = z.infer<typeof postbackAliasesSchema>;

export const postbackSettingsSchema = z.object({
  aliases: postbackAliasesSchema.default(() => postbackAliasesSchema.parse({})),
});

const customMetricSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  // #14：公式白名单——只允许基础指标名、数字、+ - * / 与括号（shared/custom-metrics.ts 解析）。
  formula: z
    .string()
    .trim()
    .min(1)
    .max(CUSTOM_METRIC_MAX_LENGTH)
    .superRefine((v, ctx) => {
      const err = formulaError(v);
      if (err) ctx.addIssue({ code: "custom", message: err });
    }),
  format: z.enum(["number", "money", "percent"]).default("number"),
  decimals: z.number().int().min(0).max(6).default(2),
  // #48 Highlighting：每指标最多 2 条规则（如 profit<0 红 / roi>=0.3 绿）。
  highlighting: z
    .array(
      z.object({
        op: z.enum(["<", "<=", ">", ">="]),
        threshold: z.number(),
        tone: z.enum(["neg", "pos"]),
      }),
    )
    .max(HIGHLIGHT_RULES_MAX)
    .default([]),
});

export const customMetricsSchema = z.object({ items: z.array(customMetricSchema).max(50).default([]) });

const conversionTypeSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  values: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
  includeInConversions: bool.default(true),
  includeInRevenue: bool.default(true),
  sendPostback: bool.default(false),
  offerCapacity: z.enum(["increase", "decrease", "ignore"]).optional(),
  // #49：Next statuses——有向合法流转（有向图边，自环由编辑器/校验拒绝）。
  nextStatuses: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
  // #296：转化类型 Tracking 代码片段（Postback URL/Pixel/JS Script 的编辑保存区）。
  // 纯配置存储（app_settings JSON），不发请求；供运营在编辑器复制/粘贴，运行时未消费。
  // `.default("")` 在读取时把缺省项补成空串；`.optional()` 让 TS 类型允许缺省（存量默认项/测试夹具不需逐个补齐）。
  trackingSnippet: z.string().max(4000).default("").optional(),
});

export type ConversionType = z.infer<typeof conversionTypeSchema>;
export type ConversionTypes = z.infer<typeof conversionTypesSchema>;

export const conversionTypesSchema = z.object({
  items: z
    .array(conversionTypeSchema)
    .max(50)
    .default(
      DEFAULT_CONVERSION_TYPES.map((item) => ({
        ...item,
        values: [...item.values],
        nextStatuses: [...item.nextStatuses],
      })),
    ),
});

const geoProfileSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  countries: z.array(z.string().trim().min(1).max(80)).max(300).default([]).transform(normalizeCountryValues),
});

// —— #142 Geo profiles 预置：对齐 Keitaro demo v11 全量 14 条口径（modal-geo-profiles-full.txt）——
// 顺序对齐 Keitaro 列表；组合条目（尾部 3 条）复用基础清单 Set 去重；新增条目国家明细为
// 行业通行集合（Keitaro 未随文档发布逐国清单 [未验证]）。
// 值域 = ISO 3166-1 alpha-2 码（与 country 过滤器/引擎 dims.country 全等匹配口径一致——
// 插入 flow 过滤器即用；Keitaro 同为码清单）。
// 注意 default 仅影响「从未保存过 geo_profiles」的库——已保存的存量数据是用户数据，不动
//（可在 UI 手动补建，预置语义与 Keitaro 一致）。
const GEO_COUNTRIES = {
  usaCanada: ["US", "CA"],
  westEurope: [
    "GB",
    "DE",
    "FR",
    "IT",
    "AT",
    "CH",
    "ES",
    "NL",
    "BE",
    "DK",
    "SE",
    "NO",
    "PT",
    "FI",
    "IS",
    "IE",
    "LU",
    "MC",
    "AD",
    "GI",
    "GR",
    "MT",
    "SM",
    "VA",
    "FO",
    "CY",
  ],
  europe: [
    "AL",
    "GB",
    "DE",
    "FR",
    "IT",
    "AT",
    "CH",
    "ES",
    "NL",
    "BE",
    "DK",
    "SE",
    "NO",
    "PT",
    "FI",
    "IS",
    "IE",
    "LU",
    "MC",
    "AD",
    "GI",
    "GR",
    "MT",
    "SM",
    "VA",
    "FO",
    "CY",
    "BY",
    "BA",
    "BG",
    "HR",
    "CZ",
    "EE",
    "HU",
    "LV",
    "LT",
    "MK",
    "MD",
    "ME",
    "PL",
    "RO",
    "RS",
    "SK",
    "SI",
    "UA",
  ],
  englishSpeaking: ["US", "GB", "CA", "AU", "NZ", "IE", "ZA", "SG", "JM", "TT", "GY", "BB"],
};

const GEO_PROFILE_PRESETS = [
  { id: "usa-canada", name: "USA and Canada", countries: GEO_COUNTRIES.usaCanada },
  { id: "west-europe", name: "West Europe", countries: GEO_COUNTRIES.westEurope },
  { id: "europe", name: "Europe", countries: GEO_COUNTRIES.europe },
  {
    id: "exussr",
    name: "exUSSR",
    countries: ["RU", "UA", "BY", "KZ", "UZ", "AZ", "GE", "AM", "MD", "KG", "TJ", "TM", "LV", "LT", "EE"],
  },
  { id: "english-speaking", name: "English-Speaking", countries: GEO_COUNTRIES.englishSpeaking },
  { id: "german-speaking", name: "German-Speaking", countries: ["AT", "CH", "LI", "LU", "DK", "DE"] },
  {
    id: "french-speaking",
    name: "French-Speaking",
    countries: ["FR", "BE", "CH", "CA", "LU", "MC", "HT", "SN", "CI", "CM", "MG"],
  },
  {
    id: "portuguese-speaking",
    name: "Portuguese-Speaking",
    countries: ["PT", "BR", "AO", "MZ", "CV", "GW", "ST", "TL"],
  },
  {
    id: "spanish-speaking",
    name: "Spanish-Speaking",
    countries: [
      "CO",
      "ES",
      "AR",
      "MX",
      "VE",
      "PE",
      "CL",
      "EC",
      "GT",
      "CU",
      "DO",
      "HN",
      "BO",
      "SV",
      "NI",
      "PY",
      "CR",
      "UY",
      "PA",
      "GQ",
    ],
  },
  { id: "italian-speaking", name: "Italian-Speaking", countries: ["IT", "CH", "SM", "VA"] },
  { id: "north-america", name: "North America", countries: ["US", "CA", "MX"] },
  {
    id: "usa-canada-and-europe",
    name: "USA, Canada and Europe",
    countries: [...new Set([...GEO_COUNTRIES.usaCanada, ...GEO_COUNTRIES.europe])],
  },
  {
    id: "english-speaking-and-west-europe",
    name: "English-Speaking and West Europe",
    countries: [...new Set([...GEO_COUNTRIES.englishSpeaking, ...GEO_COUNTRIES.westEurope])],
  },
  {
    id: "english-speaking-and-europe",
    name: "English-Speaking and Europe",
    countries: [...new Set([...GEO_COUNTRIES.englishSpeaking, ...GEO_COUNTRIES.europe])],
  },
];

export const geoProfilesSchema = z.object({
  items: z.array(geoProfileSchema).max(200).default(GEO_PROFILE_PRESETS),
});

// —— 流量源 / 联盟模板库（MaxConv 导入的派生结果，非上游原生资源）——
// 上游无模板 API：模板由已同步的 traffic-source / affiliate-network 记录按 token 槽位与
// postback 字段去重推导而来，见 ops/scripts/dev/sync-maxconv.mjs 的 templates 模式。
const templateSlotSchema = z.object({
  key: z.string().trim().min(1).max(20), // cost | src_clid | t1..t20
  parameter: z.string().trim().max(100).default(""),
  placeholder: z.string().trim().max(200).default(""),
  label: z.string().trim().max(100).default(""),
  role: z.string().trim().max(50).nullable().default(null),
  enabled: bool.default(true),
});

export const sourceTemplateSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  transMode: z.string().trim().max(50).nullable().default(null),
  tokenString: z.string().max(2000).nullable().default(null),
  slots: z.array(templateSlotSchema).max(30).default([]),
  basedOn: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
});

const postbackHolderSchema = z.object({
  clid: z.string().max(200).nullable().default(null),
  payout: z.string().max(200).nullable().default(null),
  currency: z.string().max(200).nullable().default(null),
  txid: z.string().max(200).nullable().default(null),
  event: z.string().max(200).nullable().default(null),
  status: z.string().max(200).nullable().default(null),
  uri: z.string().max(200).nullable().default(null),
});

export const networkTemplateSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  preferMethod: z.string().trim().max(50).nullable().default(null),
  autoClickId: z
    .object({
      enable: bool.default(false),
      suffix: z.string().max(500).default(""),
      clidParam: z.string().max(100).default(""),
    })
    .default(() => ({ enable: false, suffix: "", clidParam: "" })),
  postbackHolder: postbackHolderSchema.default(() => postbackHolderSchema.parse({})),
  basedOn: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
});

export const templatesSchema = z.object({
  sources: z.array(sourceTemplateSchema).max(100).default([]),
  networks: z.array(networkTemplateSchema).max(100).default([]),
});

export type SourceTemplate = z.infer<typeof sourceTemplateSchema>;
export type NetworkTemplate = z.infer<typeof networkTemplateSchema>;
export type Templates = z.infer<typeof templatesSchema>;

// —— Geo & IP DBs（spec §7）。默认 autoUpdate=false：部署后不自动抓取；默认 03:37 UTC。
// sources 只保存覆盖项（enabled/cadence）；读取时用 shared/ip-db-sources.ts 的
// normalizeIpDbSettings 按目录补默认、丢弃未知 id。目录本身不可在 UI 编辑。
export const ipDbsSchema: z.ZodType<IpDbSettings> = z.object({
  autoUpdate: z.boolean().default(false),
  updateHourUtc: z.number().int().min(0).max(23).default(IP_DB_DEFAULT_UPDATE_HOUR_UTC),
  updateMinuteUtc: z.number().int().min(0).max(59).default(IP_DB_DEFAULT_UPDATE_MINUTE_UTC),
  sources: z
    .record(
      z.string(),
      z.object({
        enabled: z.boolean(),
        cadence: z.enum(["daily", "weekly", "monthly"]),
      }),
    )
    .default({}),
});

/** 设置页 key 白名单；同时作为 API 的合法 key 集合。 */
export const SETTINGS_SCHEMAS = {
  main: mainSettingsSchema,
  bots: botSettingsSchema,
  system: systemSettingsSchema,
  privacy: privacySettingsSchema,
  postback: postbackSettingsSchema,
  custom_metrics: customMetricsSchema,
  conversion_types: conversionTypesSchema,
  geo_profiles: geoProfilesSchema,
  templates: templatesSchema,
  ip_dbs: ipDbsSchema,
  ip_reputation: ipReputationSchema,
} as const;

export type SettingsKey = keyof typeof SETTINGS_SCHEMAS;

export const SETTINGS_KEYS = Object.keys(SETTINGS_SCHEMAS) as SettingsKey[];

export function isSettingsKey(key: string): key is SettingsKey {
  return (SETTINGS_KEYS as string[]).includes(key);
}

export function defaultSettings(key: SettingsKey): unknown {
  if (key === "templates") return cloneBuiltinTemplates();
  // 每个 schema 的所有字段都有 default，空对象即可得到完整默认值。
  return SETTINGS_SCHEMAS[key].parse({});
}

export function parseSettingsValue(key: SettingsKey, value: unknown): Record<string, unknown> {
  const parsed = SETTINGS_SCHEMAS[key].safeParse(value);
  if (!parsed.success) {
    const err = new Error("validation failed") as Error & { issues?: unknown };
    err.issues = parsed.error.issues;
    throw err;
  }
  return parsed.data as Record<string, unknown>;
}

/** 合并多行存储值；坏 JSON 的行回落到默认值而不是让整页 500。 */
export function mergeStoredSettings(rows: Array<{ key: string; value: string }>): Record<SettingsKey, unknown> {
  const out = Object.fromEntries(SETTINGS_KEYS.map((k) => [k, defaultSettings(k)])) as Record<SettingsKey, unknown>;
  for (const row of rows) {
    if (!isSettingsKey(row.key)) continue;
    try {
      const parsed = parseSettingsValue(row.key, JSON.parse(row.value));
      if (row.key === "templates") {
        const t = parsed as Templates;
        const builtin = cloneBuiltinTemplates();
        out.templates = {
          sources: t.sources.length > 0 ? t.sources : builtin.sources,
          networks: t.networks.length > 0 ? t.networks : builtin.networks,
        };
      } else {
        out[row.key] = parsed;
      }
    } catch {
      /* 单行损坏：保留默认值，UI 仍可打开并重新保存 */
    }
  }
  return out;
}
