import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DataTableColumn } from "mantine-datatable";
import { Button, NativeSelect, TextInput } from "@mantine/core";
import { useSearchParams } from "react-router";
import {
  ATTEMPT_STATES,
  ENTITY_TYPES,
  type S2SLogFilter,
  TASK_STATES,
  type S2SLogPage,
  type S2SLogRow,
  type S2SView,
} from "../../../../shared/postback-log";
import CursorPager from "../../components/CursorPager";
import TcDataTable from "../../components/TcDataTable";
import { apiFetch } from "../../lib/api";
import { queryKeys } from "../../lib/query-keys";
import { parseS2SQuery, s2sQueryParams } from "../../lib/maintenance-url";

const LABELS: Record<string, string> = {
  waiting: "Waiting",
  retry_pending: "Retry pending",
  in_flight: "In flight",
  delivered: "Delivered",
  failed: "Failed",
  succeeded: "Succeeded",
};

function queueDeliveryLabel(state: string): string {
  if (state === "failed") return "Final failure — no further automatic retry";
  if (state === "delivered") return "Delivered";
  if (state === "retry_pending") return "Automatic retry scheduled";
  if (state === "in_flight") return "Delivery in progress";
  return "Waiting for first attempt";
}

function attemptDeliveryLabel(row: {
  state: string;
  queueState: string | null;
  retryable?: boolean | null;
  terminal?: boolean | null;
  failureReason?: string | null;
  nextAttemptAt?: string | null;
}): string {
  if (row.queueState === "delivered" || row.state === "succeeded") return "Delivered";
  if (row.terminal === true || row.queueState === "failed") {
    const why = row.failureReason?.replaceAll("_", " ");
    return why ? `Final failure — ${why}` : "Final failure — no further automatic retry";
  }
  if (row.retryable === true || row.queueState === "deferred") {
    return row.nextAttemptAt ? `Retry scheduled · ${row.nextAttemptAt}` : "Retry scheduled";
  }
  return "Delivery failed";
}

