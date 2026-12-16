/**
 * @module web/src/components/MonitoringTaskFields
 * 监控任务表单字段组（目标类型/目标/条件/动作/备选 URL/扫描/间隔/状态）。
 */
import { Checkbox, NativeSelect, Textarea, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { MonitoringTaskForm } from "../lib/monitoring-task-form";
import {
  monitoringActionOptions,
  monitoringConditionOptions,
  type FlowEnumResolver,
} from "../../../shared/flow-display-labels";

/** 监控任务编辑/新建表单字段组。 */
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
      <NativeSelect
        size="sm"
        label={tr("monitoringTask.targetType", "Target type")}
        aria-label={tr("monitoringTask.targetTypeAria", "Target type")}
        value={taskForm.target_type}
        onChange={(event) => updateForm({ target_type: event.currentTarget.value })}
        data={[
          { value: "url", label: "URL" },
          { value: "offer", label: "Offer" },
        ]}
      />
      <TextInput
        size="sm"
        label={tr("monitoringTask.target", "Target")}
        aria-label={tr("monitoringTask.targetAria", "Target")}
        value={taskForm.target_value}
        placeholder={
          taskForm.target_type === "url"
            ? tr("monitoringTask.targetPlaceholderUrl", "https://example.com/lp")
            : tr("monitoringTask.targetPlaceholderOffer", "Offer ID")
        }
        onChange={(event) => updateForm({ target_value: event.currentTarget.value })}
      />
      <NativeSelect
        size="sm"
        label={tr("monitoringTask.condition", "Condition")}
        aria-label={tr("monitoringTask.conditionAria", "Condition")}
        value={taskForm.condition_type}
        onChange={(event) => updateForm({ condition_type: event.currentTarget.value })}
        data={monitoringConditionOptions(tr)}
      />
      {needsConditionValue && (
        <TextInput
          size="sm"
          label={tr("monitoringTask.conditionValue", "Condition value")}
          aria-label={tr("monitoringTask.conditionValueAria", "Condition value")}
          value={taskForm.condition_value}
          onChange={(event) => updateForm({ condition_value: event.currentTarget.value })}
        />
      )}
      {taskForm.condition_type === "av_detected" && (
        <p data-testid="monitoring-av-capability" className="text-sm text-[var(--tc-muted)] sm:col-span-2">
          {tr(
            "monitoringTask.avNotice",
            "A trusted antivirus provider is unavailable. Runs report unavailable (av-provider-unavailable); no antivirus scan is performed.",
          )}
        </p>
      )}
      <NativeSelect
        size="sm"
        label={tr("monitoringTask.action", "Action")}
        aria-label={tr("monitoringTask.actionAria", "Action")}
        value={taskForm.action_type}
        onChange={(event) => updateForm({ action_type: event.currentTarget.value })}
        data={monitoringActionOptions(tr)}
      />
      {!["disable_flow", "do_nothing"].includes(taskForm.action_type) && (
        <TextInput
          size="sm"
          label={tr("monitoringTask.actionValue", "Action value")}
          aria-label={tr("monitoringTask.actionValueAria", "Action value")}
          value={taskForm.action_value}
          placeholder={
            taskForm.action_type === "grab_from_page"
              ? "https://rotator.example/current"
              : taskForm.action_type === "webhook"
                ? "https://hook.example/n"
                : "https://backup.example/lp"
          }
          onChange={(event) => updateForm({ action_value: event.currentTarget.value })}
        />
      )}
      <Textarea
        size="sm"
        className="sm:col-span-2"
        label={tr("monitoringTask.alternatives", "Alternative URLs")}
        aria-label={tr("monitoringTask.alternativesAria", "Alternative URLs")}
        minRows={3}
        autosize
        value={taskForm.alternative_urls}
        placeholder={tr("monitoringTask.alternativesPlaceholder", "One replacement URL per line")}
        onChange={(event) => updateForm({ alternative_urls: event.currentTarget.value })}
      />
      {taskForm.condition_type === "av_detected" && (
        <Checkbox
          size="sm"
          label={tr("monitoringTask.scanPageLabel", "Scan page content with the antivirus provider")}
          aria-label={tr("monitoringTask.scanPageAria", "Scan page")}
          checked={taskForm.scan_page}
          onChange={(event) => updateForm({ scan_page: event.currentTarget.checked })}
        />
      )}
      <TextInput
        size="sm"
        label={tr("monitoringTask.interval", "Interval (minutes)")}
        aria-label={tr("monitoringTask.intervalAria", "Interval minutes")}
        type="number"
        min={1}
        max={1440}
        value={taskForm.interval_minutes}
        onChange={(event) => updateForm({ interval_minutes: event.currentTarget.value })}
      />
      <NativeSelect
        size="sm"
        label={tr("monitoringTask.state", "State")}
        aria-label={tr("monitoringTask.stateAria", "Task state")}
        value={taskForm.state}
        onChange={(event) => updateForm({ state: event.currentTarget.value })}
        data={[
          { value: "active", label: tr("monitoringTask.state.active", "Active") },
          { value: "paused", label: tr("monitoringTask.state.paused", "Paused") },
        ]}
      />
    </div>
  );
}
