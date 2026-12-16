/**
 * @module shared/table-filters
 * Entity table filter operators, rule schemas, and per-entity filter field catalogs.
 */
import { CLICK_FIELDS, CLICK_NETWORK_FILTERS, CLICK_CONTEXT_FILTERS, CLICK_FIELD_LABELS } from "./click-field-registry";
import { CONVERSION_VISITOR_FIELDS } from "./conversion-visitor-fields";
/** Shared browser/API filter contract. Only captured fields can be applied. */
export type FilterScope = "clicks" | "conversions" | "report";
/** Supported comparison operators for entity table filters. */
export type FilterOperator =
  | "EQUALS"
  | "NOT_EQUALS"
  | "IN_LIST"
  | "NOT_IN_LIST"
  | "CONTAINS"
  | "NOT_CONTAINS"
  | "GREATER_THAN"
  | "GREATER_OR_EQUAL"
  | "LESS_THAN"
  | "LESS_OR_EQUAL"
  | "IS_SET"
  | "IS_NOT_SET";
/** Single structured filter rule applied to an entity list query. */
export interface FilterRule {
  field: string;
  operator: FilterOperator;
  values: string[];
}
/** Metadata describing a filterable column on an entity list. */
export interface FilterField {
  key: string;
  label: string;
  type: "text" | "number" | "boolean" | "entity" | "enum";
  entity?: "campaigns" | "offers" | "flows" | "landings" | "sources" | "networks";
  options?: { value: string; label: string }[];
  operators: readonly FilterOperator[];
}
/** Maximum number of filter rules allowed per table query. */
export const MAX_FILTER_RULES = 20;
/** Maximum number of scalar values allowed in a single filter rule. */
export const MAX_FILTER_VALUES = 64;
/** Maximum number of list values allowed in an `in` / `not_in` filter rule. */
export const MAX_FILTER_LIST_VALUES = 20;
const MEMBERSHIP: readonly FilterOperator[] = [
  "EQUALS",
  "NOT_EQUALS",
  "IN_LIST",
  "NOT_IN_LIST",
  "IS_SET",
  "IS_NOT_SET",
];
const TEXT: readonly FilterOperator[] = [...MEMBERSHIP, "CONTAINS", "NOT_CONTAINS"];
const NUMBER: readonly FilterOperator[] = [
  ...MEMBERSHIP,
  "GREATER_THAN",
  "GREATER_OR_EQUAL",
  "LESS_THAN",
  "LESS_OR_EQUAL",
];
const field = (key: string, label: string, type: FilterField["type"] = "text"): FilterField => ({
  key,
  label,
  type,
  operators: type === "number" ? NUMBER : TEXT,
});
const entity = (key: string, label: string, name: NonNullable<FilterField["entity"]>): FilterField => ({
  key,
  label,
  type: "entity",
  entity: name,
  operators: MEMBERSHIP,
});
const bool = (key: string, label: string): FilterField => ({
  key,
  label,
  type: "boolean",
  operators: ["EQUALS", "NOT_EQUALS"],
  options: [
    { value: "1", label: "Yes" },
    { value: "0", label: "No" },
  ],
});
const ENTITIES: readonly FilterField[] = [
  entity("affiliateNetworkId", "Affiliate Network", "networks"),
  entity("campaignId", "Campaign", "campaigns"),
  entity("offerId", "Offer", "offers"),
  entity("flowId", "Flow", "flows"),
  entity("landingId", "Landing page", "landings"),
  entity("sourceId", "Source", "sources"),
];
const CLICK_DIMENSIONS = [
  field("subId", "Legacy Sub ID"),
  field("country", "Country"),
  field("device", "Device"),
  field("os", "OS"),
  field("browser", "Browser"),
];
/** Per-entity catalog of filterable fields and supported operators. */
export const FILTER_FIELDS: Record<FilterScope, readonly FilterField[]> = {
  clicks: [
    ...ENTITIES,
    field("clickId", "Click UUID"),
    ...CLICK_DIMENSIONS,
    ...Object.entries(CLICK_FIELDS)
      .filter(([, value]) => value.filter)
      .map(([key, value]) => ({
        ...field(key, value.label),
        operators: TEXT.filter((operator) => operator !== "IS_SET" && operator !== "IS_NOT_SET"),
      })),
    ...[...CLICK_NETWORK_FILTERS, ...CLICK_CONTEXT_FILTERS].map((key) => ({
      ...field(key, CLICK_FIELD_LABELS[key] ?? key),
      operators: ["EQUALS", "NOT_EQUALS", "IN_LIST", "NOT_IN_LIST"] as const,
    })),
    field("referrer", "Referrer"),
    field("cost", "Cost", "number"),
    field("httpStatus", "HTTP status", "number"),
    field("botScore", "Bot score", "number"),
    bool("isBot", "Bot"),
    bool("isUnique", "Unique"),
  ],
  conversions: [
    ...ENTITIES,
    field("conversionId", "Conversion ID"),
    field("clickId", "Click UUID"),
    ...Object.entries(CLICK_FIELDS)
      .filter(([, value]) => value.filter)
      .map(([key, value]) => ({
        ...field(key, value.label),
        operators: TEXT.filter((operator) => operator !== "IS_SET" && operator !== "IS_NOT_SET"),
      })),
    ...CONVERSION_VISITOR_FIELDS.map(({ key, label }) => ({
      ...field(key, label),
      operators: ["EQUALS", "NOT_EQUALS", "IN_LIST", "NOT_IN_LIST"] as const,
    })),
    {
      key: "contextState",
      label: "Visitor context",
      type: "enum",
      operators: ["EQUALS", "NOT_EQUALS", "IN_LIST", "NOT_IN_LIST"],
      options: [
        { value: "captured", label: "Linked to original click" },
        { value: "pending", label: "Pending" },
        { value: "not_linked", label: "Original click not linked" },
        { value: "expired", label: "Outside online retention" },
        { value: "unavailable", label: "Unavailable" },
        { value: "legacy_unknown", label: "Historical data unavailable" },
      ],
    },
    {
      key: "status",
      label: "Status",
      type: "enum",
      operators: MEMBERSHIP,
      options: [
        { value: "approved", label: "Approved" },
        { value: "rejected", label: "Rejected" },
      ],
    },
    field("conversionType", "Conversion type"),
    field("statusRaw", "Raw status"),
    field("revenue", "Revenue", "number"),
    field("payout", "Payout", "number"),
    field("cost", "Cost", "number"),
    field("currency", "Currency"),
    bool("isUnique", "Unique"),
    bool("attributed", "Attributed"),
  ],
  report: [
    ...ENTITIES.filter((f) => f.key !== "affiliateNetworkId"),
    ...CLICK_DIMENSIONS,
    field("rumHost", "RUM Host"),
    field("rumPath", "RUM Path"),
  ].map((f) => ({
    ...f,
    // #170：报表维度支持等值/非等值与集合（IN/NOT IN）；contains 与聚合 HAVING 另设计。
    operators: ["EQUALS", "NOT_EQUALS", "IN_LIST", "NOT_IN_LIST"],
  })),
};

