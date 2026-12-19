import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, NumberInput, Switch, Table, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import ConfirmDialog from "../../components/ConfirmDialog";
import StackedSelect from "../../components/StackedSelect";
import { apiFetch } from "../../lib/api";
import { safeErrorMessage } from "../../lib/safe-error";
import {
  ALARM_SCOPE_ALL,
  ALARM_SCOPE_TYPES,
  alarmRuleTogglePayload,
  alarmMetricLabel,
  alarmScopeLabel,
  alarmThresholdText,
  validateAlarmRuleDraft,
  type AlarmRuleFormResolver,
  type AlarmScopeType,
} from "../../lib/alarm-rule-form";
import { ChannelCooldownField, ScopeTargetSelect } from "./AlarmRuleTargetFields";

export interface AlarmRuleDto {
  id: string;
  metric: "roi" | "conversionDrop" | "capHit";
  channel: "feishu" | "console";
  roiBelow?: number;
  conversionDropRate?: number;
  capRatio?: number;
  cooldownMs: number;
  scopeType?: "account" | "campaign" | "offer";
  campaignId?: string;
  offerId?: string;
  enabled?: boolean;
}

function trOf(t: TFunction): AlarmRuleFormResolver {
  return (key, fallback, values) => t(key, fallback, values ?? {});
}

/** 新建规则草稿状态 + 同源校验（拆出 hook 以保持 RuleCreateForm 函数体 ≤80 行）。 */
function useAlarmRuleDraft() {
  const { t } = useTranslation();
  const [id, setId] = useState("roi-loss");
  const [metric, setMetric] = useState<AlarmRuleDto["metric"]>("roi");
  const [channel, setChannel] = useState<AlarmRuleDto["channel"]>("feishu");
  const [scopeType, setScopeType] = useState<AlarmScopeType>("account");
  const [campaignTarget, setCampaignTarget] = useState(ALARM_SCOPE_ALL);
  const [offerTarget, setOfferTarget] = useState(ALARM_SCOPE_ALL);
  const [threshold, setThreshold] = useState("0");
  const [cooldownMin, setCooldownMin] = useState("60");
  const [enabled, setEnabled] = useState(true);
  const scopeTarget = scopeType === "campaign" ? campaignTarget : scopeType === "offer" ? offerTarget : "";
  // #1547/#1185：与后端告警规则 schema 同源（阈值/冷却/作用域/capHit×campaign）；校验不通过时 Save 禁用并就地显示原因。
  const validation = validateAlarmRuleDraft(
    { id, metric, channel, threshold, cooldownMin, scopeType, scopeTarget, enabled },
    trOf(t),
  );
  const handleMetricChange = (next: AlarmRuleDto["metric"]) => {
    setMetric(next);
    setThreshold(next === "roi" ? "0" : next === "conversionDrop" ? "0.5" : "0.95");
  };
  return {
    id,
    setId,
    metric,
    channel,
    setChannel,
    scopeType,
    setScopeType,
    setCampaignTarget,
    setOfferTarget,
    scopeTarget,
    threshold,
    setThreshold,
    cooldownMin,
    setCooldownMin,
    enabled,
    setEnabled,
    validation,
    handleMetricChange,
  };
}

type AlarmRuleDraftState = ReturnType<typeof useAlarmRuleDraft>;

function RuleTargetFields({ draft }: { draft: AlarmRuleDraftState }) {
  const { t } = useTranslation();
  return (
    <>
      <TextInput
        label={t("settings.alarms.ruleId", { defaultValue: "Rule ID" })}
        size="xs"
        data-testid="alarm-rule-id"
        className="font-mono"
        value={draft.id}
        onChange={(e) => draft.setId(e.currentTarget.value)}
        error={draft.validation.errors.id}
      />
      <StackedSelect
        label={t("settings.alarms.metric", { defaultValue: "Metric" })}
        size="xs"
        data-testid="alarm-rule-metric"
        allowDeselect={false}
        data={(["roi", "conversionDrop", "capHit"] as const).map((k) => ({
          value: k,
          label: alarmMetricLabel(trOf(t), k),
        }))}
        value={draft.metric}
        onChange={(v) => draft.handleMetricChange((v as AlarmRuleDto["metric"]) ?? "roi")}
      />
      <StackedSelect
        label={t("settings.alarms.scope", { defaultValue: "Scope" })}
        size="xs"
        data-testid="alarm-rule-scope"
        allowDeselect={false}
        error={draft.validation.errors.scope ?? undefined}
        data={ALARM_SCOPE_TYPES.map((k) => ({
          value: k,
          label: t(`settings.alarms.scope.${k}`, { defaultValue: k }),
        }))}
        value={draft.scopeType}
        onChange={(v) => draft.setScopeType((v as AlarmScopeType) ?? "account")}
      />
      {draft.scopeType !== "account" && (
        <ScopeTargetSelect
          scopeType={draft.scopeType}
          value={draft.scopeTarget}
          onChange={(v) => (draft.scopeType === "campaign" ? draft.setCampaignTarget(v) : draft.setOfferTarget(v))}
        />
      )}
    </>
  );
}

