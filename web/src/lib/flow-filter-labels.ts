// flow-filter-labels.ts —— Flow 过滤目录的展示层本地化（shared/flow-filters.ts 的枚举与标签不承载语言）。
// 默认回落目录里的英文源文案，en-US 与缺词条时行为保持不变。
import type { FlowFilterDefinition } from "../../../shared/flow-filters";

export type FlowFilterLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

const GROUP_KEYS: Readonly<Record<FlowFilterDefinition["group"], string>> = {
  "Date and time": "dateAndTime",
  Other: "other",
  Parameters: "parameters",
  GEO: "geo",
  Network: "network",
  Bot: "bot",
  "Device and browser": "deviceBrowser",
  "Sub ID": "subId",
};

export function flowFilterCatalogLabel(
  definition: Pick<FlowFilterDefinition, "type" | "label">,
  t?: FlowFilterLabelResolver,
): string {
  return t ? t(`flowFilters.catalog.${definition.type}`, definition.label) : definition.label;
}

export function flowFilterGroupLabel(group: FlowFilterDefinition["group"], t?: FlowFilterLabelResolver): string {
  const key = GROUP_KEYS[group];
  return t && key ? t(`flowFilters.group.${key}`, group) : group;
}

export function flowFilterUnavailableReason(
  definition: Pick<FlowFilterDefinition, "type" | "unavailableReason">,
  t?: FlowFilterLabelResolver,
): string {
  const fallback = definition.unavailableReason ?? "";
  return t && fallback ? t(`flowFilters.unavailable.${definition.type}`, fallback) : fallback;
}

/** 下拉选项文案：provider 受限类型保留「(provider required)」后缀，值仍是持久化 enum。 */
export function flowFilterOptionLabel(
  definition: Pick<FlowFilterDefinition, "type" | "label" | "availability">,
  t?: FlowFilterLabelResolver,
): string {
  const label = flowFilterCatalogLabel(definition, t);
  if (definition.availability !== "provider_required") return label;
  const fallback = `${definition.label} (provider required)`;
  return t ? t("flowFilters.providerRequiredLabel", fallback, { label: definition.label }) : fallback;
}
