import { MODULAR_LANDING_MAX_BYTES, modularContentSchema } from "../../shared/landing-modular";
// entities.ts —— 7 个管理对象的 schema + SQL 构造器（单一真源）。
// 字段名 API/DB 统一 snake_case（与 /api/admin/clicks 的 query 参数风格一致）。
// 标识符（表名/列名）只来自本文件的静态注册表，永不拼接用户输入；值一律走 `?` 绑定。
import { z } from "zod";
import {
  offerOnDeadLinkSchema,
  offerOutboundModeSchema,
  parseOfferMetadata,
  parseOfferProbeStatus,
  serializeOfferMetadata,
} from "../../shared/offer-metadata";
import { campaignTransferTargetError, FLOW_ACTION_TYPES, validFlowDirectUrl } from "../../shared/flow-schema";
import { landingRoutingRulesSchema } from "../../shared/landing-routing";
import { flowFilterRowError, parseFlowFilters, parseInboundAliases } from "../../shared/flow-filters";

import { LIST_RULE_TYPES, ruleError, safeBlockRedirect, type ListRule } from "./list-rules";
import { isAllowedOutboundPostbackUrlTemplate, MAX_POSTBACK_TARGETS } from "./outbound-url";
import { safeMonitoringUrl } from "./monitoring-network";
import { POSTBACK_STATUSES, readSourcePostbackScope } from "../../shared/postback-statuses";
import { parseS2SStatusMapping } from "../../shared/s2s-status-mapping";
import { validOfferUrl } from "./offer-url";
import { isLandingRedirectTemplate } from "./click-response";
import { flowCampaignIdsSql, flowRowColumns, flowVisibleForCampaignSql, linkedFlowColumns } from "./flow-visibility";
import { D1_MAX_BIND_PARAMS, queryAll } from "../infra/db";

const idRef = z.string().trim().min(1).max(128).nullable().default(null);
const notes = z.string().trim().max(2000).nullable().default(null);

const name = z.string().trim().min(1).max(200);
const status = z.enum(["active", "paused", "archived"]).default("active");
const bool01 = z.union([z.literal(0), z.literal(1)]).default(0);
const bool01On = z.union([z.literal(0), z.literal(1)]).default(1);

const inboundParameters = z.preprocess(
  (value) => (value !== null && typeof value === "object" && !Array.isArray(value) ? JSON.stringify(value) : value),
  z
    .string()
    .trim()
    .max(20000)
    .nullable()
    .default(null)
    .refine((value) => {
      if (!value) return true;
      try {
        return parseInboundAliases(JSON.parse(value)).ok;
      } catch {
        return false;
      }
    }, "inbound_parameters must map canonical parameter names to safe query parameter aliases"),
);

const postbackUrl = () =>
  z
    .string()
    .trim()
    .max(2048)
    .nullable()
    .default(null)
    .refine(
      (v) => v == null || v === "" || isAllowedOutboundPostbackUrlTemplate(v),
      "must be a public http(s) callback URL without credentials or a custom port",
    );

/** 结构化多行配置：[{name,value}] 的 JSON 文本；urlValues=true 时 value 必须是 http(s) URL。 */
const jsonRows = (opts: { urlValues?: boolean } = {}) =>
  z
    .string()
    .trim()
    .max(20000)
    .nullable()
    .default(null)
    .refine(
      (v) => {
        if (v == null || v === "") return true;
        try {
          const o = JSON.parse(v);
          return (
            Array.isArray(o) &&
            o.length <= 50 &&
            o.every(
              (r) =>
                r &&
                typeof r === "object" &&
                typeof r.name === "string" &&
                r.name.trim().length > 0 &&
                r.name.length <= 100 &&
                typeof r.value === "string" &&
                r.value.length <= 2048 &&
                (!opts.urlValues || r.value === "" || isAllowedOutboundPostbackUrlTemplate(r.value)),
            )
          );
        } catch {
          return false;
        }
      },
      opts.urlValues
        ? "rows must be JSON array of {name, value: http(s) URL}"
        : "rows must be JSON array of {name, value}",
    )
    // #293：重复键拒绝保存（而非 last-wins 静默丢配置，与 Keitaro 行为一致）；
    // 错误信息指明第几行重复与键名，便于运营定位。空行名不参与查重
    //（UI 提交前已过滤未命名行；此处仅约束手工 JSON 编辑）。
    .superRefine((v, ctx) => {
      if (v == null || v === "") return;
      try {
        const o: unknown = JSON.parse(v);
        if (!Array.isArray(o)) return;
        const seen = new Map<string, number>();
        for (let i = 0; i < o.length; i++) {
          const name = String((o[i] as { name?: unknown } | null)?.name ?? "").trim();
          const prev = seen.get(name);
          if (prev !== undefined) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `duplicate row name at row ${i + 1}: "${name}" (first seen at row ${prev + 1})`,
            });
          } else {
            seen.set(name, i);
          }
        }
      } catch {
        /* 结构合法性由上方 refine 承担 */
      }
    });

/** #72：Keitaro Statuses 枚举（#348 起八项含 rebill，小写 id）。口径说明：与 Settings → Conversion types
 * 的 6 默认类型（无 new）不同——Statuses 是 Keitaro 回传过滤状态，含 new（未确认）；
 * postback 落库时仍经 normalizeConversionStatus 归一，此处只约束存值合法。 */

const s2sRows = z
  .string()
  .trim()
  .max(20000)
  .nullable()
  .default(null)
  .refine((v) => {
    if (v == null || v === "") return true;
    try {
      const o = JSON.parse(v);
      return (
        Array.isArray(o) &&
        o.length <= MAX_POSTBACK_TARGETS &&
        o.every((r) => {
          if (!r || typeof r !== "object") return false;
          if (!(
            typeof r.name === "string" &&
            r.name.trim().length > 0 &&
            r.name.length <= 100 &&
            typeof r.value === "string" &&
            r.value.length <= 2048 &&
            (r.value === "" || isAllowedOutboundPostbackUrlTemplate(r.value))
          ))
            return false;
          if (r.method !== undefined && r.method !== "GET" && r.method !== "POST") return false;
          if (r.statuses !== undefined) {
            if (
              !Array.isArray(r.statuses) ||
              r.statuses.length > POSTBACK_STATUSES.length ||
              r.statuses.some((s: unknown) => !POSTBACK_STATUSES.includes(String(s) as never))
            )
              return false;
          }
          if (r.params !== undefined) {
            const paramsOk = (p: unknown): boolean => {
              if (!p || typeof p !== "object") return false;
              const q = p as { name?: unknown; value?: unknown };
              return (
                typeof q.name === "string" &&
                q.name.trim().length > 0 &&
                q.name.length <= 100 &&
                typeof q.value === "string" &&
                q.value.length <= 256
              );
            };
            if (!Array.isArray(r.params) || r.params.length > 20 || r.params.some((p: unknown) => !paramsOk(p)))
              return false;
          }
          return true;
        })
      );
    } catch {
      return false;
    }
  }, "rows must be JSON array of {name, value: http(s) URL, method?, statuses?, params?}");

