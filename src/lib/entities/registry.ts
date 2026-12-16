/**
 * @module entities/registry
 * @description Static entity registry mapping entity names to D1 table names, Zod schemas, and writable columns.
 */
import type { z } from "zod";
import { campaignSchema, flowSchema, offerSchema } from "./schemas-traffic";
import { domainSchema, groupSchema, landingSchema, networkSchema, sourceSchema } from "./schemas-infra";

/** Metadata definition for a managed admin entity. */
export interface EntityDef {
  table: string;
  schema: z.ZodType<Record<string, unknown>>;
  /** 可写列（固定顺序，决定 INSERT/UPDATE 占位符）。id/created_at/updated_at 由服务端管理。 */
  fields: string[];
}

/** Static registry of all managed admin entities. */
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
      "offer_selection",
      "landing_offer_mode",
      "schema_revision",
      "runtime_revision",
      "direct_url",
      "action_type",
      "action_payload",
      "monitoring",
      "notes",
      "custom_bot_ua_patterns",
    ],
  },
  landings: {
    table: "landings",
    schema: landingSchema,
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
      "catch_not_found",
      "default_campaign_id",
      "allow_indexing",
    ],
  },
  groups: {
    table: "groups",
    schema: groupSchema,
    fields: ["name", "notes"],
  },
} satisfies Record<string, EntityDef>;

/** Union of all registered entity names. */
export type EntityName = keyof typeof ENTITIES;

/** Ordered list of all registered entity names. */
export const ENTITY_NAMES = Object.keys(ENTITIES) as EntityName[];

/**
 * Looks up an entity definition by name.
 *
 * @param entityName - Candidate entity name.
 * @returns The matching {@link EntityDef}, or `null` if unknown.
 */
export function getEntity(entityName: string): EntityDef | null {
  return (ENTITIES as Record<string, EntityDef>)[entityName] ?? null;
}

/** Parameterized D1 SQL query descriptor. */
export interface EntityQuery {
  sql: string;
  params: unknown[];
}
