import MonitoringTaskFields from "./MonitoringTaskFields";
import { EMPTY_TASK_FORM, monitoringTaskFormError, type MonitoringTaskForm } from "../lib/monitoring-task-form";

export interface MonitoringDraft {
  key: string;
  form: MonitoringTaskForm;
}

export default function FlowMonitoringDrafts({
  tasks,
  onChange,
  validate,
}: {
  tasks: MonitoringDraft[];
  onChange: (tasks: MonitoringDraft[]) => void;
  validate: boolean;
}) {
  return (
    <div className="space-y-4" data-testid="flow-monitoring-drafts">
      <button
        type="button"
        className="tc-btn"
        disabled={tasks.length >= 50}
        onClick={() => onChange([...tasks, { key: crypto.randomUUID(), form: { ...EMPTY_TASK_FORM } }])}
      >
        Add task
      </button>
      {tasks.length === 0 && <p className="text-sm text-[var(--tc-muted)]">No monitoring tasks added yet.</p>}
      {tasks.map((task, index) => {
        const error = validate ? monitoringTaskFormError(task.form) : "";
        return (
          <fieldset
            key={task.key}
            data-testid={`monitoring-draft-${index}`}
            className="space-y-3 rounded border border-[var(--tc-border)] p-3"
          >
            <legend className="px-1 text-sm font-medium">Task {index + 1}</legend>
            <MonitoringTaskFields
              taskForm={task.form}
              updateForm={(patch) =>
                onChange(
                  tasks.map((current) =>
                    current.key === task.key ? { ...current, form: { ...current.form, ...patch } } : current,
                  ),
                )
              }
            />
            {error && (
              <p role="alert" className="text-sm text-[var(--tc-danger)]">
                {error}
              </p>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                className="tc-btn text-[var(--tc-danger)]"
                aria-label={`Remove task ${index + 1}`}
                onClick={() => onChange(tasks.filter((current) => current.key !== task.key))}
              >
                Remove task
              </button>
            </div>
          </fieldset>
        );
      })}
      {tasks.length >= 50 && (
        <p className="text-sm text-[var(--tc-muted)]">A Flow can be created with up to 50 tasks.</p>
      )}
      <p className="text-xs text-[var(--tc-muted)]">Tasks are saved together with this Flow when you apply.</p>
    </div>
  );
}
