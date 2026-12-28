/**
 * @module entities/schemas-infra
 * @description Zod schemas for monitoring tasks, landings, sources, networks, groups, and domains.
 */
import { z } from "zod";
import { isReservedLegalAlias } from "../../../shared/legal-paths";
import { MODULAR_LANDING_MAX_BYTES, modularContentSchema } from "../../../shared/landing-modular";
import { FLOW_ACTION_TYPES } from "../../../shared/flow-schema";
import { landingRoutingRulesSchema } from "../../../shared/landing-routing";
import { readSourcePostbackScope } from "../../../shared/postback-statuses";
import { parseS2SStatusMapping } from "../../../shared/s2s-status-mapping";
import { isLandingRedirectTemplate } from "../click-response";
import { safeMonitoringUrl } from "../monitoring-network";
import {
  bool01,
  bool01On,
  idRef,
  inboundParameters,
  jsonRows,
  name,
  notes,
  postbackUrl,
  status,
} from "./schemas-shared";

interface MonitoringTaskInput {
  target_type: "url" | "offer";
  target_value: string;
  condition_type: string;
  condition_value: string | null;
  action_type: string;
  action_value: string | null;
  alternative_urls: string;
}

function validateMonitoringTarget(v: MonitoringTaskInput, ctx: z.RefinementCtx): void {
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
}

function validateMonitoringActionValue(v: MonitoringTaskInput, ctx: z.RefinementCtx): void {
  const skipValue = v.action_type === "disable_flow" || v.action_type === "do_nothing";
  const hasReplacement = v.action_type === "replace_direct_url" && Boolean(v.alternative_urls);
  if (!skipValue && !v.action_value && !hasReplacement) {
    ctx.addIssue({
      code: "custom",
      path: ["action_value"],
      message: "action_value is required; replacement may instead use alternative_urls",
    });
  }
  if (!v.action_value) return;
  if (v.action_type === "replace_direct_url" && !safeMonitoringUrl(v.action_value, true)) {
    ctx.addIssue({
      code: "custom",
      path: ["action_value"],
      message: "replace_direct_url action_value must be a concrete public https:// URL",
    });
  }
  const isHttpAction = v.action_type === "webhook" || v.action_type === "grab_from_page";
  if (isHttpAction && !safeMonitoringUrl(v.action_value)) {
    ctx.addIssue({
      code: "custom",
      path: ["action_value"],
      message: "action_value must be a concrete public http(s):// URL",
    });
  }
}

function validateMonitoringAction(v: MonitoringTaskInput, ctx: z.RefinementCtx): void {
  validateMonitoringActionValue(v, ctx);
  const alternatives = v.alternative_urls ? v.alternative_urls.split("\n") : [];
  const primaryCount = v.action_type === "replace_direct_url" && v.action_value ? 1 : 0;
  if (alternatives.length + primaryCount > 16 || alternatives.some((url) => !safeMonitoringUrl(url, true))) {
    ctx.addIssue({
      code: "custom",
      path: ["alternative_urls"],
      message: "replacement candidates must contain at most 16 concrete public https:// URLs",
    });
  }
}

/** Zod validation schema for campaign monitoring task payloads. */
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
    validateMonitoringTarget(v, ctx);
    validateMonitoringAction(v, ctx);
  });

/** Zod validation schema for `landings` entity payloads. */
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
    state: z.enum(["active", "paused", "archived"]).default("active"),
    group_name: z.string().trim().max(200).nullable().default(null),
    folder: z.string().trim().max(500).nullable().default(null),
    domain_id: idRef,
    alias: z
      .string()
      .trim()
      .max(128)
      .refine((v) => v === "" || /^[A-Za-z0-9._-]+$/.test(v), "alias may contain letters, digits, . _ -")
      .refine(
        (v) => v === "" || !isReservedLegalAlias(v),
        "alias conflicts with a reserved legal page path (/privacy, /terms, /tc, /disclaimer, /contact, etc.)",
      )
      .transform((v) => (v === "" ? null : v))
      .nullable()
      .default(null),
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

/** Zod validation schema for `sources` entity payloads. */
export const sourceSchema = z.object({
  name,
  status,
  group_name: z.string().trim().max(200).nullable().default(null),
  type: z.enum(["manual", "api", "cost_pull"]).default("manual"),
  api_config: jsonRows(),
  inbound_parameters: inboundParameters,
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

/** Zod validation schema for `networks` entity payloads. */
export const networkSchema = z.object({
  name,
  status,
  notes,
  group_name: z.string().trim().max(200).nullable().default(null),
  template: z.string().trim().max(128).nullable().default(null),
  offer_parameters: jsonRows(),
  postback_url: postbackUrl(),
});

/** Zod validation schema for `groups` entity payloads. */
export const groupSchema = z.object({
  name,
  notes,
});

/** Zod validation schema for `domains` entity payloads. */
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
  group_name: z.string().trim().max(200).nullable().default(null),
  status: z.enum(["active", "paused"]).default("active"),
  crawlers: bool01On,
  admin_dashboard: bool01,
  https_only: bool01On,
  index_page: z.enum(["disabled", "index", "redirect"]).default("disabled"),
  catch_not_found: bool01,
  default_campaign_id: idRef,
  allow_indexing: bool01,
});
