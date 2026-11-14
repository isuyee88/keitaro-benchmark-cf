import { parseFlowFilters } from "../../../shared/flow-filters";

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
): { text: string; description: string } {
  const subject = tab === "Filters" ? "Filter count" : "Monitoring task count";
  if (state.status !== "known")
    return {
      text: `${tab} (${state.status === "loading" ? "…" : "?"})`,
      description: `${subject} ${state.status === "loading" ? "loading" : "unavailable"}`,
    };
  const noun = tab === "Filters" ? "filter" : "monitoring task";
  return { text: `${tab} (${state.count})`, description: `${state.count} ${noun}${state.count === 1 ? "" : "s"}` };
}
