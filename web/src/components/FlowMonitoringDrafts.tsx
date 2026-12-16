/**
 * @module web/src/components/FlowMonitoringDrafts
 * Flow 创建/编辑流程中的监控任务草稿列表组件。
 */
import { Button } from "@mantine/core";
import MonitoringTaskFields from "./MonitoringTaskFields";
import { EMPTY_TASK_FORM, monitoringTaskFormError, type MonitoringTaskForm } from "../lib/monitoring-task-form";

/** 单条未提交的监控任务草稿。 */
export interface MonitoringDraft {
  key: string;
  form: MonitoringTaskForm;
}

/** 渲染 Flow 监控任务草稿编辑器，支持增删与校验提示。 */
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
      <Button
        type="button"
        size="xs"
        variant="default"
        disabled={tasks.length >= 50}
        onClick={() => onChange([...tasks, { key: crypto.randomUUID(), form: { ...EMPTY_TASK_FORM } }])}
      >
        Add task
      </Button>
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
              <Button
                type="button"
                size="xs"
                variant="light"
                color="red"
                aria-label={`Remove task ${index + 1}`}
                onClick={() => onChange(tasks.filter((current) => current.key !== task.key))}
              >
                Remove task
              </Button>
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