export const offerSchema = z.object({
  name,
  url: z.string().trim().max(2048).refine(validOfferUrl, "url must be an absolute HTTP(S) URL with a hostname"),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/, "currency must be ISO-4217")
    .default("USD"),
  payout: z.number().min(0).max(1_000_000).default(0),
  status,
  // F7 #16：Offer Settings / Values。
  group_name: z.string().trim().max(200).nullable().default(null),
  network_id: idRef,
  offer_type: z.enum(["local", "redirect", "preload", "action"]).default("local"),
  redirect_type: z.enum(["301", "302", "meta", "js", "remote", "formsubmit", "curl"]).default("302"),
  settings: jsonRows(),
  values_json: jsonRows(),
  // Schema/API 对齐 epic（0029）：#139 payout 结算口径 + #143 capacity 存储半边 +
  // country（官方文档 note-only 备注——国家定向走 flow country filter，不进点击链）。
  // daily_cap >0 且 conversion_cap_enabled=0 视为未启用（superRefine 不强绑，运营半配置不报错）。
  country: countryList(),
  payout_type: z.enum(["CPA", "CPC"]).nullable().default(null),
  payout_upsell: bool01,
  payout_auto: bool01,
  conversion_cap_enabled: bool01,
  daily_cap: z.number().int().min(0).max(1_000_000_000).nullable().default(null),
  total_cap: z.number().int().min(0).max(1_000_000_000).nullable().default(null),
  conversion_timezone: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .default(null)
    .refine((v) => {
      if (v == null || v === "") return true;
      try {
        new Intl.DateTimeFormat("en", { timeZone: v }).format(0);
        return true;
      } catch {
        return false;
      }
    }, "conversion_timezone must be an IANA zone name"),
  alternative_offer_id: idRef,
  metadata_json: z
    .union([z.string().max(50_000), z.record(z.string(), z.unknown())])
    .nullable()
    .default(null)
    .transform((v) => {
      if (v == null || v === "") return null;
      return serializeOfferMetadata(parseOfferMetadata(v));
    }),
  outbound_mode: offerOutboundModeSchema.default("direct"),
  hide_referer: bool01,
  probe_status_json: z
    .union([z.string().max(10_000), z.record(z.string(), z.unknown())])
    .nullable()
    .default(null)
    .transform((v) => {
      if (v == null || v === "") return null;
      const parsed = parseOfferProbeStatus(v);
      return parsed ? JSON.stringify(parsed) : null;
    }),
  on_dead_link: offerOnDeadLinkSchema.default("pause_and_fallback"),
  notes,
});

/** 0029：country 备注 JSON string[]——2 字母国家码，≤100 项（官方语义 note-only）。 */
function countryList() {
  return (
    z
      .string()
      .trim()
      .max(1200)
      .nullable()
      .default(null)
      .refine((v) => {
        if (v == null || v === "") return true;
        try {
          const o = JSON.parse(v);
          return (
            Array.isArray(o) && o.length <= 100 && o.every((c) => typeof c === "string" && /^[A-Za-z]{2}$/.test(c))
          );
        } catch {
          return false;
        }
      }, "country must be JSON array of 2-letter codes (note-only, targeting via flow filters)")
      // #293：重复码拒绝（大小写不敏感）——避免 UI 多选与人工 JSON 编辑混入冗余项。
      .superRefine((v, ctx) => {
        if (v == null || v === "") return;
        try {
          const o: unknown = JSON.parse(v);
          if (!Array.isArray(o)) return;
          const seen = new Set<string>();
          for (let i = 0; i < o.length; i++) {
            const code = String(o[i]).toUpperCase();
            if (seen.has(code)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: `country must not contain duplicate codes: "${String(o[i])}" at row ${i + 1}`,
              });
            }
            seen.add(code);
          }
        } catch {
          /* 结构合法性由上方 refine 承担 */
        }
      })
  );
}

/** F7 #9：黑白名单 JSON 字符串（数组 [{type,value}]），逐条校验类型/IPv4 CIDR/国家码。 */
const listRulesJson = z
  .string()
  .trim()
  .max(20000)
  .nullable()
  .default(null)
  .refine((v) => {
    if (v == null || v === "") return true;
    try {
      const o = JSON.parse(v);
      return (
        Array.isArray(o) &&
        o.every(
          (r) =>
            r &&
            typeof r === "object" &&
            LIST_RULE_TYPES.includes(r.type) &&
            typeof r.value === "string" &&
            ruleError(r as ListRule) === null,
        )
      );
    } catch {
      return false;
    }
  }, "blacklist/whitelist must be JSON array of {type:ip|country|ua|referrer|ip_class, value}");

export const campaignSchema = z.object({
  name,
  default_offer_id: idRef,
  default_source_id: idRef, // F2：点击时 sourceId 的第三优先级（查询参数 > token > 本值）
  state: z.enum(["active", "inactive"]).default("inactive"),
  blacklist: listRulesJson,
  whitelist: listRulesJson,
  list_mode: z.enum(["blacklist", "whitelist"]).default("blacklist"),
  block_redirect: z
    .string()
    .trim()
    .max(2048)
    .nullable()
    .default(null)
    .refine((v) => v == null || v === "" || safeBlockRedirect(v) !== null, "block_redirect must be an http(s) URL"),
  // F7 #15：Campaign General / Parameters / S2S postbacks。
  domain_id: idRef,
  alias: z.string().trim().max(128).nullable().default(null),
  group_name: z.string().trim().max(200).nullable().default(null),
  flow_rotation: z.enum(["weighted", "sequential", "random"]).default("weighted"),
  cost_model: z.enum(["cpc", "cpm", "cpv", "cpa", "fixed"]).default("cpc"),
  cost: z.number().min(0).max(1_000_000_000).default(0),
  parameters: jsonRows(),
  inbound_parameters: inboundParameters,
  // #72：S2S postbacks 结构化行——{name, value: http(s) URL, method?: GET|POST,
  // statuses?: Keitaro 7 状态枚举, params?: [{name, value}]}。与 issue 正文"后端无需改"
  // 的妥协：纯 {name,value} 表达不了 Method/Statuses/参数矩阵，schema 扩展是可选键、
  // 旧数据（[{name,value}]）完全兼容，存量校验/单测（ftp://x → 400）语义不变。
  s2s_postbacks: s2sRows,
  // #71：Code settings 三开关（Tracking tab 持久化到 campaign 行）。
  send_se_referrer: bool01,
  use_title_as_keyword: bool01,
  send_query_params: bool01,
  // Schema/API 对齐 epic（0029）：#135 存储面——cookies_ttl / {campaign} token /
  // visitor 绑定维度 / 自动成本。消费（Set-Cookie/TTL 控制、出站 URL 替换）挂 #135 运行时。
  cookies_ttl: z.number().int().min(1).max(31_536_000).nullable().default(null),
  token: z.string().trim().max(256).nullable().default(null),
  bind_visitors: z.enum(["s", "sl", "slo"]).nullable().default(null),
  /** #1033 点击状态分档策略：auto（默认自动派生）| edge（零同步 DO/D1）| tracked（异步追踪）| exact（强一致 DO）。 */
  state_policy: z.enum(["auto", "edge", "tracked", "exact"]).nullable().default(null),
  cost_auto: bool01On,
  notes,
});

