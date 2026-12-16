import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Group, NumberInput, Table, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import ConfirmDialog from "../../components/ConfirmDialog";
import StackedSelect from "../../components/StackedSelect";
import { apiFetch } from "../../lib/api";
import { validateAlarmRuleDraft } from "../../lib/alarm-rule-form";

export interface AlarmRuleDto {
  id: string;
  metric: "roi" | "conversionDrop" | "capHit";
  channel: "feishu" | "console";
  roiBelow?: number;
  conversionDropRate?: number;
  capRatio?: number;
  cooldownMs: number;
}

function metricLabel(t: TFunction, metric: AlarmRuleDto["metric"]) {
  return t(`settings.alarms.metric.${metric}`, {
    defaultValue: {
      roi: "ROI below threshold (%)",
      conversionDrop: "Conversion drop rate (0.05–1.0)",
      capHit: "Offer cap ratio (0.1–1.0)",
    }[metric],
  });
}

function ruleThresholdText(rule: AlarmRuleDto, t: TFunction): string {
  if (rule.metric === "roi")
    return t("settings.alarms.thresholdRoi", {
      value: rule.roiBelow ?? 0,
      defaultValue: `< ${rule.roiBelow ?? 0}%`,
    });
  if (rule.metric === "conversionDrop") {
    const value = Math.round((rule.conversionDropRate ?? 0.5) * 100);
    return t("settings.alarms.thresholdDrop", { value, defaultValue: `drop ≥ ${value}%` });
  }
  const value = Math.round((rule.capRatio ?? 1) * 100);
  return t("settings.alarms.thresholdCap", { value, defaultValue: `usage ≥ ${value}%` });
}

