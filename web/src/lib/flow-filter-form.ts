import type { FlowFilterRow } from "../../../shared/flow-filters";
import { flowFilterDefinition, flowFilterRowError, parseFlowFilters } from "../../../shared/flow-filters";
import { flowFilterUnavailableReason, type FlowFilterLabelResolver } from "./flow-filter-labels";
import { flowTypeForm } from "./flow-type-form";

export { readInboundAliasText, inboundAliasesFormError } from "./inbound-parameters-form";
export type { FlowFilterLabelResolver } from "./flow-filter-labels";

const UNKNOWN_TYPE_FALLBACK = "unknown filter type; remove this row or choose a supported type";
const TOO_LONG_FALLBACK = "Filters must contain no more than 32768 characters.";

export function filterRowEditorError(row: FlowFilterRow, t?: FlowFilterLabelResolver): string | null {
  const definition = flowFilterDefinition(row.type);
  if (!definition) return t ? t("flowFilters.error.unknownType", UNKNOWN_TYPE_FALLBACK) : UNKNOWN_TYPE_FALLBACK;
  if (definition.availability === "provider_required") {
    const reason = flowFilterUnavailableReason(definition, t);
    const fallback = `${definition.unavailableReason} Remove this row before saving.`;
    return t ? t("flowFilters.error.providerRow", fallback, { reason }) : fallback;
  }
  return flowFilterRowError(row, t);
}

export function flowFiltersFormError(value: string, type: unknown = 0, t?: FlowFilterLabelResolver): string {
  if (value.length > 32768) return t ? t("flowFilters.error.tooLong", TOO_LONG_FALLBACK) : TOO_LONG_FALLBACK;
  if (flowTypeForm(type).isDefault) return "";
  const parsed = parseFlowFilters(value, t);
  if (!parsed.ok)
    return parsed.issues.map((issue) => `${issue.path ? `${issue.path}: ` : ""}${issue.message}`).join("; ");
  for (const [index, row] of parsed.config.rows.entries()) {
    const error = filterRowEditorError(row, t);
    if (error) {
      const fallback = `Filter ${index + 1}: ${error}`;
      return t ? t("flowFilters.error.rowPrefix", fallback, { index: index + 1, error }) : fallback;
    }
  }
  return "";
}