export default function S2SLogs() {
  // #1547：view 与筛选入 URL（刷新/分享/后退恢复）；URL 是已应用筛选的唯一事实源。
  const [params, setParams] = useSearchParams();
  const urlState = useMemo(() => parseS2SQuery(params), [params]);
  const view = urlState.view;
  const filters = urlState.filter;
  const [draft, setDraft] = useState<S2SLogFilter>(() => ({ ...urlState.filter }));
  const [cursors, setCursors] = useState<(number | null)[]>([null]);
  const [validation, setValidation] = useState("");
  // URL 变化（提交筛选 / 切 view / 浏览器后退前进 / 分享直达）时把草稿与分页同步到已应用状态。
  const urlKey = `${view}|${JSON.stringify(filters)}`;
  const [prevUrlKey, setPrevUrlKey] = useState(urlKey);
  if (prevUrlKey !== urlKey) {
    setPrevUrlKey(urlKey);
    setDraft({ ...filters });
    setCursors([null]);
    setValidation("");
  }
  const updateUrl = (next: { view: S2SView; filter: S2SLogFilter }) => {
    const current = new URLSearchParams(location.search);
    setParams(s2sQueryParams(current, next));
  };
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: queryKeys.logs.s2s(view, filters, cursor),
    queryFn: () => {
      const params = new URLSearchParams({ limit: "50" });
      for (const [key, value] of Object.entries(filters)) {
        if (value) params.set(key, key === "since" || key === "until" ? `${value}T00:00:00.000Z` : value);
      }
      if (cursor) params.set("before_id", String(cursor));
      return apiFetch<S2SLogPage>(`/api/admin/logs/s2s${view === "queue" ? "/queue" : ""}?${params}`);
    },
    retry: false,
    staleTime: 0,
  });
  const states = view === "queue" ? TASK_STATES : ATTEMPT_STATES;
  const data = !query.isError && !query.isPending ? query.data : undefined;
  const switchView = (next: S2SView) => {
    if (next === view) return;
    setCursors([null]);
    setValidation("");
    updateUrl({ view: next, filter: { ...filters, state: "" } });
  };
  return (
    <section aria-label="S2S delivery logs">
      <div className="mb-3 flex gap-2">
        <Button
          size="xs"
          variant={view === "queue" ? "filled" : "default"}
          type="button"
          aria-pressed={view === "queue"}
          onClick={() => switchView("queue")}
        >
          Delivery tasks
        </Button>
        <Button
          size="xs"
          variant={view === "attempts" ? "filled" : "default"}
          type="button"
          aria-pressed={view === "attempts"}
          onClick={() => switchView("attempts")}
        >
          Attempt history
        </Button>
      </div>
      <p className="mb-3 text-sm text-[var(--tc-muted)]">
        {view === "queue"
          ? "One row per delivery task. Retries belong to the same task."
          : "One row per recorded delivery attempt. A task can have several attempts; historical attempts are kept independently."}{" "}
        Times and date filters use UTC. Totals cover all matching records, across pages. Destinations show the full URL
        with secret values masked.{" "}
        {view === "queue"
          ? "Date filters select when the task was created."
          : "Date filters select when the attempt was recorded."}
      </p>
      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.since && draft.until && draft.since >= draft.until) {
            setValidation("Before date must be later than From date.");
            return;
          }
          setValidation("");
          setCursors([null]);
          updateUrl({ view, filter: { ...draft, entity_id: draft.entity_id.trim() } });
        }}
      >
        <label className="text-sm">
          From date (UTC)
          <input
            className="tc-input block"
            type="date"
            value={draft.since}
            onChange={(event) => setDraft({ ...draft, since: event.target.value })}
          />
        </label>
        <label className="text-sm">
          Before date (UTC)
          <input
            className="tc-input block"
            type="date"
            value={draft.until}
            onChange={(event) => setDraft({ ...draft, until: event.target.value })}
          />
        </label>
        <NativeSelect
          label="Entity type"
          value={draft.entity_type}
          onChange={(event) => setDraft({ ...draft, entity_type: event.currentTarget.value })}
          data={[
            { value: "", label: "All types" },
            ...ENTITY_TYPES.map((value) => ({ value, label: value.replace("_id", "") })),
          ]}
        />
        <TextInput
          label="Entity ID"
          maxLength={128}
          value={draft.entity_id}
          onChange={(event) => setDraft({ ...draft, entity_id: event.currentTarget.value })}
        />
        <NativeSelect
          label="Delivery state"
          value={draft.state}
          onChange={(event) => setDraft({ ...draft, state: event.currentTarget.value })}
          data={[{ value: "", label: "All states" }, ...states.map((value) => ({ value, label: LABELS[value] }))]}
        />
        <Button size="xs" variant="default" type="submit">
          Apply filters
        </Button>
        <Button
          size="xs"
          variant="default"
          type="button"
          disabled={query.isFetching}
          onClick={() => {
            if (cursor === null) void query.refetch();
            else setCursors([null]);
          }}
        >
          Refresh S2S logs
        </Button>
      </form>
      {validation && <p role="alert">{validation}</p>}
      {query.isError && (
        <div role="alert" className="mb-4">
          Load failed: {query.error.message}{" "}
          <Button size="xs" variant="outline" type="button" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      )}
      {query.isFetching && <p role="status">Loading…</p>}
      {data && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-6" data-testid="s2s-summary">
            {["total", ...states].map((key) => (
              <div className="border border-[var(--tc-border)] px-4 py-3" key={key} data-testid={`s2s-summary-${key}`}>
                <div className="text-xs text-[var(--tc-muted)]">
                  {key === "total" ? (view === "queue" ? "Tasks" : "Attempts") : LABELS[key]}
                </div>
                <div className="mt-1 text-xl font-medium">{data.summary[key]}</div>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto border-y border-[var(--tc-border)]" data-testid="s2s-table">
            <TcDataTable<S2SLogRow>
              rows={data.rows}
              getKey={(row) => String(row.id)}
              resizableColumns
              storeColumnsKey="s2s-logs.columns.v1"
              columnToggleKey="s2s-logs.columns-visible.v1"
              emptyText={
                view === "queue"
                  ? "No delivery tasks match these filters."
                  : "No delivery attempts match these filters."
              }
              columns={
                [
                  { accessor: "id", title: "ID" },
                  { accessor: "createdAt", title: "Created (UTC)" },
                  {
                    accessor: "entityType",
                    title: "Entity",
                    render: (row) => (
                      <>
                        {row.entityType?.replace("_id", "") ?? "—"} {row.entityId}
                      </>
                    ),
                  },
                  {
                    accessor: "destination",
                    title: "Destination",
                    render: (row) => (
                      <div className="whitespace-normal">
                        <span>{row.method}</span> <span className="break-all font-mono text-xs">{row.destination}</span>
                      </div>
                    ),
                  },
                  {
                    accessor: "state",
                    title: "State",
                    render: (row) => <>{LABELS[row.state] ?? row.state}</>,
                  },
                  {
                    accessor: "status",
                    title: "HTTP",
                    render: (row) => (
                      <div className="whitespace-normal">
                        {row.status ?? "—"}
                        {row.error && <div>{row.error.replaceAll("_", " ")}</div>}
                      </div>
                    ),
                  },
                  {
                    accessor: "attempts",
                    title: "Attempts",
                    render: (row) => <>{row.attempts ?? "—"}</>,
                  },
                  {
                    accessor: view === "queue" ? "updatedAt" : "queueState",
                    title: view === "queue" ? "Task details (UTC)" : "Attempt details",
                    render: (row) => (
                      <div className="whitespace-normal">
                        {view === "queue" ? (
                          <>
                            <div>Conversion: {row.conversionId}</div>
                            <div>Click: {row.clickId ?? "—"}</div>
                            <div>{queueDeliveryLabel(row.state)}</div>
                            <div>Updated: {row.updatedAt}</div>
                            <div>
                              {row.state === "waiting" || row.state === "retry_pending"
                                ? `Available: ${row.availableAt}`
                                : row.deliveredAt
                                  ? `Delivered: ${row.deliveredAt}`
                                  : ""}
                            </div>
                          </>
                        ) : (
                          <>
                            <div>Conversion: {row.conversionId ?? "—"}</div>
                            <div>Click: {row.clickId ?? "—"}</div>
                            <div>{row.latencyMs == null ? "Latency unavailable" : `${row.latencyMs} ms`}</div>
                            <div>{row.queueState ?? "Legacy attempt"}</div>
                            <div>{attemptDeliveryLabel(row)}</div>
                          </>
                        )}
                      </div>
                    ),
                  },
                ] satisfies DataTableColumn<S2SLogRow>[]
              }
            />
          </div>
        </>
      )}
      <div className="mt-3 flex items-center gap-3">
        <CursorPager
          onPrevious={() => setCursors(cursors.slice(0, -1))}
          previousDisabled={cursors.length === 1 || query.isFetching}
          onNext={() => {
            if (data?.nextCursor) setCursors([...cursors, data.nextCursor]);
          }}
          nextDisabled={!data?.nextCursor || query.isFetching}
          separator={<span>Page {cursors.length}</span>}
        />
      </div>
    </section>
  );
}
