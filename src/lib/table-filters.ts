import { CLICK_FIELDS, CLICK_NETWORK_FILTERS, CLICK_CONTEXT_FILTERS } from "../../shared/click-field-registry";
import { FILTER_FIELDS, type FilterOperator, type FilterRule } from "../../shared/table-filters";
import type { D1Database } from "@cloudflare/workers-types";
import { CONVERSION_VISITOR_FIELDS } from "../../shared/conversion-visitor-fields";

type Value = string | number;
type Bind = (value: Value) => string;
type Column = { sql: string; numeric?: boolean };
const CLICK_COLUMNS: Record<string, Column> = {
  ...Object.fromEntries(
    Object.entries(CLICK_FIELDS)
      .filter(([, value]) => value.filter)
      .map(([key, value]) => [key, { sql: `blob${value.slot}` }]),
  ),
  clickId: { sql: "blob1" },
  campaignId: { sql: "index1" },
  offerId: { sql: "blob2" },
  flowId: { sql: "blob3" },
  landingId: { sql: "blob4" },
  sourceId: { sql: "blob5" },
  country: { sql: "blob6" },
  device: { sql: "blob7" },
  os: { sql: "blob8" },
  browser: { sql: "blob9" },
  isBot: { sql: "blob10" },
  referrer: { sql: "blob11" },
  subId: { sql: "blob13" },
  isUnique: { sql: "double1", numeric: true },
  cost: { sql: "double2", numeric: true },
  httpStatus: { sql: "double11", numeric: true },
  botScore: { sql: "double12", numeric: true },
};
const CONVERSION_COLUMNS: Record<string, Column> = {
  ...Object.fromEntries(
    CONVERSION_VISITOR_FIELDS.map((field) => [
      field.key,
      { sql: `json_extract(x.${field.source}_json, '$.${field.path}')` },
    ]),
  ),
  ...Object.fromEntries(
    Array.from({ length: 5 }, (_, i) => [`subId${i + 1}`, { sql: `json_extract(x.sub_ids_json, '$[${i}]')` }]),
  ),
  contextState: {
    sql: "(CASE WHEN x.click_id IS NOT NULL THEN 'captured' WHEN j.state='captured' THEN 'pending' ELSE COALESCE(j.state,'legacy_unknown') END)",
  },
  conversionId: { sql: "c.conversion_id" },
  clickId: { sql: "c.click_id" },
  campaignId: { sql: "c.campaign_id" },
  offerId: { sql: "c.offer_id" },
  flowId: { sql: "c.flow_id" },
  landingId: { sql: "c.landing_id" },
  sourceId: { sql: "c.source_id" },
  status: { sql: "c.status" },
  conversionType: { sql: "c.conversion_type" },
  statusRaw: { sql: "c.status_raw" },
  revenue: { sql: "c.revenue", numeric: true },
  payout: { sql: "c.payout", numeric: true },
  cost: { sql: "c.cost", numeric: true },
  currency: { sql: "c.currency" },
  isUnique: { sql: "c.is_unique", numeric: true },
  attributed: { sql: "(CASE WHEN a.click_id IS NULL THEN 0 ELSE 1 END)", numeric: true },
};
const COMPARISONS: Partial<Record<FilterOperator, string>> = {
  EQUALS: "=",
  NOT_EQUALS: "!=",
  GREATER_THAN: ">",
  GREATER_OR_EQUAL: ">=",
  LESS_THAN: "<",
  LESS_OR_EQUAL: "<=",
};

/** Values are always bound. SQL fragments come only from the closed maps above. */
function predicate(column: Column, rule: FilterRule, bind: Bind, dialect: "ae" | "d1"): string {
  const col = column.sql;
  const present = column.numeric ? col + " IS NOT NULL" : "(" + col + " IS NOT NULL AND " + col + " != '')";
  const absent = column.numeric ? col + " IS NULL" : "(" + col + " IS NULL OR " + col + " = '')";
  if (rule.operator === "IS_SET") return present;
  if (rule.operator === "IS_NOT_SET") return absent;
  const placeholders = rule.values.map((value) => bind(column.numeric ? Number(value) : value));
  if (rule.operator === "IN_LIST" || rule.operator === "NOT_IN_LIST") {
    const sql = col + (rule.operator === "IN_LIST" ? " IN (" : " NOT IN (") + placeholders.join(", ") + ")";
    return rule.operator === "NOT_IN_LIST" ? "(" + col + " IS NULL OR " + sql + ")" : sql;
  }
  if (rule.operator === "CONTAINS" || rule.operator === "NOT_CONTAINS") {
    // Analytics SQL supports position(), but not LIKE ... ESCAPE. Literal substring
    // functions also prevent '%' and '_' in user text from becoming wildcards.
    const search = (dialect === "ae" ? "position(" : "instr(") + col + ", " + placeholders[0] + ")";
    return rule.operator === "CONTAINS" ? search + " > 0" : "(" + col + " IS NULL OR " + search + " = 0)";
  }
  const operator = COMPARISONS[rule.operator];
  if (!operator) throw new Error("Unsupported filter operator");
  const sql = col + " " + operator + " " + placeholders[0];
  return rule.operator === "NOT_EQUALS" ? "(" + col + " IS NULL OR " + sql + ")" : sql;
}