/** Shared parser accepts v2 and known legacy rows. Unknown or invalid rows cannot be saved as executable rules. */
// Limit stored input before the existing trim normalization. Default keeps dormant
// conditions; only Regular/Forced execute them (validated on the final Flow below).
const flowFilters = z
  .string()
  .refine((value) => value.length <= 32768, "filters must contain no more than 32768 characters")
  .trim()
  .nullable()
  .default(null);

/** #104-S1：Flow 多行 rotation 行（新表 flow_schema_rows）。API 传输为行数组，
 * 不落 flows 列；admin flows PUT 事务内整组替换。行 offer 缺省时点击侧回退 flow.offer_id。 */
export const flowSchemaRow = z.object({
  landing_id: idRef,
  offer_id: idRef,
  weight: z.number().int().min(0).max(10_000).default(100), // 相对权重，行和≠100 允许；全 0 → 点击侧回退 flow 默认
  position: z.number().int().min(0).max(10_000).default(0),
});
export const flowRowsSchema = z.array(flowSchemaRow).max(50).default([]);

const poolTarget = z
  .string()
  .trim()
  .regex(/^[1-9]\d{0,18}$/, "target must be a positive object ID");
const poolWeight = z.number().int().min(0).max(10_000).default(100);
const poolPosition = z.number().int().min(0).max(10_000).default(0);
export const flowLandingPoolSchema = z
  .array(
    z
      .object({
        landing_id: poolTarget,
        weight: poolWeight,
        position: poolPosition,
      })
      .strict(),
  )
  .max(50);
export const flowOfferPoolSchema = z
  .array(
    z
      .object({
        offer_id: poolTarget,
        weight: poolWeight,
        position: poolPosition,
      })
      .strict(),
  )
  .max(50);

export const flowSchema = z
  .object({
    landing_offer_mode: z.enum(["paired", "independent"]).default("paired"),
    schema_revision: z.string().min(1).max(128).default("legacy"),
    campaign_id: idRef,
    name,
    offer_id: idRef,
    landing_id: idRef,
    // #73：is_default 三态——0 Regular / 1 Default / 2 Forced（强制 rotation）。
    // bool01 被多 schema 共用禁全局改，flows 专属扩 literal(2)；#101 起 DB CHECK
    // (0,1,2)（0024）+ 点击侧三层决策接线（click.ts），三态全链路生效。
    is_default: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(0),
    state: z.enum(["active", "inactive"]).default("active"), // F3：inactive 不参与点击决策
    filters: flowFilters, // F3 二期：过滤条件（JSON 文本）
    weight: z.number().int().min(0).max(10_000).default(100), // 相对权重，0 = 不参与轮换
    position: z.number().int().min(0).max(10_000).default(0),
    // F7 #17：Collect clicks / Schema / Monitoring / Notes。
    collect_clicks: bool01On,
    schema_type: z.enum(["redirect", "preload", "action"]).default("redirect"),
    // #138：Offer selection 时机（Keitaro StreamObject offer_selection，0030 列）——
    // before_click 签发时绑 offer（现状默认）；after_click 延迟到 LP 出站再选
    // （引擎接线挂 #108 输出层 PR-2，快照字段先随本批定型）。
    offer_selection: z.enum(["before_click", "after_click"]).default("before_click"),
    // #104-S2：Direct URL schema（Keitaro「Direct Redirect」）——direct_url 完全取代 offer 决策。
    // 仅 https、可空；与 rows 互斥（admin 写入层拦截）；「非本域」防御性校验在点击侧（zod 层不知部署域）。
    direct_url: z
      .string()
      .trim()
      .max(2048)
      .nullable()
      .default(null)
      .refine(
        (v) => v == null || v === "" || validFlowDirectUrl(v),
        "direct_url must be an external https:// URL without credentials",
      ),
    // #104-S3：Action schema（Keitaro「Action」）——action_type 非空时完全取代 offer 决策。
    // Content payloads retain exact bytes; transfer payloads are validated as a Campaign ID below.
    action_type: z.enum(FLOW_ACTION_TYPES).nullable().default(null),
    action_payload: z
      .string()
      .refine(
        (v) => v == null || new TextEncoder().encode(v).length <= 65_536,
        "action_payload must be <= 64KB (UTF-8)",
      )
      .nullable()
      .default(null),
    monitoring: bool01,
    notes,
    // Flow 级自定义 Bot UA 模式；这里校验存储形状，写入层校验改动后的启用规则语法。
    custom_bot_ua_patterns: z
      .string()
      .max(20000)
      .nullable()
      .default(null)
      .refine((v) => {
        if (v == null || v === "") return true;
        try {
          const o = JSON.parse(v);
          return (
            Array.isArray(o) &&
            o.length <= 100 &&
            o.every(
              (r) =>
                r &&
                typeof r === "object" &&
                typeof r.pattern === "string" &&
                r.pattern.trim().length > 0 &&
                r.pattern.length <= 500 &&
                typeof r.enabled === "boolean" &&
                typeof r.comment === "string" &&
                r.comment.length <= 200,
            )
          );
        } catch {
          return false;
        }
      }, "custom_bot_ua_patterns must be a JSON array of {pattern, enabled, comment} (max 100 items)"),
  })
  .superRefine((value, ctx) => {
    if (value.is_default !== 1) {
      const parsed = parseFlowFilters(value.filters);
      if (!parsed.ok || !parsed.config.rows.every((row) => flowFilterRowError(row) === null))
        ctx.addIssue({
          code: "custom",
          path: ["filters"],
          message: "filters must satisfy the shared Flow filter contract",
        });
    }
    if (value.action_type !== "send_to_campaign") return;
    const error = campaignTransferTargetError(value.action_payload, value.campaign_id);
    if (error) ctx.addIssue({ code: "custom", path: ["action_payload"], message: error });
  });

