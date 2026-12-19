/**
 * @module web/src/pages/maintenance/S2SLogs
 * S2S 回传投递任务与尝试历史日志页面。
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DataTableColumn } from "mantine-datatable";
import { Button, NativeSelect, TextInput } from "@mantine/core";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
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
import QueryErrorNotice from "../../components/QueryErrorNotice";
import StatusBadge from "../../components/StatusBadge";
import TcDataTable from "../../components/TcDataTable";
import { apiFetch } from "../../lib/api";
import { formatDateTime } from "../../lib/display-format";
import { queryKeys } from "../../lib/query-keys";
import { parseS2SQuery, s2sQueryParams } from "../../lib/maintenance-url";

function stateLabel(t: TFunction, state: string): string {
  return t(`maintenance.s2s.state.${state}`, {
    defaultValue:
      {
        waiting: "Waiting",
        retry_pending: "Retry pending",
        in_flight: "In flight",
        delivered: "Delivered",
        failed: "Failed",
        succeeded: "Succeeded",
      }[state] ?? state,
  });
}

function entityLabel(t: TFunction, value: string): string {
  const normalized = value.replace("_id", "");
  return t(`maintenance.s2s.entity.${value}`, {
    defaultValue: normalized.charAt(0).toUpperCase() + normalized.slice(1),
  });
}

function utcTime(value: string | null | undefined): string {
  if (!value) return "—";
  return formatDateTime(value, { zone: "UTC" }) || value;
}

function httpStatusToneClass(status: number | null | undefined): string {
  if (status == null) return "text-[var(--tc-muted)]";
  if (status >= 200 && status < 300) return "font-medium text-[var(--tc-pos)]";
  if (status >= 300 && status < 400) return "font-medium text-[var(--tc-warning-text)]";
  return "font-medium text-[var(--tc-neg)]";
}

function queueDeliveryLabel(t: TFunction, state: string): string {
  if (state === "failed")
    return t("maintenance.s2s.queue.finalFailureNoRetry", {
      defaultValue: "Final failure — no further automatic retry",
    });
  if (state === "delivered") return t("maintenance.s2s.queue.delivered", { defaultValue: "Delivered" });
  if (state === "retry_pending")
    return t("maintenance.s2s.queue.retryScheduled", { defaultValue: "Automatic retry scheduled" });
  if (state === "in_flight") return t("maintenance.s2s.queue.inProgress", { defaultValue: "Delivery in progress" });
  return t("maintenance.s2s.queue.waitingFirst", { defaultValue: "Waiting for first attempt" });
}

function attemptDeliveryLabel(
  t: TFunction,
  row: {
    state: string;
    queueState: string | null;
    retryable?: boolean | null;
    terminal?: boolean | null;
    failureReason?: string | null;
    nextAttemptAt?: string | null;
  },
): string {
  if (row.queueState === "delivered" || row.state === "succeeded")
    return t("maintenance.s2s.queue.delivered", { defaultValue: "Delivered" });
  if (row.terminal === true || row.queueState === "failed") {
    const why = row.failureReason?.replaceAll("_", " ");
    return why
      ? t("maintenance.s2s.attempt.finalFailure", {
          why,
          defaultValue: `Final failure — ${why}`,
        })
      : t("maintenance.s2s.attempt.finalFailureNoRetry", {
          defaultValue: "Final failure — no further automatic retry",
        });
  }
  if (row.retryable === true || row.queueState === "deferred") {
    return row.nextAttemptAt
      ? t("maintenance.s2s.attempt.retryScheduledAt", {
          at: utcTime(row.nextAttemptAt),
          defaultValue: `Retry scheduled · ${row.nextAttemptAt}`,
        })
      : t("maintenance.s2s.attempt.retryScheduled", { defaultValue: "Retry scheduled" });
  }
  return t("maintenance.s2s.attempt.deliveryFailed", { defaultValue: "Delivery failed" });
}

/** 展示 S2S 投递队列与历史尝试记录的筛选与分页列表。 */
export default function S2SLogs() {
  const { t } = useTranslation();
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
    <section aria-label={t("maintenance.s2s.ariaLabel", { defaultValue: "S2S delivery logs" })}>
      <div className="mb-3 flex gap-2">
        <Button
          size="xs"
          variant={view === "queue" ? "filled" : "default"}
          type="button"
          aria-pressed={view === "queue"}
          onClick={() => switchView("queue")}
        >
          {t("maintenance.s2s.viewQueue", { defaultValue: "Delivery tasks" })}
        </Button>
        <Button
          size="xs"
          variant={view === "attempts" ? "filled" : "default"}
          type="button"
          aria-pressed={view === "attempts"}
          onClick={() => switchView("attempts")}
        >
          {t("maintenance.s2s.viewAttempts", { defaultValue: "Attempt history" })}
        </Button>
      </div>
      <p className="mb-3 text-sm text-[var(--tc-muted)]">
        {view === "queue"
          ? t("maintenance.s2s.introQueue", {
              defaultValue: "One row per delivery task. Retries belong to the same task.",
            })
          : t("maintenance.s2s.introAttempts", {
              defaultValue:
                "One row per recorded delivery attempt. A task can have several attempts; historical attempts are kept independently.",
            })}{" "}
        {t("maintenance.s2s.timeNote", {
          defaultValue:
            "Times and date filters use UTC. Totals cover all matching records, across pages. Destinations show the full URL with secret values masked.",
        })}{" "}
        {view === "queue"
          ? t("maintenance.s2s.filterNoteQueue", { defaultValue: "Date filters select when the task was created." })
          : t("maintenance.s2s.filterNoteAttempts", {
              defaultValue: "Date filters select when the attempt was recorded.",
            })}
      </p>
      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.since && draft.until && draft.since >= draft.until) {
            setValidation(
              t("maintenance.s2s.validationDateOrder", { defaultValue: "Before date must be later than From date." }),
            );
            return;
          }
          setValidation("");
          setCursors([null]);
          updateUrl({ view, filter: { ...draft, entity_id: draft.entity_id.trim() } });
        }}
      >
        <TextInput
          type="date"
          label={t("maintenance.s2s.fromDate", { defaultValue: "From date (UTC)" })}
          value={draft.since}
          onChange={(event) => setDraft({ ...draft, since: event.currentTarget.value })}
        />
        <TextInput
          type="date"
          label={t("maintenance.s2s.beforeDate", { defaultValue: "Before date (UTC)" })}
          value={draft.until}
          onChange={(event) => setDraft({ ...draft, until: event.currentTarget.value })}
        />
        <NativeSelect
          label={t("maintenance.s2s.entityType", { defaultValue: "Entity type" })}
          value={draft.entity_type}
          onChange={(event) => setDraft({ ...draft, entity_type: event.currentTarget.value })}
          data={[
            { value: "", label: t("maintenance.s2s.allTypes", { defaultValue: "All types" }) },
            ...ENTITY_TYPES.map((value) => ({ value, label: entityLabel(t, value) })),
          ]}
        />
        <TextInput
          label={t("maintenance.s2s.entityId", { defaultValue: "Entity ID" })}
          maxLength={128}
          value={draft.entity_id}
          onChange={(event) => setDraft({ ...draft, entity_id: event.currentTarget.value })}
        />
        <NativeSelect
          label={t("maintenance.s2s.deliveryState", { defaultValue: "Delivery state" })}
          value={draft.state}
          onChange={(event) => setDraft({ ...draft, state: event.currentTarget.value })}
          data={[
            { value: "", label: t("ui.All states", { defaultValue: "All states" }) },
            ...states.map((value) => ({ value, label: stateLabel(t, value) })),
          ]}
        />
        <Button size="xs" variant="default" type="submit">
          {t("maintenance.s2s.applyFilters", { defaultValue: "Apply filters" })}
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
          {t("maintenance.s2s.refresh", { defaultValue: "Refresh S2S logs" })}
        </Button>
      </form>
      {validation && <p role="alert">{validation}</p>}
      <QueryErrorNotice scope="log" error={query.error} fetching={query.isFetching} onRetry={() => query.refetch()} />
      {query.isFetching && <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>}
      {data && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-6" data-testid="s2s-summary">
            {["total", ...states].map((key) => (
              <div className="border border-[var(--tc-border)] px-4 py-3" key={key} data-testid={`s2s-summary-${key}`}>
                <div className="text-xs text-[var(--tc-muted)]">
                  {key === "total"
                    ? view === "queue"
                      ? t("maintenance.s2s.summaryTasks", { defaultValue: "Tasks" })
                      : t("maintenance.s2s.summaryAttempts", { defaultValue: "Attempts" })
                    : stateLabel(t, key)}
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
                  ? t("maintenance.s2s.emptyQueue", { defaultValue: "No delivery tasks match these filters." })
                  : t("maintenance.s2s.emptyAttempts", { defaultValue: "No delivery attempts match these filters." })
              }
              columns={
                [
                  { accessor: "id", title: t("ui.ID", { defaultValue: "ID" }) },
                  {
                    accessor: "createdAt",
                    title: t("maintenance.s2s.colCreated", { defaultValue: "Created (UTC)" }),
                    render: (row) => <time dateTime={row.createdAt}>{utcTime(row.createdAt)}</time>,
                  },
                  {
                    accessor: "entityType",
                    title: t("maintenance.s2s.colEntity", { defaultValue: "Entity" }),
                    render: (row) => (
                      <>
                        {row.entityType ? entityLabel(t, row.entityType) : "—"} {row.entityId}
                      </>
                    ),
                  },
                  {
                    accessor: "destination",
                    title: t("maintenance.s2s.colDestination", { defaultValue: "Destination" }),
                    render: (row) => (
                      <div
                        className="flex max-w-[360px] items-center gap-1.5"
                        title={`${row.method} ${row.destination}`}
                      >
                        <span className="shrink-0 font-medium">{row.method}</span>
                        <span className="min-w-0 truncate font-mono text-xs">{row.destination}</span>
                      </div>
                    ),
                  },
                  {
                    accessor: "state",
                    title: t("maintenance.s2s.colState", { defaultValue: "State" }),
                    render: (row) => <StatusBadge state={row.state} label={stateLabel(t, row.state)} />,
                  },
                  {
                    accessor: "status",
                    title: t("maintenance.s2s.colHttp", { defaultValue: "HTTP" }),
                    render: (row) => (
                      <div className="whitespace-normal">
                        <span className={httpStatusToneClass(row.status)}>{row.status ?? "—"}</span>
                        {row.error && (
                          <div className="text-xs text-[var(--tc-neg)]">{row.error.replaceAll("_", " ")}</div>
                        )}
                      </div>
                    ),
                  },
                  {
                    accessor: "attempts",
                    title: t("maintenance.s2s.colAttempts", { defaultValue: "Attempts" }),
                    render: (row) => <>{row.attempts ?? "—"}</>,
                  },
                  {
                    accessor: view === "queue" ? "updatedAt" : "queueState",
                    title:
                      view === "queue"
                        ? t("maintenance.s2s.colTaskDetails", { defaultValue: "Task details (UTC)" })
                        : t("maintenance.s2s.colAttemptDetails", { defaultValue: "Attempt details" }),
                    render: (row) => (
                      <div className="whitespace-normal">
                        {view === "queue" ? (
                          <>
                            <div>
                              {t("maintenance.s2s.conversion", {
                                id: row.conversionId,
                                defaultValue: `Conversion: ${row.conversionId}`,
                              })}
                            </div>
                            <div>
                              {t("maintenance.s2s.click", {
                                id: row.clickId ?? "—",
                                defaultValue: `Click: ${row.clickId ?? "—"}`,
                              })}
                            </div>
                            <div>{queueDeliveryLabel(t, row.state)}</div>
                            <div>
                              {t("maintenance.s2s.updated", {
                                time: utcTime(row.updatedAt),
                                defaultValue: `Updated: ${row.updatedAt}`,
                              })}
                            </div>
                            <div>
                              {row.state === "waiting" || row.state === "retry_pending"
                                ? t("maintenance.s2s.available", {
                                    time: utcTime(row.availableAt),
                                    defaultValue: `Available: ${row.availableAt}`,
                                  })
                                : row.deliveredAt
                                  ? t("maintenance.s2s.deliveredAt", {
                                      time: utcTime(row.deliveredAt),
                                      defaultValue: `Delivered: ${row.deliveredAt}`,
                                    })
                                  : ""}
                            </div>
                          </>
                        ) : (
                          <>
                            <div>
                              {t("maintenance.s2s.conversion", {
                                id: row.conversionId ?? "—",
                                defaultValue: `Conversion: ${row.conversionId ?? "—"}`,
                              })}
                            </div>
                            <div>
                              {t("maintenance.s2s.click", {
                                id: row.clickId ?? "—",
                                defaultValue: `Click: ${row.clickId ?? "—"}`,
                              })}
                            </div>
                            <div>
                              {row.latencyMs == null
                                ? t("maintenance.s2s.latencyUnavailable", { defaultValue: "Latency unavailable" })
                                : `${row.latencyMs} ms`}
                            </div>
                            <div>
                              {row.queueState
                                ? t(`maintenance.s2s.state.${row.queueState}`, { defaultValue: row.queueState })
                                : t("maintenance.s2s.legacyAttempt", { defaultValue: "Legacy attempt" })}
                            </div>
                            <div>{attemptDeliveryLabel(t, row)}</div>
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
          textPrevious={t("common.previousPage", { defaultValue: "Previous page" })}
          textNext={t("common.nextPage", { defaultValue: "Next page" })}
          separator={
            <span>{t("maintenance.s2s.page", { page: cursors.length, defaultValue: `Page ${cursors.length}` })}</span>
          }
        />
      </div>
    </section>
  );
}
