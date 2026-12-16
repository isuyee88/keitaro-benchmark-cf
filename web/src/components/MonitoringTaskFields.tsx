import { useTranslation } from "react-i18next";
import type { MonitoringTaskForm } from "../lib/monitoring-task-form";
import {
  monitoringActionOptions,
  monitoringConditionOptions,
  type FlowEnumResolver,
} from "../../../shared/flow-display-labels";

export default function MonitoringTaskFields({
  taskForm,
  updateForm,
}: {
  taskForm: MonitoringTaskForm;
  updateForm: (patch: Partial<MonitoringTaskForm>) => void;
}) {
  const { t } = useTranslation();
  const tr: FlowEnumResolver = (key, defaultValue, values) => t(key, defaultValue, values ?? {});
  const needsConditionValue = ["contains", "not_contains"].includes(taskForm.condition_type);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block space-y-1 text-sm">
        <span>{tr("monitoringTask.targetType", "Target type")}</span>
        <select
          aria-label={tr("monitoringTask.targetTypeAria", "Target type")}
          className="tc-select w-full"
          value={taskForm.target_type}
          onChange={(event) => updateForm({ target_type: event.target.value })}
        >
          <option value="url">URL</option>
          <option value="offer">Offer</option>
        </select>
      </label>
      <label className="block space-y-1 text-sm">
        <span>{tr("monitoringTask.target", "Target")}</span>
        <input
          aria-label={tr("monitoringTask.targetAria", "Target")}
          className="tc-input w-full"
          value={taskForm.target_value}
          placeholder={
            taskForm.target_type === "url"
              ? tr("monitoringTask.targetPlaceholderUrl", "https://example.com/lp")
              : tr("monitoringTask.targetPlaceholderOffer", "Offer ID")
          }
          onChange={(event) => updateForm({ target_value: event.target.value })}
        />
      </label>
      <label className="block space-y-1 text-sm">
        <span>{tr("monitoringTask.condition", "Condition")}</span>
        <select
          aria-label={tr("monitoringTask.conditionAria", "Condition")}
          className="tc-select w-full"
          value={taskForm.condition_type}
          onChange={(event) => updateForm({ condition_type: event.target.value })}
        >
          {monitoringConditionOptions(tr).map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {needsConditionValue && (
        <label className="block space-y-1 text-sm">
          <span>{tr("monitoringTask.conditionValue", "Condition value")}</span>
          <input
            aria-label={tr("monitoringTask.conditionValueAria", "Condition value")}
            className="tc-input w-full"
            value={taskForm.condition_value}
            onChange={(event) => updateForm({ condition_value: event.target.value })}
          />
        </label>
      )}
      {taskForm.condition_type === "av_detected" && (
        <p data-testid="monitoring-av-capability" className="text-sm text-[var(--tc-muted)] sm:col-span-2">
          {tr(
            "monitoringTask.avNotice",
            "A trusted antivirus provider is unavailable. Runs report unavailable (av-provider-unavailable); no antivirus scan is performed.",
          )}
        </p>
      )}
      <label className="block space-y-1 text-sm">
        <span>{tr("monitoringTask.action", "Action")}</span>
        <select
          aria-label={tr("monitoringTask.actionAria", "Action")}
          className="tc-select w-full"
          value={taskForm.action_type}
          onChange={(event) => updateForm({ action_type: event.target.value })}
        >
          {monitoringActionOptions(tr).map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {!["disable_flow", "do_nothing"].includes(taskForm.action_type) && (
        <label className="block space-y-1 text-sm">
          <span>{tr("monitoringTask.actionValue", "Action value")}</span>
          <input
            aria-label={tr("monitoringTask.actionValueAria", "Action value")}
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
        <span>{tr("monitoringTask.alternatives", "Alternative URLs")}</span>
        <textarea
          aria-label={tr("monitoringTask.alternativesAria", "Alternative URLs")}
          rows={3}
          className="tc-input h-auto w-full py-2"
          value={taskForm.alternative_urls}
          placeholder={tr("monitoringTask.alternativesPlaceholder", "One replacement URL per line")}
          onChange={(event) => updateForm({ alternative_urls: event.target.value })}
        />
      </label>
      {taskForm.condition_type === "av_detected" && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            aria-label={tr("monitoringTask.scanPageAria", "Scan page")}
            checked={taskForm.scan_page}
            onChange={(event) => updateForm({ scan_page: event.target.checked })}
          />
          {tr("monitoringTask.scanPageLabel", "Scan page content with the antivirus provider")}
        </label>
      )}
      <label className="block space-y-1 text-sm">
        <span>{tr("monitoringTask.interval", "Interval (minutes)")}</span>
        <input
          aria-label={tr("monitoringTask.intervalAria", "Interval minutes")}
          type="number"
          min={1}
          max={1440}
          className="tc-input w-full"
          value={taskForm.interval_minutes}
          onChange={(event) => updateForm({ interval_minutes: event.target.value })}
        />
      </label>
      <label className="block space-y-1 text-sm">
        <span>{tr("monitoringTask.state", "State")}</span>
        <select
          aria-label={tr("monitoringTask.stateAria", "Task state")}
          className="tc-select w-full"
          value={taskForm.state}
          onChange={(event) => updateForm({ state: event.target.value })}
        >
          <option value="active">{tr("monitoringTask.state.active", "Active")}</option>
          <option value="paused">{tr("monitoringTask.state.paused", "Paused")}</option>
        </select>
      </label>
    </div>
  );
}