function networkRule(rule: FilterRule): { positive: FilterRule; exclude: boolean } {
  const exclude = ["NOT_EQUALS", "NOT_IN_LIST", "IS_NOT_SET"].includes(rule.operator);
  const operator: FilterOperator =
    rule.operator === "NOT_EQUALS"
      ? "EQUALS"
      : rule.operator === "NOT_IN_LIST"
        ? "IN_LIST"
        : rule.operator === "IS_NOT_SET"
          ? "IS_SET"
          : rule.operator;
  return { positive: { ...rule, operator }, exclude };
}

export class FilterExpansionError extends Error {}
export interface NetworkFilterMatch {
  ruleIndex: number;
  offerIds: string[];
  exclude: boolean;
}
export const MAX_NETWORK_FILTER_OFFERS = 500;

/** Network is current offer metadata, not an event snapshot. Resolve without truncation. */
export async function resolveClickNetworkFilters(
  db: D1Database,
  rules: readonly FilterRule[],
): Promise<NetworkFilterMatch[]> {
  let total = 0;
  const matches: NetworkFilterMatch[] = [];
  for (const [ruleIndex, rule] of rules.entries()) {
    if (rule.field !== "affiliateNetworkId") continue;
    const { positive, exclude } = networkRule(rule);
    const params: Value[] = [];
    const condition = predicate(
      { sql: "network_id" },
      positive,
      (value) => {
        params.push(value);
        return "?";
      },
      "d1",
    );
    const result = await db
      .prepare(
        "SELECT CAST(id AS TEXT) AS id FROM offers WHERE " + condition + " LIMIT " + (MAX_NETWORK_FILTER_OFFERS + 1),
      )
      .bind(...params)
      .all<{ id: string }>();
    const offerIds = (result.results ?? []).map((row) => String(row.id));
    total += offerIds.length;
    if (total > MAX_NETWORK_FILTER_OFFERS)
      throw new FilterExpansionError("Affiliate Network matches too many offers (maximum 500); narrow the filter");
    matches.push({ ruleIndex, offerIds, exclude });
  }
  return matches;
}

export function clickFilterSql(
  rules: readonly FilterRule[],
  networks: readonly NetworkFilterMatch[] = [],
): { where: string[]; params: Record<string, Value> } {
  const params: Record<string, Value> = {};
  let index = 0;
  const bind: Bind = (value) => {
    const key = "filter_" + index++;
    params[key] = value;
    return "$" + key;
  };
  const where = rules.map((rule, ruleIndex) => {
    if (rule.field === "affiliateNetworkId") {
      const match = networks.find((item) => item.ruleIndex === ruleIndex);
      if (!match) throw new Error("Affiliate Network filter was not resolved");
      if (!match.offerIds.length) return match.exclude ? "1 = 1" : "1 = 0";
      return predicate(
        CLICK_COLUMNS.offerId,
        { field: "offerId", operator: match.exclude ? "NOT_IN_LIST" : "IN_LIST", values: match.offerIds },
        bind,
        "ae",
      );
    }
    if ([...CLICK_NETWORK_FILTERS, ...CLICK_CONTEXT_FILTERS].some((key) => key === rule.field)) {
      if (!["EQUALS", "NOT_EQUALS", "IN_LIST", "NOT_IN_LIST"].includes(rule.operator))
        throw new Error("Unsupported click filter");
      const slot = CLICK_NETWORK_FILTERS.some((key) => key === rule.field) ? "blob19" : "blob20";
      const negative = rule.operator === "NOT_EQUALS" || rule.operator === "NOT_IN_LIST";
      const matches = rule.values.map(
        (value) => `position(${slot}, ${bind(JSON.stringify(rule.field) + ":" + JSON.stringify(value))}) > 0`,
      );
      const match = "(" + matches.join(" OR ") + ")";
      return negative ? `(${slot} IS NULL OR NOT ${match})` : match;
    }
    const column = Object.hasOwn(CLICK_COLUMNS, rule.field) ? CLICK_COLUMNS[rule.field] : undefined;
    if (
      !column ||
      !FILTER_FIELDS.clicks.some((field) => field.key === rule.field && field.operators.includes(rule.operator))
    )
      throw new Error("Unsupported click filter");
    return predicate(column, rule, bind, "ae");
  });
  return { where, params };
}

export function conversionFilterSql(rules: readonly FilterRule[]): { where: string[]; params: Value[] } {
  const params: Value[] = [];
  const bind: Bind = (value) => {
    params.push(value);
    return "?";
  };
  const where = rules.map((rule) => {
    if (rule.field === "affiliateNetworkId") {
      const { positive, exclude } = networkRule(rule);
      const condition = predicate({ sql: "o.network_id" }, positive, bind, "d1");
      return (
        (exclude ? "NOT EXISTS" : "EXISTS") +
        " (SELECT 1 FROM offers o WHERE CAST(o.id AS TEXT) = c.offer_id AND " +
        condition +
        ")"
      );
    }
    const column = Object.hasOwn(CONVERSION_COLUMNS, rule.field) ? CONVERSION_COLUMNS[rule.field] : undefined;
    if (
      !column ||
      !FILTER_FIELDS.conversions.some((field) => field.key === rule.field && field.operators.includes(rule.operator))
    )
      throw new Error("Unsupported conversion filter");
    const expression = predicate(column, rule, bind, "d1");
    // Unknown context never counts as a known negative; all snapshot predicates require an observed field.
    return column.sql.startsWith("json_extract(x.")
      ? `(x.click_id IS NOT NULL AND ${column.sql} IS NOT NULL AND ${expression})`
      : expression;
  });
  return { where, params };
}