/** Monitoring 的配置与运行时共用具体公共 URL 契约，不接受宏或内部网络目的地。 */
export const monitoringTaskSchema = z
  .object({
    target_type: z.enum(["url", "offer"]),
    target_value: z.string().trim().min(1).max(2048),
    condition_type: z.enum(["url_is_down", "not_respond", "contains", "not_contains", "always", "av_detected"]),
    condition_value: z.string().trim().max(1024).nullable().default(null),
    action_type: z.enum(["disable_flow", "do_nothing", "replace_direct_url", "webhook", "grab_from_page"]),
    action_value: z.string().trim().max(2048).nullable().default(null),
    alternative_urls: z
      .string()
      .max(32768)
      .default("")
      .transform((value) =>
        value
          .split(/\r?\n/)
          .map((url) => url.trim())
          .filter(Boolean)
          .join("\n"),
      ),
    scan_page: bool01,
    interval_minutes: z.number().int().min(1).max(1440).default(15),
    state: z.enum(["active", "paused"]).default("active"),
    task_revision: z.string().trim().min(1).max(128).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.target_type === "url" && !safeMonitoringUrl(v.target_value)) {
      ctx.addIssue({
        code: "custom",
        path: ["target_value"],
        message: "target_value must be a concrete public http(s):// URL when target_type=url",
      });
    }
    if (v.target_type === "offer" && !/^[1-9]\d{0,14}$/.test(v.target_value)) {
      ctx.addIssue({
        code: "custom",
        path: ["target_value"],
        message: "target_value must be a positive integer offer ID when target_type=offer",
      });
    }
    if ((v.condition_type === "contains" || v.condition_type === "not_contains") && !v.condition_value) {
      ctx.addIssue({
        code: "custom",
        path: ["condition_value"],
        message: "condition_value is required for contains/not_contains",
      });
    }
    if (
      v.action_type !== "disable_flow" &&
      v.action_type !== "do_nothing" &&
      !v.action_value &&
      !(v.action_type === "replace_direct_url" && v.alternative_urls)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["action_value"],
        message: "action_value is required; replacement may instead use alternative_urls",
      });
    }
    if (v.action_type === "replace_direct_url" && v.action_value && !safeMonitoringUrl(v.action_value, true)) {
      ctx.addIssue({
        code: "custom",
        path: ["action_value"],
        message: "replace_direct_url action_value must be a concrete public https:// URL",
      });
    }
    if (
      (v.action_type === "webhook" || v.action_type === "grab_from_page") &&
      v.action_value &&
      !safeMonitoringUrl(v.action_value)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["action_value"],
        message: "action_value must be a concrete public http(s):// URL",
      });
    }
    const alternatives = v.alternative_urls ? v.alternative_urls.split("\n") : [];
    const primaryCount = v.action_type === "replace_direct_url" && v.action_value ? 1 : 0;
    if (alternatives.length + primaryCount > 16 || alternatives.some((url) => !safeMonitoringUrl(url, true))) {
      ctx.addIssue({
        code: "custom",
        path: ["alternative_urls"],
        message: "replacement candidates must contain at most 16 concrete public https:// URLs",
      });
    }
  });

export const landingSchema = z
  .object({
    campaign_id: idRef,
    name,
    html: z
      .string()
      .max(1_048_576)
      .refine(
        (value) => new TextEncoder().encode(value).length <= 1_048_576,
        "Landing HTML must not exceed one MiB of UTF-8",
      )
      .nullable()
      .default(null),
    url: z.string().max(8192).nullable().default(null),
    redirect_type: z.enum(["302", "meta", "js", "double_meta", "without_referrer", "middleware"]).default("302"),
    // #294 L14：Landing Action 子选项与 Flow 共用 FLOW_ACTION_TYPES 合同（404/do nothing/show text/
    // show html/send to campaign）。运行时行为挂 #104 S3，此处先保证配置/持久化/回读一致。
    action_type: z.enum(FLOW_ACTION_TYPES).nullable().default(null),
    action_payload: z
      .string()
      .refine(
        (value) => value == null || new TextEncoder().encode(value).length <= 65_536,
        "action_payload must be <= 64KB (UTF-8)",
      )
      .nullable()
      .default(null),
    type: z.enum(["local", "redirect", "preload", "action"]).default("local"),
    // 0029 对齐 epic（#144）：state 三态对齐 offers（active/paused/archived）——维护期临时下线。
    // 点击链消费（paused/archived 被 flow 选中时跳过+权重归一）挂 #144 运行时。
    state: z.enum(["active", "paused", "archived"]).default("active"),
    // F7 #20：Group / Folder（ZIP 内容存 KV，不在此表）。
    group_name: z.string().trim().max(200).nullable().default(null),
    folder: z.string().trim().max(500).nullable().default(null),
    // 独立绑定域名与自定义 URL 别名（与 campaigns.domain_id / alias 对齐）。
    domain_id: idRef,
    alias: z
      .string()
      .trim()
      .max(128)
      .refine((v) => v === "" || /^[A-Za-z0-9._-]+$/.test(v), "alias may contain letters, digits, . _ -")
      .transform((v) => (v === "" ? null : v))
      .nullable()
      .default(null),
    // 内置条件分流规则与 A/B Test 变体池（JSON 文本，最大 512KB）。
    routing_rules: z
      .union([z.string(), landingRoutingRulesSchema])
      .nullable()
      .default(null)
      .transform((value) => {
        if (value == null || value === "") return null;
        return typeof value === "string" ? value : JSON.stringify(value);
      })
      .refine((value) => {
        if (value == null) return true;
        if (new TextEncoder().encode(value).length > 524_288) return false;
        try {
          return landingRoutingRulesSchema.safeParse(JSON.parse(value)).success;
        } catch {
          return false;
        }
      }, "Invalid landing routing_rules"),
    template_url: z
      .string()
      .trim()
      .max(1000)
      .transform((v) => (v === "" ? null : v))
      .refine((v) => {
        if (v == null) return true;
        try {
          return new URL(v).protocol === "https:";
        } catch {
          return false;
        }
      }, "template_url must be a valid https:// URL")
      .nullable()
      .default(null),
    modular_content_json: z
      .union([z.string(), modularContentSchema])
      .nullable()
      .default(null)
      .transform((value) => {
        if (value == null || value === "") return null;
        return typeof value === "string" ? value : JSON.stringify(value);
      })
      .refine((value) => {
        if (value == null) return true;
        if (new TextEncoder().encode(value).length > MODULAR_LANDING_MAX_BYTES) return false;
        try {
          return modularContentSchema.safeParse(JSON.parse(value)).success;
        } catch {
          return false;
        }
      }, "Invalid modular_content_json"),
    gate_enabled: bool01,
    gate_mode: z.enum(["off", "hmac_cookie"]).default("off"),
    gate_block_action: z.enum(["403", "safe_html", "redirect"]).default("403"),
    gate_fallback_url: z
      .string()
      .trim()
      .max(2000)
      .transform((v) => (v === "" ? null : v))
      .refine((v) => {
        if (v == null) return true;
        try {
          const parsed = new URL(v);
          return parsed.protocol === "https:" || parsed.protocol === "http:";
        } catch {
          return false;
        }
      }, "gate_fallback_url must be a valid http:// or https:// URL")
      .nullable()
      .default(null),
    gate_safe_html: z.string().max(65_536).nullable().default(null),
    gate_ttl_seconds: z.coerce.number().int().min(60).max(86_400).default(900),
  })
  .superRefine((value, ctx) => {
    if (value.type === "redirect" || value.type === "preload") {
      if (value.html !== null)
        ctx.addIssue({
          code: "custom",
          path: ["html"],
          message:
            value.type === "preload" ? "Preload Landing cannot contain HTML" : "Redirect Landing cannot contain HTML",
        });
      if (!value.url || !isLandingRedirectTemplate(value.url, "https://tracker.invalid"))
        ctx.addIssue({
          code: "custom",
          path: ["url"],
          message:
            value.type === "preload"
              ? "Preload Landing requires a valid external HTTPS URL"
              : "Redirect Landing requires a valid external HTTPS URL",
        });
    } else if (value.url !== null) {
      ctx.addIssue({ code: "custom", path: ["url"], message: "Only Redirect or Preload Landing can contain a URL" });
    }
    if (value.type === "action") {
      if (!value.action_type)
        ctx.addIssue({ code: "custom", path: ["action_type"], message: "Action Landing requires an action type" });
    } else if (value.action_type !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["action_type"],
        message: "Only Action Landing can contain an action type",
      });
    }
  });

