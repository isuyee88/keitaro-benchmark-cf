export { readInboundAliasText, inboundAliasesFormError } from "./inbound-parameters-form";
import {
  flowFilterDefinition,
  flowFilterRowError,
  parseFlowFilters,
  type FlowFilterRow,
} from "../../../shared/flow-filters";

export function filterRowEditorError(row: FlowFilterRow): string | null {
  const definition = flowFilterDefinition(row.type);
  if (!definition) return "unknown filter type; remove this row or choose a supported type";
  if (definition.availability === "provider_required")
    return `${definition.unavailableReason} Remove this row before saving.`;
  return flowFilterRowError(row);
}

export function flowFiltersFormError(value: string): string {
  const parsed = parseFlowFilters(value);
  if (!parsed.ok)
    return parsed.issues.map((issue) => `${issue.path ? `${issue.path}: ` : ""}${issue.message}`).join("; ");
  for (const [index, row] of parsed.config.rows.entries()) {
    const error = filterRowEditorError(row);
    if (error) return `Filter ${index + 1}: ${error}`;
  }
  return "";
}
