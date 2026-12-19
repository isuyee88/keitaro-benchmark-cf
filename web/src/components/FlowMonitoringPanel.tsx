import { useState } from "react";
import { Button } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";
import { safeErrorMessage } from "../lib/safe-error";
import { formatDateTime } from "../lib/display-format";
import MonitoringTaskFields from "./MonitoringTaskFields";
import ConfirmDialog from "./ConfirmDialog";
import TcDataTable from "./TcDataTable";
import { EMPTY_TASK_FORM, taskToForm, type MonitoringTaskForm as TaskForm } from "../lib/monitoring-task-form";
import type { FlowMonitoringTasks, MonitoringTask } from "../lib/flow-monitoring";
import { monitoringActionLabel, monitoringConditionLabel } from "../../../shared/flow-display-labels";

interface MonitoringRun {
  outcome: string;
  cause?: string;
  actionApplied?: boolean;
  actionState?: string;
  actionReason?: string;
  recordingState?: string;
}

interface MonitoringEvent {
  id: string;
  task_id: number;
  source: string;
  started_at: string;
  completed_at: string | null;
  condition_outcome: string;
  cause: string | null;
  action_state: string;
  action_applied: number;
  action_reason: string | null;
}

const message = (error: unknown) => safeErrorMessage(error);
const formatTime = (value: string) => formatDateTime(value, { zone: "UTC" }) || value;
const HISTORY_LIMIT = 20;
// #1546：只有纯只读检查（do_nothing）可以「Run now」直接执行；其余 action 都会改变外部状态
// （disable_flow / replace_direct_url / grab_from_page / webhook 等），必须先确认目标与动作。
const READ_ONLY_MONITORING_ACTIONS = new Set(["do_nothing"]);
const requiresRunConfirmation = (actionType: string) => !READ_ONLY_MONITORING_ACTIONS.has(actionType);

