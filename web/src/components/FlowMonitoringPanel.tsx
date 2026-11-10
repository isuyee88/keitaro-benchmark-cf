import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";

interface MonitoringTask {
  id: number;
  target_type: string;
  target_value: string;
  condition_type: string;
  condition_value: string | null;
  action_type: string;
  action_value: string | null;
  alternative_urls?: string;
  scan_page?: number;
  interval_minutes: number;
  state: string;
  task_revision?: string;
  last_run_at: string | null;
  last_result: string | null;
}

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

const EMPTY_TASK_FORM = {
  target_type: "url",
  target_value: "",
  condition_type: "not_respond",
  condition_value: "",
  action_type: "disable_flow",
  action_value: "",
  alternative_urls: "",
  scan_page: false,
  interval_minutes: "15",
  state: "active",
};
type TaskForm = typeof EMPTY_TASK_FORM;
const taskToForm = (task: MonitoringTask): TaskForm => ({
  target_type: task.target_type,
  target_value: task.target_value,
  condition_type: task.condition_type,
  condition_value: task.condition_value ?? "",
  action_type: task.action_type,
  action_value: task.action_value ?? "",
  alternative_urls: task.alternative_urls ?? "",
  scan_page: task.scan_page === 1,
  interval_minutes: String(task.interval_minutes),
  state: task.state,
});
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const formatTime = (value: string) => value.slice(0, 19).replace("T", " ") + " UTC";
const HISTORY_LIMIT = 20;