function ChannelCooldownField({
  channel,
  cooldownMin,
  cooldownError,
  onChannel,
  onCooldown,
}: {
  channel: AlarmRuleDto["channel"];
  cooldownMin: string;
  cooldownError?: string;
  onChannel: (v: AlarmRuleDto["channel"]) => void;
  onCooldown: (v: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Group gap="xs" align="flex-start" wrap="wrap">
      <StackedSelect
        label={t("settings.alarms.channel", { defaultValue: "Channel" })}
        size="xs"
        w={120}
        allowDeselect={false}
        data={[
          { value: "feishu", label: t("settings.alarms.channel.feishu", { defaultValue: "Feishu" }) },
          { value: "console", label: t("settings.alarms.channel.console", { defaultValue: "Console" }) },
        ]}
        value={channel}
        onChange={(v) => onChannel((v as AlarmRuleDto["channel"]) ?? "console")}
      />
      <NumberInput
        label={t("settings.alarms.cooldown", { defaultValue: "Cooldown (min)" })}
        size="xs"
        min={1}
        max={10080}
        w={110}
        value={cooldownMin === "" ? undefined : Number(cooldownMin)}
        onChange={(v) => onCooldown(v == null ? "" : String(v))}
        error={cooldownError}
      />
    </Group>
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
  const [id, setId] = useState("roi-loss");
  const [metric, setMetric] = useState<AlarmRuleDto["metric"]>("roi");
  const [channel, setChannel] = useState<AlarmRuleDto["channel"]>("feishu");
  const [threshold, setThreshold] = useState("0");
  const [cooldownMin, setCooldownMin] = useState("60");
  // #1547：与后端告警规则 schema 同源；校验不通过时 Save 禁用并就地显示原因。
  const validation = validateAlarmRuleDraft(
    { id, metric, channel, threshold, cooldownMin },
    (key, defaultValue, values) => t(key, defaultValue, values ?? {}),
  );

  const handleMetricChange = (next: AlarmRuleDto["metric"]) => {
    setMetric(next);
    setThreshold(next === "roi" ? "0" : next === "conversionDrop" ? "0.5" : "0.95");
  };

  return (
    <div className="grid grid-cols-1 gap-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 sm:grid-cols-2 lg:grid-cols-5">
      <TextInput
        label={t("settings.alarms.ruleId", { defaultValue: "Rule ID" })}
        size="xs"
        data-testid="alarm-rule-id"
        className="font-mono"
        value={id}
        onChange={(e) => setId(e.currentTarget.value)}
        error={validation.errors.id}
      />
      <StackedSelect
        label={t("settings.alarms.metric", { defaultValue: "Metric" })}
        size="xs"
        data-testid="alarm-rule-metric"
        allowDeselect={false}
        data={(["roi", "conversionDrop", "capHit"] as const).map((k) => ({ value: k, label: metricLabel(t, k) }))}
        value={metric}
        onChange={(v) => handleMetricChange((v as AlarmRuleDto["metric"]) ?? "roi")}
      />
      <NumberInput
        label={t("settings.alarms.threshold", { defaultValue: "Threshold" })}
        size="xs"
        data-testid="alarm-rule-threshold"
        value={threshold === "" ? undefined : Number(threshold)}
        onChange={(v) => setThreshold(v == null ? "" : String(v))}
        error={validation.errors.threshold}
      />
      <ChannelCooldownField
        channel={channel}
        cooldownMin={cooldownMin}
        cooldownError={validation.errors.cooldown ?? undefined}
        onChannel={setChannel}
        onCooldown={setCooldownMin}
      />
      <div className="flex items-end">
        <Button
          fullWidth
          disabled={busy || !validation.ok}
          onClick={() => validation.payload && onCreate(id.trim(), validation.payload)}
          data-testid="alarm-rule-save"
        >
          {t("settings.alarms.saveRule", { defaultValue: "Save Rule" })}
        </Button>
      </div>
    </div>
  );
}

function AlarmRulesList({
  rules,
  isLoading,
  isError,
  errorMessage,
  removing,
  onRetry,
  onRequestDelete,
}: {
  rules: AlarmRuleDto[];
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  removing: boolean;
  onRetry: () => void;
  onRequestDelete: (id: string) => void;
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
        {t("settings.alarms.empty", { defaultValue: "No active alarm rules configured." })}
      </p>
    );
  return (
    <div className="overflow-x-auto">
      <Table striped horizontalSpacing="sm" verticalSpacing="xs" withTableBorder>
        <Table.Tbody>
          {rules.map((r) => (
            <Table.Tr key={r.id}>
              <Table.Td>
                <strong className="font-mono">{r.id}</strong> · {metricLabel(t, r.metric)} ({ruleThresholdText(r, t)}) ·{" "}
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
                  disabled={removing}
                  onClick={() => onRequestDelete(r.id)}
                  data-testid={`alarm-rule-delete-${r.id}`}
                >
                  {t("common.delete", { defaultValue: "Delete" })}
                </Button>
              </Table.Td>
            </Table.Tr>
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
      setError(e.message);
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
      setError(e.message);
    },
  });
  return { error, notice, pendingDeleteId, setPendingDeleteId, query, save, remove };
}

export default function AlarmRulesSection() {
  const { t } = useTranslation();
  const { error, notice, pendingDeleteId, setPendingDeleteId, query, save, remove } = useAlarmRulesState();

  return (
    <section className="mb-6 space-y-3 rounded border border-[var(--tc-border)] p-4" data-testid="alarm-rules-section">
      <div>
        <h2 className="text-sm font-semibold text-[var(--tc-text-strong)]">
          {t("settings.alarms.title", { defaultValue: "Metric Alarm Rules (Feishu / Console)" })}
        </h2>
        <p className="text-xs text-[var(--tc-text-muted)]">
          {t("settings.alarms.description", {
            defaultValue:
              "Evaluated hourly by Cron. Fired alarms appear in the Notification Center and push to Feishu when FEISHU_WEBHOOK_URL is configured.",
          })}
        </p>
      </div>
      <RuleCreateForm
        busy={save.isPending || remove.isPending}
        onCreate={(id, payload) => save.mutate({ id, payload })}
      />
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
        removing={remove.isPending}
        onRetry={() => void query.refetch()}
        onRequestDelete={setPendingDeleteId}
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