export default function FlowMonitoringPanel({
  flowId,
  active,
  tasks,
  flowChanged,
  onFlowChanged,
  onReloadFlow,
}: {
  flowId: string;
  active: boolean;
  tasks: FlowMonitoringTasks;
  flowChanged: boolean;
  onFlowChanged: () => void;
  onReloadFlow: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const flowLabel = (key: string, defaultValue: string, values?: Record<string, unknown>): string =>
    t(key, defaultValue, values ?? {});
  const client = useQueryClient();
  const [taskForm, setTaskForm] = useState<TaskForm | null>(null);
  const [editing, setEditing] = useState<{ id: number; revision?: string } | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);
  const [pendingRun, setPendingRun] = useState<MonitoringTask | null>(null);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<MonitoringRun | null>(null);
  const [offset, setOffset] = useState(0);
  const history = useQuery({
    queryKey: ["monitoring-events", flowId, offset],
    enabled: active,
    queryFn: ({ signal }) =>
      apiFetch<{ total: number; events: MonitoringEvent[] }>(
        `/api/admin/flows/${flowId}/monitoring-events?limit=${HISTORY_LIMIT}&offset=${offset}`,
        { signal },
      ),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const refreshTasks = () => client.invalidateQueries({ queryKey: ["monitoring-tasks", flowId] });
  const saveTask = useMutation({
    mutationFn: ({ taskId, payload }: { taskId?: number; payload: Record<string, unknown> }) =>
      apiFetch(`/api/admin/flows/${flowId}/monitoring-tasks${taskId === undefined ? "" : `/${taskId}`}`, {
        method: taskId === undefined ? "POST" : "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      void refreshTasks();
      setTaskForm(null);
      setEditing(null);
      setError("");
    },
    onError: (failure) => setError(message(failure)),
  });
  const runTask = useMutation({
    mutationFn: (task: MonitoringTask) =>
      apiFetch<{ run: MonitoringRun }>(`/api/admin/flows/${flowId}/monitoring-tasks/${task.id}/run`, {
        method: "POST",
      }),
    onMutate: () => {
      setError("");
      setFeedback(null);
    },
    onSuccess: ({ run }, task) => {
      setFeedback(run);
      void refreshTasks();
      setOffset(0);
      void client.invalidateQueries({ queryKey: ["monitoring-events", flowId] });
      if (run.actionApplied && ["disable_flow", "replace_direct_url", "grab_from_page"].includes(task.action_type))
        onFlowChanged();
    },
    onError: (failure) => setError(message(failure)),
  });
  const deleteTask = useMutation({
    mutationFn: (taskId: number) =>
      apiFetch(`/api/admin/flows/${flowId}/monitoring-tasks/${taskId}`, { method: "DELETE" }),
    onSuccess: () => {
      void refreshTasks();
      setError("");
    },
    onError: (failure) => setError(message(failure)),
  });
  const reloadFlow = useMutation({ mutationFn: onReloadFlow, onError: (failure) => setError(message(failure)) });
  const updateForm = (patch: Partial<TaskForm>) =>
    setTaskForm((current) => (current ? { ...current, ...patch } : current));
  const needsConditionValue = taskForm?.condition_type === "contains" || taskForm?.condition_type === "not_contains";
  const events = history.data?.events ?? [];
  const total = history.data?.total ?? 0;
  const actionState =
    feedback?.actionState ??
    (feedback?.actionApplied === true ? "applied" : feedback?.actionApplied === false ? "not_applied" : "not reported");

  return (
    <div data-testid="flow-monitoring-panel" className="space-y-4">
      {error && (
        <p role="alert" data-testid="monitoring-error" className="text-sm text-[var(--tc-danger)]">
          {error}
        </p>
      )}
      {flowChanged && (
        <div
          role="status"
          data-testid="monitoring-flow-changed"
          className="space-y-2 rounded border border-[var(--tc-border)] p-3 text-sm"
        >
          <p>{t("flowMonitoring.changed")}</p>
          <Button type="button" variant="default" disabled={reloadFlow.isPending} onClick={() => reloadFlow.mutate()}>
            {reloadFlow.isPending ? t("flowMonitoring.reloading") : t("flowMonitoring.reloadLatest")}
          </Button>
        </div>
      )}
      {(runTask.isPending || feedback) && (
        <div
          role="status"
          data-testid="monitoring-run-feedback"
          className="space-y-1 rounded border border-[var(--tc-border)] p-3 text-sm"
        >
          {runTask.isPending ? (
            <p>{t("flowMonitoring.running")}</p>
          ) : (
            feedback && (
              <>
                <p>
                  {t("flowMonitoring.conditionPrefix")}
                  {feedback.outcome}
                  {feedback.cause ? ` · ${feedback.cause}` : ""}
                </p>
                <p>
                  {t("flowMonitoring.actionPrefix")}
                  {actionState}
                  {feedback.actionReason ? ` · ${feedback.actionReason}` : ""}
                </p>
                {feedback.recordingState === "unavailable" && <p>{t("flowMonitoring.historyUnavailable")}</p>}
              </>
            )
          )}
        </div>
      )}
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">{t("flowMonitoring.tasks")}</span>
        <Button
          type="button"
          variant="default"
          data-testid="monitoring-add"
          disabled={saveTask.isPending}
          onClick={() => {
            setTaskForm({ ...EMPTY_TASK_FORM });
            setEditing(null);
            setError("");
          }}
        >
          {t("flowMonitoring.addTask")}
        </Button>
      </div>
      {tasks.isPending ? (
        <p role="status" className="text-sm">
          {t("flowMonitoring.loadingTasks")}
        </p>
      ) : tasks.isError ? (
        <div className="space-y-2 text-sm">
          <p role="alert" className="text-[var(--tc-danger)]">
            {message(tasks.error)}
          </p>
          <Button type="button" variant="default" onClick={() => void tasks.refetch()}>
            {t("flowMonitoring.retryTasks")}
          </Button>
        </div>
      ) : (
        <>
          {(tasks.data?.tasks ?? []).length === 0 && !taskForm && (
            <p className="text-sm text-[var(--tc-muted)]" data-testid="flow-monitoring-empty">
              {t("flowMonitoring.emptyTasks")}
            </p>
          )}
          <div className="space-y-2">
            {(tasks.data?.tasks ?? []).map((task) => (
              <div
                key={task.id}
                data-testid={`monitoring-task-${task.id}`}
                className="flex flex-wrap items-center gap-2 rounded border border-[var(--tc-border)] px-3 py-2 text-sm"
              >
                <span className="min-w-0 max-w-[16rem] truncate" data-testid={`monitoring-target-${task.id}`}>
                  {task.target_type === "url"
                    ? task.target_value
                    : t("flowMonitoring.offerTarget", { id: task.target_value })}
                </span>
                <span className="text-[var(--tc-muted)]">
                  {monitoringConditionLabel(task.condition_type, flowLabel)}
                  {task.condition_value ? ` "${task.condition_value}"` : ""} →{" "}
                  {monitoringActionLabel(task.action_type, flowLabel)} ·{" "}
                  {t("flowMonitoring.every", { minutes: task.interval_minutes })}
                </span>
                {task.state === "paused" && (
                  <span className="rounded bg-[var(--tc-border)] px-1.5 py-0.5 text-xs">
                    {t("flowMonitoring.paused")}
                  </span>
                )}
                <span className="ml-auto text-[var(--tc-muted)]" data-testid={`monitoring-result-${task.id}`}>
                  {task.last_run_at
                    ? `${task.last_result ?? ""} · ${formatTime(task.last_run_at)}`
                    : t("flowMonitoring.neverRun")}
                </span>
                <Button
                  type="button"
                  variant="default"
                  data-testid={`monitoring-run-${task.id}`}
                  disabled={runTask.isPending || deleteTask.isPending}
                  onClick={() => {
                    if (requiresRunConfirmation(task.action_type)) setPendingRun(task);
                    else runTask.mutate(task);
                  }}
                >
                  {t("flowMonitoring.runNow")}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  data-testid={`monitoring-edit-${task.id}`}
                  disabled={saveTask.isPending}
                  onClick={() => {
                    setTaskForm(taskToForm(task));
                    setEditing({ id: task.id, revision: task.task_revision });
                    setError("");
                  }}
                >
                  {t("common.edit")}
                </Button>
                <Button
                  type="button"
                  variant="light"
                  color="red"
                  data-testid={`monitoring-delete-${task.id}`}
                  disabled={deleteTask.isPending || runTask.isPending}
                  onClick={() => setPendingDeleteId(task.id)}
                >
                  {t("common.delete")}
                </Button>
              </div>
            ))}
          </div>
        </>
      )}
      {taskForm && (
        // This panel lives inside the entity form, so task actions must not submit a nested form.
        <div data-testid="monitoring-form" className="space-y-3 rounded border border-[var(--tc-border)] p-3">
          <MonitoringTaskFields taskForm={taskForm} updateForm={updateForm} />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="default"
              disabled={saveTask.isPending}
              onClick={() => {
                setTaskForm(null);
                setEditing(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              data-testid="monitoring-save"
              disabled={saveTask.isPending}
              onClick={() =>
                saveTask.mutate({
                  taskId: editing?.id,
                  payload: {
                    target_type: taskForm.target_type,
                    target_value: taskForm.target_value,
                    condition_type: taskForm.condition_type,
                    condition_value: needsConditionValue ? taskForm.condition_value || null : null,
                    action_type: taskForm.action_type,
                    action_value: ["disable_flow", "do_nothing"].includes(taskForm.action_type)
                      ? null
                      : taskForm.action_value || null,
                    alternative_urls: taskForm.alternative_urls,
                    scan_page: taskForm.scan_page ? 1 : 0,
                    interval_minutes: Number(taskForm.interval_minutes),
                    state: taskForm.state,
                    ...(editing?.revision ? { task_revision: editing.revision } : {}),
                  },
                })
              }
            >
              {saveTask.isPending
                ? t("flowMonitoring.savingTask")
                : editing
                  ? t("flowMonitoring.saveTask")
                  : t("flowMonitoring.createTask")}
            </Button>
          </div>
        </div>
      )}
      <section
        data-testid="monitoring-history"
        aria-label={t("flowMonitoring.historyAria")}
        className="space-y-3 border-t border-[var(--tc-border)] pt-3"
      >
        <h3 className="text-sm font-medium">{t("flowMonitoring.historyAria")}</h3>
        {history.isFetching ? (
          <p role="status" className="text-sm">
            {t("flowMonitoring.loadingHistory")}
          </p>
        ) : history.isError ? (
          <div className="space-y-2 text-sm">
            <p role="alert" className="text-[var(--tc-danger)]">
              {message(history.error)}
            </p>
            <Button type="button" variant="default" onClick={() => void history.refetch()}>
              {t("flowMonitoring.retryHistory")}
            </Button>
          </div>
        ) : events.length === 0 ? (
          <p className="text-sm text-[var(--tc-muted)]">{t("flowMonitoring.noRuns")}</p>
        ) : (
          <TcDataTable
            rows={events}
            getKey={(event) => event.id}
            emptyText={t("flowMonitoring.noRuns")}
            columns={[
              {
                accessor: "started_at",
                title: t("flowMonitoring.colTime"),
                render: (event) => (
                  <>
                    {formatTime(event.started_at)}
                    {!event.completed_at && <div>{t("flowMonitoring.inProgress")}</div>}
                  </>
                ),
              },
              {
                accessor: "task_id",
                title: t("flowMonitoring.colTaskSource"),
                render: (event) => `#${event.task_id} · ${event.source}`,
              },
              {
                accessor: "condition_outcome",
                title: t("flowMonitoring.colCondition"),
                render: (event) => (
                  <>
                    {event.condition_outcome}
                    {event.cause && <div>{event.cause}</div>}
                  </>
                ),
              },
              {
                accessor: "action_state",
                title: t("flowMonitoring.colAction"),
                render: (event) => (
                  <>
                    {event.action_state}
                    {event.action_reason && <div>{event.action_reason}</div>}
                  </>
                ),
              },
            ]}
          />
        )}
        <div className="flex items-center justify-between gap-2 text-xs">
          <Button
            type="button"
            variant="default"
            aria-label={t("flowMonitoring.prevAria")}
            disabled={offset === 0 || history.isFetching}
            onClick={() => setOffset((current) => Math.max(0, current - HISTORY_LIMIT))}
          >
            {t("flowMonitoring.prev")}
          </Button>
          <span>
            {t("flowMonitoring.pageInfo", {
              page: Math.floor(offset / HISTORY_LIMIT) + 1,
              total,
              perPage: HISTORY_LIMIT,
            })}
          </span>
          <Button
            type="button"
            variant="default"
            aria-label={t("flowMonitoring.nextAria")}
            disabled={history.isFetching || history.isError || offset + HISTORY_LIMIT >= total}
            onClick={() => setOffset((current) => current + HISTORY_LIMIT)}
          >
            {t("flowMonitoring.next")}
          </Button>
        </div>
      </section>
      <ConfirmDialog
        open={pendingDeleteId !== null}
        title={t("flowMonitoring.deleteTitle")}
        message={pendingDeleteId !== null ? t("flowMonitoring.deleteConfirm", { id: pendingDeleteId }) : ""}
        confirmLabel={t("common.delete")}
        tone="danger"
        busy={deleteTask.isPending}
        onCancel={() => setPendingDeleteId(null)}
        onConfirm={() => {
          if (pendingDeleteId === null) return;
          const id = pendingDeleteId;
          setPendingDeleteId(null);
          deleteTask.mutate(id);
        }}
      />
      <ConfirmDialog
        open={pendingRun !== null}
        title={t("flowMonitoring.runTitle")}
        message={
          pendingRun
            ? t("flowMonitoring.runConfirm", {
                id: pendingRun.id,
                target:
                  pendingRun.target_type === "url"
                    ? pendingRun.target_value
                    : t("flowMonitoring.offerTarget", { id: pendingRun.target_value }),
                condition: `${monitoringConditionLabel(pendingRun.condition_type, flowLabel)}${
                  pendingRun.condition_value ? ` "${pendingRun.condition_value}"` : ""
                }`,
                action: monitoringActionLabel(pendingRun.action_type, flowLabel),
              })
            : ""
        }
        confirmLabel={t("flowMonitoring.runNow")}
        tone="danger"
        busy={runTask.isPending}
        onCancel={() => setPendingRun(null)}
        onConfirm={() => {
          if (!pendingRun) return;
          const task = pendingRun;
          setPendingRun(null);
          runTask.mutate(task);
        }}
      />
    </div>
  );
}
