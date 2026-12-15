import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Group, NumberInput, Select, Table, TextInput } from "@mantine/core";
import ConfirmDialog from "../../components/ConfirmDialog";
import { apiFetch } from "../../lib/api";

export interface AlarmRuleDto {
  id: string;
  metric: "roi" | "conversionDrop" | "capHit";
  channel: "feishu" | "console";
  roiBelow?: number;
  conversionDropRate?: number;
  capRatio?: number;
  cooldownMs: number;
}

const METRIC_LABELS: Record<AlarmRuleDto["metric"], string> = {
  roi: "ROI below threshold (%)",
  conversionDrop: "Conversion drop rate (0.05–1.0)",
  capHit: "Offer cap ratio (0.1–1.0)",
};

function ruleThresholdText(rule: AlarmRuleDto): string {
  if (rule.metric === "roi") return `< ${rule.roiBelow ?? 0}%`;
  if (rule.metric === "conversionDrop") return `drop ≥ ${Math.round((rule.conversionDropRate ?? 0.5) * 100)}%`;
  return `usage ≥ ${Math.round((rule.capRatio ?? 1) * 100)}%`;
}

function buildRulePayload(
  metric: AlarmRuleDto["metric"],
  channel: AlarmRuleDto["channel"],
  threshold: number,
  cooldownMin: number,
) {
  const base = { metric, channel, cooldownMs: Math.max(1, Math.round(cooldownMin)) * 60_000 };
  if (metric === "roi") return { ...base, roiBelow: threshold };
  if (metric === "conversionDrop") return { ...base, conversionDropRate: threshold };
  return { ...base, capRatio: threshold };
}

function ChannelCooldownField({
  channel,
  cooldownMin,
  onChannel,
  onCooldown,
}: {
  channel: AlarmRuleDto["channel"];
  cooldownMin: string;
  onChannel: (v: AlarmRuleDto["channel"]) => void;
  onCooldown: (v: string) => void;
}) {
  return (
    <Group gap="xs" align="flex-end" wrap="wrap">
      <Select
        label="Channel / Cooldown (m)"
        size="xs"
        w={120}
        data={[
          { value: "feishu", label: "Feishu" },
          { value: "console", label: "Console" },
        ]}
        value={channel}
        onChange={(v) => onChannel((v as AlarmRuleDto["channel"]) ?? "console")}
      />
      <NumberInput
        aria-label="Cooldown minutes"
        size="xs"
        min={1}
        w={84}
        value={cooldownMin === "" ? undefined : Number(cooldownMin)}
        onChange={(v) => onCooldown(v == null ? "" : String(v))}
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
  const [id, setId] = useState("roi-loss");
  const [metric, setMetric] = useState<AlarmRuleDto["metric"]>("roi");
  const [channel, setChannel] = useState<AlarmRuleDto["channel"]>("feishu");
  const [threshold, setThreshold] = useState("0");
  const [cooldownMin, setCooldownMin] = useState("60");

  const handleMetricChange = (next: AlarmRuleDto["metric"]) => {
    setMetric(next);
    setThreshold(next === "roi" ? "0" : next === "conversionDrop" ? "0.5" : "0.95");
  };

  return (
    <div className="grid grid-cols-1 gap-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 sm:grid-cols-2 lg:grid-cols-5">
      <TextInput
        label="Rule ID"
        size="xs"
        data-testid="alarm-rule-id"
        className="font-mono"
        value={id}
        onChange={(e) => setId(e.currentTarget.value)}
      />
      <Select
        label="Metric"
        size="xs"
        data-testid="alarm-rule-metric"
        data={Object.entries(METRIC_LABELS).map(([k, label]) => ({ value: k, label }))}
        value={metric}
        onChange={(v) => handleMetricChange((v as AlarmRuleDto["metric"]) ?? "roi")}
      />
      <NumberInput
        label="Threshold"
        size="xs"
        data-testid="alarm-rule-threshold"
        value={threshold === "" ? undefined : Number(threshold)}
        onChange={(v) => setThreshold(v == null ? "" : String(v))}
      />
      <ChannelCooldownField
        channel={channel}
        cooldownMin={cooldownMin}
        onChannel={setChannel}
        onCooldown={setCooldownMin}
      />
      <div className="flex items-end">
        <Button
          fullWidth
          disabled={busy || !id.trim()}
          onClick={() =>
            onCreate(id.trim(), buildRulePayload(metric, channel, Number(threshold), Number(cooldownMin) || 60))
          }
          data-testid="alarm-rule-save"
        >
          Save Rule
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
  if (isLoading) return <p className="text-xs text-[var(--tc-muted)]">Loading alarm rules…</p>;
  if (isError) {
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-[var(--tc-neg)]">
        <span>Failed to load alarm rules: {errorMessage}</span>
        <Button size="xs" variant="default" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  if (rules.length === 0) return <p className="text-xs text-[var(--tc-muted)]">No active alarm rules configured.</p>;
  return (
    <div className="overflow-x-auto">
      <Table striped horizontalSpacing="sm" verticalSpacing="xs" withTableBorder>
        <Table.Tbody>
          {rules.map((r) => (
            <Table.Tr key={r.id}>
              <Table.Td>
                <strong className="font-mono">{r.id}</strong> · {r.metric} ({ruleThresholdText(r)}) · {r.channel} ·{" "}
                {Math.round(r.cooldownMs / 60_000)}m cooldown
              </Table.Td>
              <Table.Td w={90} style={{ textAlign: "right" }}>
                <Button
                  size="xs"
                  variant="default"
                  disabled={removing}
                  onClick={() => onRequestDelete(r.id)}
                  data-testid={`alarm-rule-delete-${r.id}`}
                >
                  Delete
                </Button>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

export default function AlarmRulesSection() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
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
      void qc.invalidateQueries({ queryKey: ["alarm-rules"] });
    },
    onError: (e) => setError(e.message),
  });
  const remove = useMutation<unknown, Error, string>({
    mutationFn: (id) => apiFetch(`/api/admin/alarm-rules/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      setError(null);
      setPendingDeleteId(null);
      void qc.invalidateQueries({ queryKey: ["alarm-rules"] });
    },
    onError: (e) => {
      setPendingDeleteId(null);
      setError(e.message);
    },
  });

  return (
    <section className="mb-6 space-y-3 rounded border border-[var(--tc-border)] p-4" data-testid="alarm-rules-section">
      <div>
        <h2 className="text-sm font-semibold text-[var(--tc-text-strong)]">Metric Alarm Rules (Feishu / Console)</h2>
        <p className="text-xs text-[var(--tc-text-muted)]">
          Evaluated hourly by Cron. Fired alarms appear in the Notification Center and push to Feishu when
          FEISHU_WEBHOOK_URL is configured.
        </p>
      </div>
      <RuleCreateForm
        busy={save.isPending || remove.isPending}
        onCreate={(id, payload) => save.mutate({ id, payload })}
      />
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
        title="Delete alarm rule"
        message={pendingDeleteId ? `Delete alarm rule "${pendingDeleteId}"?` : ""}
        confirmLabel="Delete"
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