export const sourceSchema = z.object({
  name,
  status,
  // #22：Groups 归属（名称引用；groups.name 唯一）。
  group_name: z.string().trim().max(200).nullable().default(null),
  type: z.enum(["manual", "api", "cost_pull"]).default("manual"),
  // Parameters 行：[{name,value}] JSON；凭据只存引用，不存明文 secret。
  api_config: jsonRows(),
  inbound_parameters: inboundParameters,
  // F7 #18：Template / Traffic loss / S2S postback。
  template: z.string().trim().max(128).nullable().default(null),
  traffic_loss: z.number().min(0).max(100).default(0),
  s2s_postback: postbackUrl(),
  s2s_statuses: z
    .string()
    .trim()
    .max(512)
    .nullable()
    .default(null)
    .refine(
      (value) => readSourcePostbackScope(value).ok,
      "s2s_statuses must be a JSON array of supported outbound statuses",
    ),
  // #348：S2S 状态字典（{status:mapping} 的映射来源）。JSON 对象文本列，键 ∈ POSTBACK_STATUSES、
  // 值 ≤64 字符且字符集白名单、≤50 条——校验与运行时共用 shared/s2s-status-mapping 解析器。
  s2s_status_mapping: z
    .string()
    .trim()
    .max(8192)
    .nullable()
    .default(null)
    .refine(
      (value) => parseS2SStatusMapping(value).ok,
      "s2s_status_mapping must be a JSON object mapping supported statuses to partner statuses",
    ),
  /** Source S2S 回传最低金额门槛（0=不限制；>0 时转化 revenue/payout 低于该值不触发回传）。 */
  s2s_min_payout: z.number().min(0).max(1_000_000).default(0),
});

export const networkSchema = z.object({
  name,
  status,
  notes,
  // #22：Groups 归属（名称引用；groups.name 唯一）。
  group_name: z.string().trim().max(200).nullable().default(null),
  // F7 #19：Template / Offer parameters / Postback URL；统计列无 AE 数据源，UI 显式标注未采集。
  template: z.string().trim().max(128).nullable().default(null),
  offer_parameters: jsonRows(),
  postback_url: postbackUrl(),
});

/** #22：Groups 对象本身（仅名称 + 备注；归属关系由各对象的 group_name 引用）。 */
export const groupSchema = z.object({
  name,
  notes,
});

export const domainSchema = z.object({
  hostname: z
    .string()
    .trim()
    .max(253)
    .toLowerCase()
    .refine(
      (v) => /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v),
      "hostname must be a valid domain",
    ),
  campaign_id: idRef,
  is_primary: bool01,
  // F7 #21：Group / Crawlers / Admin dashboard / HTTPS-only / Index page。
  group_name: z.string().trim().max(200).nullable().default(null),
  status: z.enum(["active", "paused"]).default("active"),
  crawlers: bool01On,
  admin_dashboard: bool01,
  https_only: bool01On,
  index_page: z.enum(["disabled", "index", "redirect"]).default("disabled"),
  // 0029 #147 面一：404 兜底成对字段 + 索引卫生（接线/robots 消费挂 #147 运行时）。
  catch_not_found: bool01,
  default_campaign_id: idRef,
  allow_indexing: bool01,
});

export interface EntityDef {
  table: string;
  schema: z.ZodType<Record<string, unknown>>;
  /** 可写列（固定顺序，决定 INSERT/UPDATE 占位符）。id/created_at/updated_at 由服务端管理。 */
  fields: string[];
}

export const ENTITIES = {
  offers: {
    table: "offers",
    schema: offerSchema,
    fields: [
      "name",
      "url",
      "currency",
      "payout",
      "status",
      "group_name",
      "network_id",
      "offer_type",
      "redirect_type",
      "settings",
      "values_json",
      // 0029 对齐 epic：#139/#143 存储半边 + country 备注。
      "country",
      "payout_type",
      "payout_upsell",
      "payout_auto",
      "conversion_cap_enabled",
      "daily_cap",
      "total_cap",
      "conversion_timezone",
      "alternative_offer_id",
      "metadata_json",
      "outbound_mode",
      "hide_referer",
      "probe_status_json",
      "on_dead_link",
      "notes",
    ],
  },
  campaigns: {
    table: "campaigns",
    schema: campaignSchema,
    fields: [
      "name",
      "default_offer_id",
      "default_source_id",
      "state",
      "blacklist",
      "whitelist",
      "list_mode",
      "block_redirect",
      "domain_id",
      "alias",
      "group_name",
      "flow_rotation",
      "cost_model",
      "cost",
      "parameters",
      "inbound_parameters",
      "s2s_postbacks",
      "send_se_referrer",
      "use_title_as_keyword",
      "send_query_params",
      // 0029 对齐 epic：#135 存储面。
      "cookies_ttl",
      "token",
      "bind_visitors",
      "state_policy",
      "cost_auto",
      "notes",
    ],
  },
  flows: {
    table: "flows",
    schema: flowSchema,
    fields: [
      "campaign_id",
      "name",
      "offer_id",
      "landing_id",
      "is_default",
      "state",
      "filters",
      "weight",
      "position",
      "collect_clicks",
      "schema_type",
      // #138（0030）：offer_selection 必须入 fields——insertEntity/updateEntity 只按 fields 落列，
      // 漏登则 zod 接受后静默丢弃（API 200 但值不落库，写链谎报成功）。
      "offer_selection",
      "landing_offer_mode",
      "schema_revision",
      "runtime_revision",
      "direct_url",
      "action_type",
      "action_payload",
      "monitoring",
      "notes",
      // #440：Flow 级自定义 Bot UA 正则（迁移 0060 expand-only）。
      "custom_bot_ua_patterns",
    ],
  },
  landings: {
    table: "landings",
    schema: landingSchema,
    // 0029 对齐 epic：state（#144）。
    fields: [
      "campaign_id",
      "name",
      "html",
      "url",
      "redirect_type",
      "action_type",
      "action_payload",
      "type",
      "state",
      "group_name",
      "folder",
      "domain_id",
      "alias",
      "routing_rules",
      "template_url",
      "modular_content_json",
      "gate_enabled",
      "gate_mode",
      "gate_block_action",
      "gate_fallback_url",
      "gate_safe_html",
      "gate_ttl_seconds",
    ],
  },
  sources: {
    table: "sources",
    schema: sourceSchema,
    fields: [
      "name",
      "status",
      "group_name",
      "type",
      "api_config",
      "inbound_parameters",
      "template",
      "traffic_loss",
      "s2s_postback",
      "s2s_statuses",
      // #348：{status:mapping} 的状态字典（迁移 0050 expand-only 加列）。
      "s2s_status_mapping",
      "s2s_min_payout",
    ],
  },
  networks: {
    table: "networks",
    schema: networkSchema,
    fields: ["name", "status", "notes", "group_name", "template", "offer_parameters", "postback_url"],
  },
  domains: {
    table: "domains",
    schema: domainSchema,
    fields: [
      "hostname",
      "campaign_id",
      "is_primary",
      "group_name",
      "status",
      "crawlers",
      "admin_dashboard",
      "https_only",
      "index_page",
      // 0029 对齐 epic：#147 面一。
      "catch_not_found",
      "default_campaign_id",
      "allow_indexing",
    ],
  },
  // #22：Groups 作为普通对象进入统一 CRUD；顺序/名称唯一由迁移 0018 保证。
  groups: {
    table: "groups",
    schema: groupSchema,
    fields: ["name", "notes"],
  },
} satisfies Record<string, EntityDef>;