function RuleCreateForm({
  busy,
  onCreate,
}: {
  busy: boolean;
  onCreate: (id: string, payload: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const draft = useAlarmRuleDraft();
  return (
    <div className="grid grid-cols-1 gap-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 sm:grid-cols-2 lg:grid-cols-4">
      <RuleTargetFields draft={draft} />
      <NumberInput
        label={t("settings.alarms.threshold", { defaultValue: "Threshold" })}
        description={
          draft.metric === "roi"
            ? t("settings.alarms.thresholdRoiHint", { defaultValue: "Ratio, e.g. 0 = break-even, -0.2 = -20%" })
            : undefined
        }
        size="xs"
        data-testid="alarm-rule-threshold"
        value={draft.threshold === "" ? undefined : Number(draft.threshold)}
        onChange={(v) => draft.setThreshold(v == null ? "" : String(v))}
        error={draft.validation.errors.threshold}
      />
      <ChannelCooldownField
        channel={draft.channel}
        cooldownMin={draft.cooldownMin}
        cooldownError={draft.validation.errors.cooldown ?? undefined}
        onChannel={draft.setChannel}
        onCooldown={draft.setCooldownMin}
      />
      <div className="flex items-end">
        <Switch
          label={t("settings.alarms.enabled", { defaultValue: "Enabled" })}
          size="xs"
          data-testid="alarm-rule-enabled"
          checked={draft.enabled}
          onChange={(e) => draft.setEnabled(e.currentTarget.checked)}
        />
      </div>
      <div className="flex items-end">
        <Button
          fullWidth
          disabled={busy || !draft.validation.ok}
          onClick={() => draft.validation.payload && onCreate(draft.id.trim(), draft.validation.payload)}
          data-testid="alarm-rule-save"
        >
          {t("settings.alarms.saveRule", { defaultValue: "Save Rule" })}
        </Button>
      </div>
    </div>
  );
}

function AlarmRuleRow({
  rule: r,
  busy,
  onRequestDelete,
  onToggleEnabled,
}: {
  rule: AlarmRuleDto;
  busy: boolean;
  onRequestDelete: (id: string) => void;
  onToggleEnabled: (rule: AlarmRuleDto, enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Table.Tr>
      <Table.Td w={60}>
        <Switch
          size="xs"
          checked={r.enabled !== false}
          disabled={busy}
          aria-label={t("settings.alarms.toggleAria", { id: r.id, defaultValue: `Enable alarm rule ${r.id}` })}
          onChange={(e) => onToggleEnabled(r, e.currentTarget.checked)}
          data-testid={`alarm-rule-enabled-${r.id}`}
        />
      </Table.Td>
      <Table.Td>
        <strong className="font-mono">{r.id}</strong> · {alarmScopeLabel(trOf(t), r)} ·{" "}
        {alarmMetricLabel(trOf(t), r.metric)} ({alarmThresholdText(trOf(t), r)}) ·{" "}
        {t(`settings.alarms.channel.${r.channel}`, { defaultValue: r.channel })} ·{" "}
        {t("settings.alarms.cooldownSuffix", {
          minutes: Math.round(r.cooldownMs / 60_000),
          defaultValue: `${Math.round(r.cooldownMs / 60_000)}m cooldown`,
        })}
      </Table.Td>
      <Table.Td w={90} style={{ textAlign: "right" }}>
        <Button
          size="xs"
          variant="default"
          disabled={busy}
          onClick={() => onRequestDelete(r.id)}
          data-testid={`alarm-rule-delete-${r.id}`}
        >
          {t("common.delete", { defaultValue: "Delete" })}
        </Button>
      </Table.Td>
    </Table.Tr>
  );
}

function AlarmRulesList({
  rules,
  isLoading,
  isError,
  errorMessage,
  busy,
  onRetry,
  onRequestDelete,
  onToggleEnabled,
}: {
  rules: AlarmRuleDto[];
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  busy: boolean;
  onRetry: () => void;
  onRequestDelete: (id: string) => void;
  onToggleEnabled: (rule: AlarmRuleDto, enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  if (isLoading)
    return (
      <p className="text-xs text-[var(--tc-muted)]">
        {t("settings.alarms.loading", { defaultValue: "Loading alarm rules…" })}
      </p>
    );
  if (isError) {
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-[var(--tc-neg)]">
        <span>
          {t("settings.alarms.loadFailed", {
            message: errorMessage ?? "",
            defaultValue: `Failed to load alarm rules: ${errorMessage}`,
          })}
        </span>
        <Button size="xs" variant="default" onClick={onRetry}>
          {t("common.retry", { defaultValue: "Retry" })}
        </Button>
      </div>
    );
  }
  if (rules.length === 0)
    return (
      <p className="text-xs text-[var(--tc-muted)]">
        {t("settings.alarms.empty", { defaultValue: "No alarm rules configured." })}
      </p>
    );
  return (
    <div className="overflow-x-auto">
      <Table striped horizontalSpacing="sm" verticalSpacing="xs" withTableBorder>
        <Table.Tbody>
          {rules.map((r) => (
            <AlarmRuleRow
              key={r.id}
              rule={r}
              busy={busy}
              onRequestDelete={onRequestDelete}
              onToggleEnabled={onToggleEnabled}
            />
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

function useAlarmRulesState() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["alarm-rules"],
    queryFn: () => apiFetch<{ ok: true; rules: AlarmRuleDto[] }>("/api/admin/alarm-rules"),
  });
  const save = useMutation<unknown, Error, { id: string; payload: Record<string, unknown> }>({
    mutationFn: ({ id, payload }) =>
      apiFetch(`/api/admin/alarm-rules/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      setError(null);
      setNotice(t("settings.alarms.saved", { defaultValue: "Alarm rule saved." }));
      void qc.invalidateQueries({ queryKey: ["alarm-rules"] });
    },
    onError: (e) => {
      setNotice(null);
      setError(safeErrorMessage(e, t("settings.alarms.saveFailed", { defaultValue: "Failed to save alarm rule." })));
    },
  });
  const remove = useMutation<unknown, Error, string>({
    mutationFn: (id) => apiFetch(`/api/admin/alarm-rules/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      setError(null);
      setNotice(t("settings.alarms.deleted", { defaultValue: "Alarm rule deleted." }));
      setPendingDeleteId(null);
      void qc.invalidateQueries({ queryKey: ["alarm-rules"] });
    },
    onError: (e) => {
      setPendingDeleteId(null);
      setNotice(null);
      setError(
        safeErrorMessage(e, t("settings.alarms.deleteFailed", { defaultValue: "Failed to delete alarm rule." })),
      );
    },
  });
  return { error, notice, pendingDeleteId, setPendingDeleteId, query, save, remove };
}

export default function AlarmRulesSection() {
  const { t } = useTranslation();
  const { error, notice, pendingDeleteId, setPendingDeleteId, query, save, remove } = useAlarmRulesState();
  const busy = save.isPending || remove.isPending;

  return (
    <section className="mb-6 space-y-3 rounded border border-[var(--tc-border)] p-4" data-testid="alarm-rules-section">
      <div>
        <h2 className="text-sm font-semibold text-[var(--tc-text-strong)]">
          {t("settings.alarms.title", { defaultValue: "Metric Alarm Rules (Feishu / Console)" })}
        </h2>
        <p className="text-xs text-[var(--tc-text-muted)]">
          {t("settings.alarms.description", {
            defaultValue:
              "Evaluated every 5 minutes by Cron. Seeded rules start disabled; enable them to receive alerts. Fired alarms appear in the Notification Center and push to Feishu when FEISHU_WEBHOOK_URL is configured.",
          })}
        </p>
      </div>
      <RuleCreateForm busy={busy} onCreate={(id, payload) => save.mutate({ id, payload })} />
      {notice && (
        <p role="status" data-testid="alarm-rule-notice" className="text-xs text-[var(--tc-pos)]">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      <AlarmRulesList
        rules={query.data?.rules ?? []}
        isLoading={query.isLoading}
        isError={query.isError}
        errorMessage={query.error ? (query.error as Error).message : undefined}
        busy={busy}
        onRetry={() => void query.refetch()}
        onRequestDelete={setPendingDeleteId}
        onToggleEnabled={(rule, enabled) =>
          save.mutate({ id: rule.id, payload: alarmRuleTogglePayload(rule, enabled) })
        }
      />
      <ConfirmDialog
        open={pendingDeleteId !== null}
        title={t("settings.alarms.deleteTitle", { defaultValue: "Delete alarm rule" })}
        message={
          pendingDeleteId
            ? t("settings.alarms.deleteConfirm", {
                id: pendingDeleteId,
                defaultValue: `Delete alarm rule "${pendingDeleteId}"?`,
              })
            : ""
        }
        confirmLabel={t("common.delete", { defaultValue: "Delete" })}
        tone="danger"
        busy={remove.isPending}
        onCancel={() => setPendingDeleteId(null)}
        onConfirm={() => {
          if (pendingDeleteId) remove.mutate(pendingDeleteId);
        }}
      />
    </section>
  );
}
