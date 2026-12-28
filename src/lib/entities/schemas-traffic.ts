/**
 * @module entities/schemas-traffic
 * @description Zod schemas for core traffic-routing entities: offers, campaigns, and flows.
 */
import { z } from "zod";
import { isReservedLegalAlias } from "../../../shared/legal-paths";
import {
  offerOnDeadLinkSchema,
  offerOutboundModeSchema,
  parseOfferMetadata,
  parseOfferProbeStatus,
  serializeOfferMetadata,
} from "../../../shared/offer-metadata";
import { campaignTransferTargetError, FLOW_ACTION_TYPES, validFlowDirectUrl } from "../../../shared/flow-schema";
import { flowFilterRowError, parseFlowFilters } from "../../../shared/flow-filters";
import { safeBlockRedirect } from "../list-rules";
import { validOfferUrl } from "../offer-url";
import {
  bool01,
  bool01On,
  countryList,
  flowFilters,
  idRef,
  inboundParameters,
  jsonRows,
  listRulesJson,
  name,
  notes,
  s2sRows,
  status,
} from "./schemas-shared";

/** Zod validation schema for `offers` entity payloads. */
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
  group_name: z.string().trim().max(200).nullable().default(null),
  network_id: idRef,
  offer_type: z.enum(["local", "redirect", "preload", "action"]).default("local"),
  redirect_type: z.enum(["301", "302", "meta", "js", "remote", "formsubmit", "curl"]).default("302"),
  settings: jsonRows(),
  values_json: jsonRows(),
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

/** Zod validation schema for `campaigns` entity payloads. */
export const campaignSchema = z.object({
  name,
  default_offer_id: idRef,
  default_source_id: idRef,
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
  domain_id: idRef,
  alias: z
    .string()
    .trim()
    .max(128)
    .nullable()
    .default(null)
    .refine(
      (v) => v == null || v === "" || !isReservedLegalAlias(v),
      "alias conflicts with a reserved legal page path (/privacy, /terms, /tc, /disclaimer, /contact, etc.)",
    ),
  group_name: z.string().trim().max(200).nullable().default(null),
  flow_rotation: z.enum(["weighted", "sequential", "random"]).default("weighted"),
  cost_model: z.enum(["cpc", "cpm", "cpv", "cpa", "fixed"]).default("cpc"),
  cost: z.number().min(0).max(1_000_000_000).default(0),
  parameters: jsonRows(),
  inbound_parameters: inboundParameters,
  s2s_postbacks: s2sRows,
  send_se_referrer: bool01,
  use_title_as_keyword: bool01,
  send_query_params: bool01,
  cookies_ttl: z.number().int().min(1).max(31_536_000).nullable().default(null),
  token: z.string().trim().max(256).nullable().default(null),
  bind_visitors: z.enum(["s", "sl", "slo"]).nullable().default(null),
  /** #1033 点击状态分档策略：auto（默认自动派生）| edge（零同步 DO/D1）| tracked（异步追踪）| exact（强一致 DO）。 */
  state_policy: z.enum(["auto", "edge", "tracked", "exact"]).nullable().default(null),
  cost_auto: bool01On,
  notes,
});

/** Single row schema for paired flow rotation (`flow_schema_rows`). */
export const flowSchemaRow = z.object({
  landing_id: idRef,
  offer_id: idRef,
  weight: z.number().int().min(0).max(10_000).default(100),
  position: z.number().int().min(0).max(10_000).default(0),
});

/** Array schema for paired flow rotation rows (max 50). */
export const flowRowsSchema = z.array(flowSchemaRow).max(50).default([]);

const poolTarget = z
  .string()
  .trim()
  .regex(/^[1-9]\d{0,18}$/, "target must be a positive object ID");
const poolWeight = z.number().int().min(0).max(10_000).default(100);
const poolPosition = z.number().int().min(0).max(10_000).default(0);

/** Array schema for independent-mode flow landing pool entries (max 50). */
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

/** Array schema for independent-mode flow offer pool entries (max 50). */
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

/** Zod validation schema for `flows` entity payloads. */
export const flowSchema = z
  .object({
    landing_offer_mode: z.enum(["paired", "independent"]).default("paired"),
    schema_revision: z.string().min(1).max(128).default("legacy"),
    campaign_id: idRef,
    name,
    offer_id: idRef,
    landing_id: idRef,
    is_default: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(0),
    state: z.enum(["active", "inactive"]).default("active"),
    filters: flowFilters,
    weight: z.number().int().min(0).max(10_000).default(100),
    position: z.number().int().min(0).max(10_000).default(0),
    collect_clicks: bool01On,
    schema_type: z.enum(["redirect", "preload", "action"]).default("redirect"),
    offer_selection: z.enum(["before_click", "after_click"]).default("before_click"),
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