export type EntityName = keyof typeof ENTITIES;
export const ENTITY_NAMES = Object.keys(ENTITIES) as EntityName[];

export function getEntity(name: string): EntityDef | null {
  return (ENTITIES as Record<string, EntityDef>)[name] ?? null;
}

export interface EntityQuery {
  sql: string;
  params: unknown[];
}

/** #60：id 为 undefined = 对象表 INTEGER 自增（0020），INSERT 省略 id 列，
 * 新 id 从 D1 res.meta.last_row_id 读回；传入 id = 显式指定（测试/导入用）。 */
export function insertEntity(def: EntityDef, id: string | undefined, row: Record<string, unknown>): EntityQuery {
  const cols = id === undefined ? def.fields : ["id", ...def.fields];
  const sql = `INSERT INTO ${def.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  return { sql, params: [...(id === undefined ? [] : [id]), ...def.fields.map((f) => row[f] ?? null)] };
}

/** #60：INTEGER 自增 id 出 API 前统一序列化为字符串——前端 EntityRow.id: string 契约不变，
 * 且 offer/campaign/landing 的 KV 写穿守卫（typeof row.id === "string"）依赖字符串形态。
 * 引用列本就是 TEXT，不受影响。 */
export function serializeEntityRow<T extends Record<string, unknown>>(row: T): T {
  // #666 A2：Network 回传密钥只存摘要，摘要本身也不外泄；API 仅返回展示用前缀。
  const { postback_key_hash: _hash, ...rest } = row as Record<string, unknown>;
  return { ...rest, id: String(row.id) } as unknown as T;
}

export function serializeEntityRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.map(serializeEntityRow);
}

/** #144 P3：landing 的关联 offer 计数 = 该 landing 名下全部 flow 的 distinct offer
 *  （flows.offer_id，TEXT id；不触碰 flow_offer_pool 的 INTEGER id，规避类型混杂误算）。
 *  批量按 landing id 分块（每块 ≤99 个绑定变量）。 */
export async function readLandingOfferCounts(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, number>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "")).filter(Boolean)));
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const CHUNK = D1_MAX_BIND_PARAMS;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK);
    const sql = `WITH l(id) AS (VALUES ${chunk.map(() => "(?)").join(",")})
      SELECT l.id AS id,
        (SELECT COUNT(DISTINCT f.offer_id) FROM flows f
          WHERE f.landing_id = l.id AND f.offer_id IS NOT NULL) AS offer_count
      FROM l`;
    const found = await queryAll<{ id: string; offer_count: number }>(db, sql, chunk);
    for (const row of found) out.set(String(row.id), Number(row.offer_count ?? 0));
  }
  return out;
}

/** #436：domains 列表的 Campaigns 列 = 关联该域名的非归档 campaigns 计数。
 *  campaigns.domain_id 为 TEXT（0020/0022 后 domains.id 为 INTEGER，比较一律走文本形态）。 */
export async function readDomainCampaignCounts(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, number>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "").trim()).filter(Boolean)));
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const CHUNK = D1_MAX_BIND_PARAMS;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK);
    const sql = `SELECT domain_id, COUNT(*) AS n FROM campaigns
      WHERE archived_at IS NULL AND domain_id IS NOT NULL
        AND domain_id IN (${chunk.map(() => "?").join(",")})
      GROUP BY domain_id`;
    const found = await queryAll<{ domain_id: string; n: number }>(db, sql, chunk);
    for (const row of found) out.set(String(row.domain_id).trim(), Number(row.n));
  }
  return out;
}

/**
 * #486：Campaigns 列表的 Flows 列计数 = 该 Campaign 名下「可见」Flow 的数量。
 *
 * 可见性必须与 flow-visibility.ts 的四读取器同源：① (C, flow) 关联存在；② Flow 全局无任何关联时
 * 镜像列 flows.campaign_id = C 才回退。关联存在的 Flow 忽略镜像列（哪怕镜像指向别的 Campaign）；
 * 已归档 Flow 不计（对齐目录可见性）。仅按列表实际返回的当前页 ID 查询（每块 ≤99 绑定变量），
 * 禁止全目录（10_000 行）读取。
 *
 * **索引成本防线（专项反馈 2026-11-30）**：不能按 Campaign 逐行对整张 flows 做相关 COUNT(*)——
 * 无关 Flow 目录增长会让每页工作量按 O(页 × 全表) 放大（25 Campaign × 9998 无关 Flow ≈ 99 倍）。
 * 两条支路都走点查索引：
 *   ① 关联支路：campaign_flows 主键 (campaign_id, flow_id) 按本页 campaign_id 取关联行，
 *      JOIN flows 主键点查排除已归档（关联行数 = 该 Campaign 实际关联数，通常个位数）。
 *   ② 镜像回退支路：flows(campaign_id) 索引按本页 campaign_id 取候选，逐候选以
 *      idx_campaign_flows_flow **同类型 flow_id 点查**（`CAST(f.id AS TEXT)`，与 flowCampaignIdsSql 同款；
 *      TEXT/INTEGER 混比会让优化器退化为覆盖索引 SCAN）排除任何权威关联（无关联的 Campaign 该支路 0 次反查）。
 * 两段天然不相交（② 要求全局无关联），无重复计数。EXPLAIN 由
 * `src/lib/campaign-flow-counts.test.ts` 钉死（禁止对 flows/campaign_flows 的 SCAN）。
 *
 * 返回值只来自成功查询：`Map` 里没有的 Campaign 表示该次查询未覆盖，路由层不得填 0；
 * 真实 0 由 `flow_count = 0` 表示。查询失败异常上抛，由路由层标记 unavailable（≠真实 0）。
 */
export function campaignFlowCountsQuery(ids: ReadonlyArray<string>): EntityQuery | null {
  const chunk = Array.from(new Set(ids.map((id) => String(id ?? "").trim()).filter(Boolean)));
  if (chunk.length === 0) return null;
  return {
    sql: `WITH c(id) AS (VALUES ${chunk.map(() => "(?)").join(",")})
      SELECT c.id AS id,
        (SELECT COUNT(*) FROM campaign_flows cf
           JOIN flows f ON f.id = cf.flow_id
          WHERE cf.campaign_id = CAST(c.id AS TEXT)
            AND f.archived_at IS NULL)
        + (SELECT COUNT(*) FROM flows f
           WHERE f.campaign_id = CAST(c.id AS TEXT)
             AND f.archived_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf
                              WHERE any_cf.flow_id = CAST(f.id AS TEXT)))
        AS flow_count
      FROM c`,
    params: chunk,
  };
}

/**
 * 把读取器返回的原值规范化为非负安全整数计数；**只接受原生 number**（D1 INTEGER → Number）。
 * 数字字符串（"0"/" 00 "/"7"）不转换——否则无法与查询成功的真实 0 区分；非法值返回 null，
 * 调用方保留 Map 缺项，路由层据此标 unavailable。
 */
export function nonNegativeCount(raw: unknown): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

export async function readCampaignFlowCounts(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, number>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "").trim()).filter(Boolean)));
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const CHUNK = D1_MAX_BIND_PARAMS;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const query = campaignFlowCountsQuery(ids.slice(offset, offset + CHUNK));
    if (!query) continue;
    const found = await queryAll<{ id: string; flow_count: number }>(db, query.sql, query.params);
    for (const row of found) {
      // 先验原值（非负安全整数），再写入；非法值不降级为 0（路由层对该行标 unavailable）。
      const n = nonNegativeCount(row.flow_count);
      if (n !== null) out.set(String(row.id).trim(), n);
    }
  }
  return out;
}

/**
 * Shared Flow model: the Campaigns a Flow is visible under, as ids (archived Campaigns excluded).
 *
 * Membership must come from `campaign_flows`, never from the derived mirror `flows.campaign_id`:
 * a Flow referenced by two Campaigns names only one of them there, so a mirror-based reader hides
 * it from the other. Both branches — association rows and the legacy mirror fallback — are emitted
 * by `flowCampaignLinkSql()`, the same text the click hot path and the KV snapshot use.
 */
export async function readFlowCampaignLinks(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, string[]>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "").trim()).filter(Boolean)));
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const CHUNK = D1_MAX_BIND_PARAMS;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK);
    const sql = `SELECT id, ${flowCampaignIdsSql()} AS campaign_ids FROM flows
      WHERE id IN (${chunk.map(() => "?").join(",")})`;
    const found = await queryAll<{ id: unknown; campaign_ids: string }>(db, sql, chunk);
    for (const row of found) {
      out.set(String(row.id), JSON.parse(row.campaign_ids) as string[]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  return out;
}

export function updateEntity(def: EntityDef, id: string, row: Record<string, unknown>): EntityQuery {
  // Domain observations belong to a hostname. Invalidate them atomically on rename.
  // SQLite evaluates these expressions against the row before this update.
  const observations =
    def.table === "domains"
      ? [
          "check_status",
          "last_checked_at",
          "error_note",
          "registrar",
          "dns_provider",
          "dns_nameservers",
          "ssl_redirect",
          "is_ssl",
          "cloudflare_proxy",
          "error_status",
          "error_solution",
          "next_check_at",
        ]
      : [];
  const sets = [
    ...def.fields.map((f) => `${f} = ?`),
    ...observations.map((f) => `${f} = CASE WHEN hostname IS ? THEN ${f} ELSE NULL END`),
  ].join(", ");
  const sql = `UPDATE ${def.table} SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL`;
  return {
    sql,
    params: [...def.fields.map((f) => row[f] ?? null), ...observations.map(() => row.hostname ?? null), id],
  };
}

export function listEntity(def: EntityDef, limit: number, offset: number): EntityQuery {
  return {
    sql: `SELECT * FROM ${def.table} WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    params: [limit, offset],
  };
}

