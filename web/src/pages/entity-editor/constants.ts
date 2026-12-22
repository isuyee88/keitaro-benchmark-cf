/**
 * @module web/src/pages/entity-editor/constants
 * Static field/tab registries, flow row helpers, and URL utilities for EntityEditor.
 */
import type { EntityName } from "../../lib/entities";
import type { FlowForm, FlowRowEntry, FlowStatsRange } from "./types";

/**
 * Fields rendered per entity and tab inside EntityEditor.
 */
export const TAB_FIELDS: Record<EntityName, Record<string, string[]>> = {
  campaigns: {
    General: [
      "state",
      "domain_id",
      "alias",
      "group_name",
      "default_source_id",
      "flow_rotation",
      "cost_model",
      "cost",
      "cookies_ttl",
      "bind_visitors",
    ],
    Lists: [],
    Tracking: ["default_offer_id", "send_se_referrer", "use_title_as_keyword", "send_query_params"],
    Parameters: ["inbound_parameters", "parameters", "cost_auto"],
    "S2S postbacks": ["s2s_postbacks"],
    Notes: ["notes"],
  },
  offers: {
    Main: [
      "name",
      "network_id",
      "group_name",
      "url",
      "offer_type",
      "redirect_type",
      "currency",
      "payout",
      "payout_type",
      "payout_auto",
      "payout_upsell",
      "status",
    ],
    Settings: [
      "country",
      "conversion_cap_enabled",
      "daily_cap",
      "total_cap",
      "conversion_timezone",
      "alternative_offer_id",
      "settings",
    ],
    Values: ["values_json"],
    "Product & Probe": ["metadata_json", "outbound_mode", "hide_referer", "probe_status_json", "on_dead_link"],
    Notes: ["notes"],
  },
  flows: {
    Main: ["name", "is_default", "state", "weight", "position", "campaign_id", "collect_clicks"],
    Schema: ["rotation_panel"],
    Filters: ["filters"],
    Monitoring: ["monitoring", "monitoring_panel"],
    Notes: ["notes"],
  },
  landings: {
    "": [
      "name",
      "campaign_id",
      "domain_id",
      "alias",
      "group_name",
      "type",
      "redirect_type",
      "url",
      "action_type",
      "action_payload",
      "state",
      "folder",
      "html",
    ],
  },
  sources: {
    "": [
      "name",
      "status",
      "group_name",
      "type",
      "template",
      "traffic_loss",
      "s2s_postback",
      "s2s_min_payout",
      "s2s_statuses",
      "inbound_parameters",
      "api_config",
    ],
  },
  networks: {
    "": ["name", "status", "group_name", "template", "postback_url", "postback_key", "offer_parameters", "notes"],
  },
  domains: {
    "": [
      "hostname",
      "campaign_id",
      "group_name",
      "status",
      "is_primary",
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
    "": ["name", "notes"],
  },
};

/**
 * Click-time macro tokens offered as quick-insert chips for parameter row editors.
 */
export const CLICK_MACROS = [
  "{click_id}",
  "{subid}",
  "{sub_id_1}",
  "{sub_id_2}",
  "{sub_id_3}",
  "{external_id}",
  "{source}",
  "{keyword}",
  "{cost}",
  "{currency}",
  "{creative_id}",
  "{ad_campaign_id}",
];

/**
 * Structured `[{name, value}]` JSON row editor configuration per entity field.
 */
export const ROW_FIELDS: Partial<
  Record<EntityName, Record<string, { label: string; urlValues?: boolean; macros?: string[] }>>
> = {
  campaigns: {
    parameters: { label: "Parameter" },
    s2s_postbacks: { label: "S2S postback", urlValues: true },
  },
  offers: {},
  sources: {
    api_config: { label: "Parameter", macros: CLICK_MACROS },
  },
  networks: {
    offer_parameters: { label: "Offer parameter", macros: CLICK_MACROS },
  },
};

/** Maximum allowed landing ZIP archive size (5 MiB). */
export const MAX_ZIP_BYTES = 5 * 1024 * 1024;

/** Default form state for the inline Create Flow modal. */
export const EMPTY_FLOW: FlowForm = {
  name: "",
  state: "active",
  landing_offer_mode: "paired",
  is_default: 0,
  offer_id: "",
  landing_id: "",
  position: 0,
  collect_clicks: 1,
  schema_type: "redirect",
  offer_selection: "before_click",
  direct_url: "",
  action_type: "",
  action_payload: "",
  filters: "",
  monitoring: 0,
  notes: "",
};

/** Hours corresponding to each FlowStatsRange option. */
export const FLOW_STATS_HOURS: Record<FlowStatsRange, number> = {
  "24h": 24,
  "7d": 24 * 7,
  "30d": 24 * 30,
};

/** Mapping from entity name to its filter field in click logs. */
export const ENTITY_LOG_FILTER_FIELD: Partial<Record<EntityName, string>> = {
  campaigns: "campaignId",
  flows: "flowId",
  offers: "offerId",
  landings: "landingId",
  sources: "sourceId",
};

/**
 * Entities that render in the standard full-page object-editor shell rather than the modal fallback.
 */
export const PAGE_EDITOR_ENTITIES: ReadonlySet<string> = new Set(["networks", "sources", "groups", "domains"]);

/**
 * Parses raw `schema_rows` API values into normalized `FlowRowEntry` objects.
 */
export function parseFlowRows(value: unknown): FlowRowEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((r: Record<string, unknown>) => ({
    landing_id: String(r.landing_id ?? ""),
    offer_id: String(r.offer_id ?? ""),
    weight: Number(r.weight ?? 100),
    position: Number(r.position ?? 0),
  }));
}

/**
 * Serializes `FlowRowEntry` items for submission, converting empty IDs to `null`.
 */
export function flowRowsToJson(rows: FlowRowEntry[]): Array<Record<string, unknown>> {
  return rows.map((r, i) => ({
    landing_id: r.landing_id.trim() || null,
    offer_id: r.offer_id.trim() || null,
    weight: Number.isFinite(r.weight) && r.weight >= 0 ? Math.floor(r.weight) : 100,
    position: Number.isFinite(r.position) && r.position >= 0 ? Math.floor(r.position) : i,
  }));
}

/**
 * Returns the filtered `/reports/clicks` URL for a given entity record, or `null` if unsupported.
 */
export function entityClicksLogUrl(name: EntityName, id: string | undefined): string | null {
  const field = ENTITY_LOG_FILTER_FIELD[name];
  if (!field || !id) return null;
  const filters = JSON.stringify([{ field, operator: "EQUALS", values: [id] }]);
  return `/reports/clicks?filters=${encodeURIComponent(filters)}`;
}

/**
 * Returns the current epoch timestamp in milliseconds outside React render purity checks.
 */
export const nowMs = (): number => Date.now();
