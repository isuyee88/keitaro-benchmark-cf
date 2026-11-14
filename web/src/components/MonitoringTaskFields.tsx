import type { MonitoringTaskForm } from "../lib/monitoring-task-form";
import { MONITORING_ACTION_LABELS, MONITORING_CONDITION_LABELS } from "../../../shared/flow-display-labels";

export default function MonitoringTaskFields({
  taskForm,
  updateForm,
}: {
  taskForm: MonitoringTaskForm;
  updateForm: (patch: Partial<MonitoringTaskForm>) => void;
}) {
  const needsConditionValue = ["contains", "not_contains"].includes(taskForm.condition_type);
  return (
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
          {Object.entries(MONITORING_CONDITION_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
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
          A trusted antivirus provider is unavailable. Runs report unavailable (av-provider-unavailable); no antivirus
          scan is performed.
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
          {Object.entries(MONITORING_ACTION_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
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
  );
}