/** Fail closed: callers must never silently drop an invalid or incomplete rule. */
export function parseFilterRules(raw: string | undefined, scope: FilterScope): FilterRule[] {
  if (raw === undefined) return [];
  if (raw.length > 16384) throw new Error("Filters are too large");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Filters must be valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_FILTER_RULES)
    throw new Error("Filters must contain at most 20 rules");
  const rules = parsed.map((item: unknown): FilterRule => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid filter rule");
    const rule = item as Record<string, unknown>;
    if (Object.keys(rule).some((key) => !["field", "operator", "values"].includes(key)))
      throw new Error("Unknown filter property");
    const definition = FILTER_FIELDS[scope].find((f) => f.key === rule.field);
    if (!definition) throw new Error("Unsupported filter field");
    if (!definition.operators.includes(rule.operator as FilterOperator)) throw new Error("Unsupported filter operator");
    if (!Array.isArray(rule.values) || !rule.values.every((v) => typeof v === "string"))
      throw new Error("Filter values must be strings");
    const values = rule.values.map((v: string) => v.trim());
    const unary = rule.operator === "IS_SET" || rule.operator === "IS_NOT_SET";
    const list = rule.operator === "IN_LIST" || rule.operator === "NOT_IN_LIST";
    if (
      unary
        ? values.length !== 0
        : list
          ? values.length === 0 || values.length > MAX_FILTER_LIST_VALUES
          : values.length !== 1
    )
      throw new Error(
        list
          ? "A list filter requires 1 to 20 values"
          : unary
            ? "This operator takes no values"
            : "This operator requires exactly one value",
      );
    const valueLimit = definition.key === "referrer" ? 2048 : definition.key === "userAgent" ? 512 : 128;
    if (values.some((v) => !v || v.length > valueLimit)) throw new Error("Filter value is empty or too long");
    if (
      definition.type === "number" &&
      values.some(
        (v) => !/^[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:e[+-]?[0-9]+)?$/i.test(v) || !Number.isFinite(Number(v)),
      )
    )
      throw new Error("Filter value must be a finite number");
    if (definition.options && values.some((v) => !definition.options!.some((o) => o.value === v)))
      throw new Error("Unsupported filter value");
    return { field: definition.key, operator: rule.operator as FilterOperator, values };
  });
  if (rules.reduce((count, r) => count + r.values.length, 0) > MAX_FILTER_VALUES)
    throw new Error("At most 64 filter values are allowed");
  return rules;
}
