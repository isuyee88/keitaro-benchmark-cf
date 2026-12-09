import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DataTableColumn } from "mantine-datatable";
import {
  ATTEMPT_STATES,
  ENTITY_TYPES,
  TASK_STATES,
  type S2SLogPage,
  type S2SLogRow,
  type S2SView,
} from "../../../../shared/postback-log";
import TcDataTable from "../../components/TcDataTable";
import { apiFetch } from "../../lib/api";

const LABELS: Record<string, string> = {
  waiting: "Waiting",
  retry_pending: "Retry pending",
  in_flight: "In flight",
  delivered: "Delivered",
  failed: "Failed",
  succeeded: "Succeeded",
};
const EMPTY = { since: "", until: "", entity_type: "", entity_id: "", state: "" };

export default function S2SLogs() {
  const [view, setView] = useState<S2SView>("queue");
  const [draft, setDraft] = useState(EMPTY);
  const [filters, setFilters] = useState(EMPTY);
  const [cursors, setCursors] = useState<(number | null)[]>([null]);
  const [validation, setValidation] = useState("");
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: ["s2s-logs", view, filters, cursor],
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
    setView(next);
    setDraft({ ...draft, state: "" });
    setFilters({ ...filters, state: "" });
    setCursors([null]);
    setValidation("");
  };
  return (
    <section aria-label="S2S delivery logs">
      <div className="mb-3 flex gap-2">
        <button type="button" className="tc-btn" aria-pressed={view === "queue"} onClick={() => switchView("queue")}>
          Delivery tasks
        </button>
        <button
          type="button"
          className="tc-btn"
          aria-pressed={view === "attempts"}
          onClick={() => switchView("attempts")}
        >
          Attempt history
        </button>
      </div>
      <p className="mb-3 text-sm text-[var(--tc-muted)]">
        {view === "queue"
          ? "One row per delivery task. Retries belong to the same task."
          : "One row per recorded delivery attempt. A task can have several attempts; historical attempts are kept independently."}{" "}
        Times and date filters use UTC. Totals cover all matching records, across pages. Destinations show the origin
        only.{" "}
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
          setFilters({ ...draft, entity_id: draft.entity_id.trim() });
          setCursors([null]);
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
        <label className="text-sm">
          Entity type
          <select
            className="tc-input block"
            value={draft.entity_type}
            onChange={(event) => setDraft({ ...draft, entity_type: event.target.value })}
          >
            <option value="">All types</option>
            {ENTITY_TYPES.map((value) => (
              <option key={value} value={value}>
                {value.replace("_id", "")}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Entity ID
          <input
            className="tc-input block"
            maxLength={128}
            value={draft.entity_id}
            onChange={(event) => setDraft({ ...draft, entity_id: event.target.value })}
          />
        </label>
        <label className="text-sm">
          Delivery state
          <select
            className="tc-input block"
            value={draft.state}
            onChange={(event) => setDraft({ ...draft, state: event.target.value })}
          >
            <option value="">All states</option>
            {states.map((value) => (
              <option key={value} value={value}>
                {LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <button className="tc-btn" type="submit">
          Apply filters
        </button>
        <button
          className="tc-btn"
          type="button"
          disabled={query.isFetching}
          onClick={() => {
            if (cursor === null) void query.refetch();
            else setCursors([null]);
          }}
        >
          Refresh S2S logs
        </button>
      </form>
      {validation && <p role="alert">{validation}</p>}
      {query.isError && (
        <div role="alert" className="mb-4">
          Load failed: {query.error.message}{" "}
          <button className="tc-btn" type="button" onClick={() => void query.refetch()}>
            Retry
          </button>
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
                      <>
                        {row.method} {row.destination}
                      </>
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
                            <div>{row.latencyMs == null ? "Latency unavailable" : `${row.latencyMs} ms`}</div>
                            <div>{row.queueState ?? "Legacy attempt"}</div>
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
        <button
          className="tc-btn"
          type="button"
          disabled={cursors.length === 1 || query.isFetching}
          onClick={() => setCursors(cursors.slice(0, -1))}
        >
          Previous page
        </button>
        <span>Page {cursors.length}</span>
        <button
          className="tc-btn"
          type="button"
          disabled={!data?.nextCursor || query.isFetching}
          onClick={() => {
            if (data?.nextCursor) setCursors([...cursors, data.nextCursor]);
          }}
        >
          Next page
        </button>
      </div>
    </section>
  );
}