export default function FlowMonitoringPanel({
  flowId,
  active,
  flowChanged,
  onFlowChanged,
  onReloadFlow,
}: {
  flowId: string;
  active: boolean;
  flowChanged: boolean;
  onFlowChanged: () => void;
  onReloadFlow: () => Promise<void>;
}) {
  const client = useQueryClient();
  const [taskForm, setTaskForm] = useState<TaskForm | null>(null);
  const [editing, setEditing] = useState<{ id: number; revision?: string } | null>(null);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<MonitoringRun | null>(null);
  const [offset, setOffset] = useState(0);
  const tasks = useQuery({
    queryKey: ["monitoring-tasks", flowId],
    queryFn: ({ signal }) =>
      apiFetch<{ tasks: MonitoringTask[] }>(`/api/admin/flows/${flowId}/monitoring-tasks`, { signal }),
    retry: false,
  });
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
          <p>
            Monitoring changed this Flow. Your unsaved draft has been kept. Reload the latest Flow before saving;
            reloading replaces the draft.
          </p>
          <button type="button" className="tc-btn" disabled={reloadFlow.isPending} onClick={() => reloadFlow.mutate()}>
            {reloadFlow.isPending ? "Reloading Flow…" : "Reload latest Flow"}
          </button>
        </div>
      )}
      {(runTask.isPending || feedback) && (
        <div
          role="status"
          data-testid="monitoring-run-feedback"
          className="space-y-1 rounded border border-[var(--tc-border)] p-3 text-sm"
        >
          {runTask.isPending ? (
            <p>Running monitoring task…</p>
          ) : (
            feedback && (
              <>
                <p>
                  Condition: {feedback.outcome}
                  {feedback.cause ? ` · ${feedback.cause}` : ""}
                </p>
                <p>
                  Action: {actionState}
                  {feedback.actionReason ? ` · ${feedback.actionReason}` : ""}
                </p>
                {feedback.recordingState === "unavailable" && (
                  <p>History recording is unavailable. The action result above still applies.</p>
                )}
              </>
            )
          )}
        </div>
      )}
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">Tasks</span>
        <button
          type="button"
          className="tc-btn"
          data-testid="monitoring-add"
          disabled={saveTask.isPending}
          onClick={() => {
            setTaskForm({ ...EMPTY_TASK_FORM });
            setEditing(null);
            setError("");
          }}
        >
          Add task
        </button>
      </div>
      {tasks.isPending ? (
        <p role="status" className="text-sm">
          Loading monitoring tasks…
        </p>
      ) : tasks.isError ? (
        <div className="space-y-2 text-sm">
          <p role="alert" className="text-[var(--tc-danger)]">
            {message(tasks.error)}
          </p>
          <button type="button" className="tc-btn" onClick={() => void tasks.refetch()}>
            Retry tasks
          </button>
        </div>
      ) : (
        <>
          {(tasks.data?.tasks ?? []).length === 0 && !taskForm && (
            <p className="text-sm text-[var(--tc-muted)]" data-testid="flow-monitoring-empty">
              There are no tasks for monitoring yet.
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
                  {task.target_type === "url" ? task.target_value : `Offer #${task.target_value}`}
                </span>
                <span className="text-[var(--tc-muted)]">
                  {task.condition_type}
                  {task.condition_value ? ` "${task.condition_value}"` : ""} → {task.action_type} · every{" "}
                  {task.interval_minutes}m
                </span>
                {task.state === "paused" && (
                  <span className="rounded bg-[var(--tc-border)] px-1.5 py-0.5 text-xs">Paused</span>
                )}
                <span className="ml-auto text-[var(--tc-muted)]" data-testid={`monitoring-result-${task.id}`}>
                  {task.last_run_at ? `${task.last_result ?? ""} · ${formatTime(task.last_run_at)}` : "never run"}
                </span>
                <button
                  type="button"
                  className="tc-btn"
                  data-testid={`monitoring-run-${task.id}`}
                  disabled={runTask.isPending || deleteTask.isPending}
                  onClick={() => runTask.mutate(task)}
                >
                  Run now
                </button>
                <button
                  type="button"
                  className="tc-btn"
                  data-testid={`monitoring-edit-${task.id}`}
                  disabled={saveTask.isPending}
                  onClick={() => {
                    setTaskForm(taskToForm(task));
                    setEditing({ id: task.id, revision: task.task_revision });
                    setError("");
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="tc-btn text-[var(--tc-danger)]"
                  data-testid={`monitoring-delete-${task.id}`}
                  disabled={deleteTask.isPending || runTask.isPending}
                  onClick={() => deleteTask.mutate(task.id)}
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {taskForm && (
        // This panel lives inside the entity form, so task actions must not submit a nested form.
        <div data-testid="monitoring-form" className="space-y-3 rounded border border-[var(--tc-border)] p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm">
              <span>Target type</span>
              <select
                aria-label="Target type"
                className="tc-select w-full"
                value={taskForm.target_type}
                onChange={(event) => updateForm({ target_type: event.target.value })}
              >
                <option value="url">URL</option>
                <option value="offer">Offer</option>
              </select>
            </label>
            <label className="block space-y-1 text-sm">
              <span>Target</span>
              <input
                aria-label="Target"
                className="tc-input w-full"
                value={taskForm.target_value}
                placeholder={taskForm.target_type === "url" ? "https://example.com/lp" : "Offer ID"}
                onChange={(event) => updateForm({ target_value: event.target.value })}
              />
            </label>
            <label className="block space-y-1 text-sm">
              <span>Condition</span>
              <select
                aria-label="Condition"
                className="tc-select w-full"
                value={taskForm.condition_type}
                onChange={(event) => updateForm({ condition_type: event.target.value })}
              >
                <option value="not_respond">Does not respond</option>
                <option value="url_is_down">URL is down (legacy)</option>
                <option value="contains">Contains</option>
                <option value="not_contains">Not contains</option>
                <option value="av_detected">Antivirus detected</option>
                <option value="always">Always</option>
              </select>
            </label>
            {needsConditionValue && (
              <label className="block space-y-1 text-sm">
                <span>Condition value</span>
                <input
                  aria-label="Condition value"
                  className="tc-input w-full"
                  value={taskForm.condition_value}
                  onChange={(event) => updateForm({ condition_value: event.target.value })}
                />
              </label>
            )}
            {taskForm.condition_type === "av_detected" && (
              <p data-testid="monitoring-av-capability" className="text-sm text-[var(--tc-muted)] sm:col-span-2">
                A trusted antivirus provider is unavailable. Runs report unavailable (av-provider-unavailable); no
                antivirus scan is performed.
              </p>
            )}
            <label className="block space-y-1 text-sm">
              <span>Action</span>
              <select
                aria-label="Action"
                className="tc-select w-full"
                value={taskForm.action_type}
                onChange={(event) => updateForm({ action_type: event.target.value })}
              >
                <option value="disable_flow">Disable flow</option>
                <option value="do_nothing">Do nothing</option>
                <option value="replace_direct_url">Replace to</option>
                <option value="grab_from_page">Grab from page</option>
                <option value="webhook">Webhook</option>
              </select>
            </label>
            {!["disable_flow", "do_nothing"].includes(taskForm.action_type) && (
              <label className="block space-y-1 text-sm">
                <span>Action value</span>
                <input
                  aria-label="Action value"
                  className="tc-input w-full"
                  value={taskForm.action_value}
                  placeholder={
                    taskForm.action_type === "grab_from_page"
                      ? "https://rotator.example/current"
                      : taskForm.action_type === "webhook"
                        ? "https://hook.example/n"
                        : "https://backup.example/lp"
                  }
                  onChange={(event) => updateForm({ action_value: event.target.value })}
                />
              </label>
            )}
            <label className="block space-y-1 text-sm sm:col-span-2">
              <span>Alternative URLs</span>
              <textarea
                aria-label="Alternative URLs"
                rows={3}
                className="tc-input h-auto w-full py-2"
                value={taskForm.alternative_urls}
                placeholder="One replacement URL per line"
                onChange={(event) => updateForm({ alternative_urls: event.target.value })}
              />
            </label>
            {taskForm.condition_type === "av_detected" && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label="Scan page"
                  checked={taskForm.scan_page}
                  onChange={(event) => updateForm({ scan_page: event.target.checked })}
                />
                Scan page content with the antivirus provider
              </label>
            )}
            <label className="block space-y-1 text-sm">
              <span>Interval (minutes)</span>
              <input
                aria-label="Interval minutes"
                type="number"
                min={1}
                max={1440}
                className="tc-input w-full"
                value={taskForm.interval_minutes}
                onChange={(event) => updateForm({ interval_minutes: event.target.value })}
              />
            </label>
            <label className="block space-y-1 text-sm">
              <span>State</span>
              <select
                aria-label="Task state"
                className="tc-select w-full"
                value={taskForm.state}
                onChange={(event) => updateForm({ state: event.target.value })}
              >
                <option value="active">Active</option>
                <option value="paused">Paused</option>
              </select>
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="tc-btn"
              disabled={saveTask.isPending}
              onClick={() => {
                setTaskForm(null);
                setEditing(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="tc-btn"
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
              {saveTask.isPending ? "Saving task…" : editing ? "Save task" : "Create task"}
            </button>
          </div>
        </div>
      )}
      <section
        data-testid="monitoring-history"
        aria-label="Run history"
        className="space-y-3 border-t border-[var(--tc-border)] pt-3"
      >
        <h3 className="text-sm font-medium">Run history</h3>
        {history.isFetching ? (
          <p role="status" className="text-sm">
            Loading monitoring history…
          </p>
        ) : history.isError ? (
          <div className="space-y-2 text-sm">
            <p role="alert" className="text-[var(--tc-danger)]">
              {message(history.error)}
            </p>
            <button type="button" className="tc-btn" onClick={() => void history.refetch()}>
              Retry history
            </button>
          </div>
        ) : events.length === 0 ? (
          <p className="text-sm text-[var(--tc-muted)]">No monitoring runs yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  <th className="p-2">Time (UTC)</th>
                  <th className="p-2">Task / source</th>
                  <th className="p-2">Condition</th>
                  <th className="p-2">Action</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr
                    key={event.id}
                    data-testid={`monitoring-event-${event.id}`}
                    className="border-t border-[var(--tc-border)]"
                  >
                    <td className="p-2 align-top">
                      {formatTime(event.started_at)}
                      {!event.completed_at && <div>In progress</div>}
                    </td>
                    <td className="p-2 align-top">
                      #{event.task_id} · {event.source}
                    </td>
                    <td className="p-2 align-top">
                      {event.condition_outcome}
                      {event.cause && <div>{event.cause}</div>}
                    </td>
                    <td className="p-2 align-top">
                      {event.action_state}
                      {event.action_reason && <div>{event.action_reason}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            className="tc-btn"
            aria-label="Previous history page"
            disabled={offset === 0 || history.isFetching}
            onClick={() => setOffset((current) => Math.max(0, current - HISTORY_LIMIT))}
          >
            Previous
          </button>
          <span>
            Page {Math.floor(offset / HISTORY_LIMIT) + 1} · {total} runs · {HISTORY_LIMIT} per page
          </span>
          <button
            type="button"
            className="tc-btn"
            aria-label="Next history page"
            disabled={history.isFetching || history.isError || offset + HISTORY_LIMIT >= total}
            onClick={() => setOffset((current) => current + HISTORY_LIMIT)}
          >
            Next
          </button>
        </div>
      </section>
    </div>
  );
}
