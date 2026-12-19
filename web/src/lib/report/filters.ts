/**
 * @module web/lib/report/filters
 * Bidirectional conversion between `<op>:<value>` report filter strings
 * and structured {@link FilterRule} objects (`#170`).
 */

import type { FilterRule } from "../../../../shared/table-filters";
import { FILTERABLE_DIMS, type FilterableDim } from "./dimensions";
import type { ReportFilters } from "./types";

const REPORT_RULE_OPERATORS = ["EQUALS", "NOT_EQUALS", "IN_LIST", "NOT_IN_LIST"] as const;
type ReportRuleOperator = (typeof REPORT_RULE_OPERATORS)[number];

const HANDLE_TO_OPERATOR: Record<string, ReportRuleOperator> = {
  eq: "EQUALS",
  neq: "NOT_EQUALS",
  in: "IN_LIST",
  not_in: "NOT_IN_LIST",
};

const OPERATOR_TO_HANDLE: Record<ReportRuleOperator, string> = {
  EQUALS: "eq",
  NOT_EQUALS: "neq",
  IN_LIST: "in",
  NOT_IN_LIST: "not_in",
};

/**
 * Converts `<op>:<value>` report filter strings into structured {@link FilterRule} items,
 * restricted to {@link FILTERABLE_DIMS}. Multi-value operators split on commas.
 *
 * @param filters - Active report filter map.
 * @returns Array of {@link FilterRule} objects.
 */
export function reportFiltersToRules(filters: ReportFilters): FilterRule[] {
  return FILTERABLE_DIMS.filter((dim) => Boolean(filters[dim])).map((dim) => {
    const raw = filters[dim]!;
    const idx = raw.indexOf(":");
    const handle = idx > 0 ? raw.slice(0, idx).toLowerCase() : "eq";
    const operator = HANDLE_TO_OPERATOR[handle] ?? "EQUALS";
    const value = idx > 0 && HANDLE_TO_OPERATOR[handle] ? raw.slice(idx + 1) : raw;
    const values =
      operator === "IN_LIST" || operator === "NOT_IN_LIST"
        ? value
            .split(",")
            .map((token) => token.trim())
            .filter(Boolean)
        : [value];
    return { field: dim, operator, values };
  });
}

/**
 * Encodes structured {@link FilterRule} items back into `<op>:<value>` {@link ReportFilters}.
 * Throws if a field is duplicated or a rule is invalid.
 *
 * @param rules - Array of structured filter rules.
 * @returns Encoded {@link ReportFilters} map.
 */
export function reportRulesToFilters(rules: FilterRule[]): ReportFilters {
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.field)) throw new Error("Each report field may only appear once");
    if (
      !FILTERABLE_DIMS.includes(rule.field as FilterableDim) ||
      !REPORT_RULE_OPERATORS.includes(rule.operator as ReportRuleOperator) ||
      rule.values.length === 0 ||
      rule.values.some((value) => !value)
    ) {
      throw new Error("Invalid report filter");
    }
    seen.add(rule.field);
  }
  return Object.fromEntries(
    rules.map((rule) => {
      const handle = OPERATOR_TO_HANDLE[rule.operator as ReportRuleOperator];
      const joined = rule.values.join(",");
      return [rule.field, handle === "eq" ? joined : `${handle}:${joined}`];
    }),
  );
}