/** #24：可排序列 = 审计列 + 可写列；只允许这些列进入 ORDER BY。 */
const AUDIT_SORT_COLUMNS = ["id", "created_at", "updated_at"] as const;

export function sortableColumns(def: EntityDef): string[] {
  return [...AUDIT_SORT_COLUMNS, ...def.fields];
}

/** 搜索列：domains 用 hostname，其余用 name。 */
function searchColumn(def: EntityDef): string {
  return def.table === "domains" ? "hostname" : "name";
}

/** 状态过滤列：campaigns/flows 用 state，其余有 status 的用 status；无此列返回 null。 */
function stateColumn(def: EntityDef): string | null {
  if (def.fields.includes("state")) return "state";
  if (def.fields.includes("status")) return "status";
  return null;
}

export interface EntityListFilter {
  search?: string;
  state?: string;
  /** #22：按 Group 名称过滤；仅对含 group_name 列的对象生效。 */
  group?: string;
  /** #22：Campaign 的默认 Source / Offer 的 Affiliate Network。 */
  source?: string;
  network?: string;
  landing?: string;
  campaignId?: string;
  favourite?: boolean;
}

function listWhere(
  def: EntityDef,
  filter: EntityListFilter,
  effectiveState?: string,
): { sql: string; params: unknown[] } {
  const clauses = ["archived_at IS NULL"];
  const params: unknown[] = [];
  if (filter.search) {
    // D1 limits LIKE patterns to 50 bytes. instr avoids that limit and treats
    // %/_ literally; SQLite lower preserves LIKE's default ASCII case folding.
    if (def.table === "flows") {
      // #148：Flow 搜索同时匹配名称与「关联 Offer」（直接 offer_id 或独立池 flow_offer_pool）。
      // flows/flows_int 的 id 与 offer_id 分属 INTEGER/TEXT，按实际列型对齐（见 0022 迁移）。
      clauses.push(
        `(instr(lower(name), lower(?)) > 0
          OR (flows.offer_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM offers o1 WHERE CAST(o1.id AS TEXT) = flows.offer_id
              AND instr(lower(o1.name), lower(?)) > 0))
          OR EXISTS (
            SELECT 1 FROM flow_offer_pool p JOIN offers o2 ON o2.id = p.offer_id
              WHERE p.flow_id = flows.id AND instr(lower(o2.name), lower(?)) > 0))`,
      );
      params.push(filter.search, filter.search, filter.search);
    } else {
      clauses.push(`instr(lower(${searchColumn(def)}), lower(?)) > 0`);
      params.push(filter.search);
    }
  }
  if (filter.state && stateColumn(def)) {
    // Campaign-scoped Flow lists filter on the *effective* state (association AND Flow row), so a
    // Flow disabled for this Campaign is excluded exactly as the click path would exclude it.
    clauses.push(`${effectiveState ?? stateColumn(def)} = ?`);
    params.push(filter.state);
  }
  if (filter.group && def.fields.includes("group_name")) {
    clauses.push("group_name = ?");
    params.push(filter.group);
  }
  if (filter.source && def.fields.includes("default_source_id")) {
    clauses.push("default_source_id = ?");
    params.push(filter.source);
  }
  if (filter.network && def.fields.includes("network_id")) {
    clauses.push("network_id = ?");
    params.push(filter.network);
  }
  if (filter.landing && def.table === "offers") {
    // #537 / #677：Landings → Offers 跳转筛选，与 readLandingOfferCounts 同口径（flows.landing_id + flows.offer_id）。
    clauses.push("EXISTS (SELECT 1 FROM flows f WHERE f.landing_id = ? AND f.offer_id = CAST(offers.id AS TEXT))");
    params.push(filter.landing);
  }
  if (filter.campaignId && def.table === "flows") {
    // Shared Flows: one rule with the click hot path, the KV snapshot and cache invalidation
    // (see flow-visibility.ts). The mirror column only resolves while the Flow has no association.
    clauses.push(flowVisibleForCampaignSql("flows"));
    params.push(filter.campaignId, filter.campaignId);
  } else if (filter.campaignId && def.fields.includes("campaign_id")) {
    clauses.push("campaign_id = ?");
    params.push(filter.campaignId);
  }
  if (def.table === "flows" && filter.favourite !== undefined) {
    clauses.push("is_favourite = ?");
    params.push(filter.favourite ? 1 : 0);
  }
  return { sql: clauses.join(" AND "), params };
}

