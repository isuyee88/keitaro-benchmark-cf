import { parseFlowFilters } from "../../../shared/flow-filters";

export type FlowLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

/** Display labels for Flow delivery status; persisted enum values stay lowercase. */
export const FLOW_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  active: "Active",
  inactive: "Inactive",
});

/** Readable label for a Flow delivery status; unknown historical values pass through verbatim. */
export function flowStatusLabel(value: string, t?: FlowLabelResolver): string {
  if (!Object.prototype.hasOwnProperty.call(FLOW_STATUS_LABELS, value)) return value;
  const fallback = FLOW_STATUS_LABELS[value];
  return t ? t(`flowStatus.${value}`, fallback) : fallback;
}

export type FlowCountState = { status: "known"; count: number } | { status: "loading" | "error" };
export type FlowFilterDraftCount = { source: string } & FlowCountState;

/** An editor can count incomplete rows without treating an unrelated source as its draft. */
export function flowFilterCount(source: string, draft?: FlowFilterDraftCount): FlowCountState {
  if (draft?.source === source)
    return draft.status === "known" ? { status: "known", count: draft.count } : { status: draft.status };
  const parsed = parseFlowFilters(source);
  return parsed.ok ? { status: "known", count: parsed.config.rows.length } : { status: "error" };
}

export function flowMonitoringCount(query: {
  isPending: boolean;
  isError: boolean;
  data?: { tasks: readonly unknown[] };
}): FlowCountState {
  if (query.isError) return { status: "error" };
  if (query.isPending) return { status: "loading" };
  return query.data && Array.isArray(query.data.tasks)
    ? { status: "known", count: query.data.tasks.length }
    : { status: "error" };
}

export function flowTabCount(
  tab: "Filters" | "Monitoring",
  state: FlowCountState,
  t?: FlowLabelResolver,
): { text: string; description: string } {
  const label = (key: string, fallback: string, values?: Record<string, unknown>): string =>
    t ? t(`flowTabs.${key}`, fallback, values) : fallback;
  const tabLabel = label(tab === "Filters" ? "filters" : "monitoring", tab);
  const subject = tab === "Filters" ? "Filter count" : "Monitoring task count";
  if (state.status !== "known")
    return {
      text: label(
        state.status === "loading" ? "tabLoading" : "tabUnavailable",
        `${tab} (${state.status === "loading" ? "…" : "?"})`,
        { tab: tabLabel },
      ),
      description: label(
        state.status === "loading"
          ? tab === "Filters"
            ? "filterLoading"
            : "taskLoading"
          : tab === "Filters"
            ? "filterUnavailable"
            : "taskUnavailable",
        `${subject} ${state.status === "loading" ? "loading" : "unavailable"}`,
      ),
    };
  const noun = tab === "Filters" ? "filter" : "monitoring task";
  const singular = state.count === 1;
  return {
    text: label("tabCount", `${tab} (${state.count})`, { tab: tabLabel, count: state.count }),
    description: label(
      tab === "Filters" ? (singular ? "filterOne" : "filterMany") : singular ? "taskOne" : "taskMany",
      `${state.count} ${noun}${singular ? "" : "s"}`,
      { count: state.count },
    ),
  };
}