/**
 * #24：服务端分页 + 白名单排序 + 搜索/状态过滤。sort 必须已由路由层校验。
 *
 * Campaign-scoped Flow lists report the routing that actually applies to that Campaign:
 * `weight/position/is_default/state/collect_clicks` live on the association row and only fall back
 * to the Flow's own columns when no association exists. Reading the bare `flows` row here would show
 * the Flow-level defaults and silently ignore a per-Campaign override. The state filter uses the
 * same expression so a Flow disabled for this Campaign is excluded exactly as the click path does.
 * Both readers therefore need the association `LEFT JOIN`, hence the two dedicated queries.
 */
export function listEntityPaged(
  def: EntityDef,
  limit: number,
  offset: number,
  filter: EntityListFilter = {},
  sort = "created_at",
  order: "asc" | "desc" = "desc",
): EntityQuery {
  const dir = order === "asc" ? "ASC" : "DESC";
  const scoped = def.table === "flows" && !!filter.campaignId;
  const effectiveState = scoped ? linkedFlowColumns("flows", "cf").state : undefined;
  const where = listWhere(def, filter, effectiveState);
  if (!scoped) {
    return {
      sql: `SELECT *${def.table === "flows" ? `, ${flowCampaignIdsSql()} AS campaign_ids` : ""} FROM ${def.table} WHERE ${where.sql} ORDER BY ${sort} ${dir}, id DESC LIMIT ? OFFSET ?`,
      params: [...where.params, limit, offset],
    };
  }
  return {
    sql: `SELECT ${flowRowColumns("flows", "cf")}, COALESCE(cf.state, flows.state) AS association_state,
      ${flowCampaignIdsSql()} AS campaign_ids FROM flows
      LEFT JOIN campaign_flows cf ON cf.flow_id = flows.id AND cf.campaign_id = ?
      WHERE ${where.sql}
      ORDER BY ${sort} ${dir}, flows.id DESC LIMIT ? OFFSET ?`,
    params: [filter.campaignId, ...where.params, limit, offset],
  };
}

/** Sources and Networks report membership follows the same predicates as the list. */
export function workbenchEntityIds(
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  limit: number,
): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  return {
    sql: `SELECT CAST(id AS TEXT) AS id FROM ${def.table} WHERE ${where.sql} LIMIT ?`,
    params: [...where.params, limit],
  };
}

export function workbenchEntityRows(
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  ids: string[],
): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  return {
    sql: `SELECT * FROM ${def.table} WHERE ${where.sql}
      AND id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))`,
    params: [...where.params, JSON.stringify(ids)],
  };
}

/** #540：在给定匹配 ID 集合内按白名单排序列分页（With clicks 且非指标排序时用）。 */
export function workbenchEntityPage(
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  ids: string[],
  sort: string,
  order: "asc" | "desc",
  limit: number,
  offset: number,
): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  const dir = order === "asc" ? "ASC" : "DESC";
  return {
    sql: `SELECT * FROM ${def.table} WHERE ${where.sql}
      AND id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
      ORDER BY ${sort} ${dir}, id DESC LIMIT ? OFFSET ?`,
    params: [...where.params, JSON.stringify(ids), limit, offset],
  };
}

export type WorkbenchEntityName = "sources" | "networks" | "campaigns" | "offers" | "landings";
export type WorkbenchEntityFilter = Pick<
  EntityListFilter,
  "search" | "state" | "group" | "source" | "network" | "landing"
>;

/** #46：按当前 ID 和旧 UUID 核实有界候选，列表谓词作用于命中的当前对象。 */
export function workbenchEntityMembership(
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  ids: string[],
): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  return {
    sql: `SELECT CAST(id AS TEXT) AS id, legacy_id FROM ${def.table} WHERE ${where.sql}
      AND id IN (
        WITH candidates AS (SELECT value FROM json_each(?))
        SELECT id FROM ${def.table} WHERE id IN (SELECT value FROM candidates)
        UNION
        SELECT id FROM ${def.table} WHERE legacy_id IN (SELECT value FROM candidates)
      )`,
    params: [...where.params, JSON.stringify(ids)],
  };
}

/** #46：有界存在性预判——`SELECT 1 … LIMIT 1`，与列表共享受检谓词；无匹配成员时 AE/转化聚合调用为零。 */
export function workbenchEntityExists(name: WorkbenchEntityName, filter: WorkbenchEntityFilter): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  return { sql: `SELECT 1 FROM ${def.table} WHERE ${where.sql} LIMIT 1`, params: where.params };
}

export function workbenchEntityFilter(query: (key: string) => string | undefined): WorkbenchEntityFilter {
  return {
    search: query("q")?.trim().slice(0, 100) || undefined,
    state: query("state")?.trim().slice(0, 50) || undefined,
    group: query("group")?.trim().slice(0, 200) || undefined,
    // #46 E01：Campaign 默认来源 / Offer 网络谓词与列表同源。
    source: query("source")?.trim().slice(0, 128) || undefined,
    network: query("network")?.trim().slice(0, 128) || undefined,
    landing: query("landing")?.trim().slice(0, 128) || undefined,
  };
}

export function countEntityFiltered(def: EntityDef, filter: EntityListFilter = {}): EntityQuery {
  const scoped = def.table === "flows" && !!filter.campaignId;
  const effectiveState = scoped ? linkedFlowColumns("flows", "cf").state : undefined;
  const where = listWhere(def, filter, effectiveState);
  if (!scoped) return { sql: `SELECT COUNT(*) AS n FROM ${def.table} WHERE ${where.sql}`, params: where.params };
  return {
    sql: `SELECT COUNT(*) AS n FROM flows
      LEFT JOIN campaign_flows cf ON cf.flow_id = flows.id AND cf.campaign_id = ?
      WHERE ${where.sql}`,
    params: [filter.campaignId, ...where.params],
  };
}

export function getEntityById(def: EntityDef, id: string): EntityQuery {
  return { sql: `SELECT * FROM ${def.table} WHERE id = ? AND archived_at IS NULL`, params: [id] };
}

/** F7 #7：软删除。只归档当前未归档行，重复归档返回 changes=0（路由回 404）。 */
export function archiveEntity(def: EntityDef, id: string): EntityQuery {
  return {
    sql: `UPDATE ${def.table} SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND archived_at IS NULL`,
    params: [id],
  };
}

export function restoreEntity(def: EntityDef, id: string): EntityQuery {
  return {
    sql: `UPDATE ${def.table} SET archived_at = NULL,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND archived_at IS NOT NULL`,
    params: [id],
  };
}

export function purgeEntity(def: EntityDef, id: string): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE id = ? AND archived_at IS NOT NULL`, params: [id] };
}

export function listArchived(def: EntityDef): EntityQuery {
  return {
    sql: `SELECT * FROM ${def.table} WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, id DESC`,
    params: [],
  };
}

export function countArchived(def: EntityDef): EntityQuery {
  return { sql: `SELECT COUNT(*) AS n FROM ${def.table} WHERE archived_at IS NOT NULL`, params: [] };
}

export function purgeExpired(def: EntityDef, cutoff: string): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE archived_at IS NOT NULL AND archived_at < ?`, params: [cutoff] };
}

export function purgeAllArchived(def: EntityDef): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE archived_at IS NOT NULL`, params: [] };
}
