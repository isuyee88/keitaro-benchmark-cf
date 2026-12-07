import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
    <label className="text-xs text-[var(--tc-text-muted)]">
      Channel / Cooldown (m)
      <div className="mt-1 flex gap-1">
        <select
          className="tc-input w-24"
          value={channel}
          onChange={(e) => onChannel(e.target.value as AlarmRuleDto["channel"])}
        >
          <option value="feishu">Feishu</option>
          <option value="console">Console</option>
        </select>
        <input
          type="number"
          min={1}
          className="tc-input w-16"
          value={cooldownMin}
          onChange={(e) => onCooldown(e.target.value)}
        />
      </div>
    </label>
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
    <div className="grid grid-cols-1 gap-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 sm:grid-cols-5">
      <label className="text-xs text-[var(--tc-text-muted)]">
        Rule ID
        <input
          type="text"
          className="tc-input mt-1 w-full font-mono text-xs"
          value={id}
          onChange={(e) => setId(e.target.value)}
          data-testid="alarm-rule-id"
        />
      </label>
      <label className="text-xs text-[var(--tc-text-muted)]">
        Metric
        <select
          className="tc-input mt-1 w-full"
          value={metric}
          onChange={(e) => handleMetricChange(e.target.value as AlarmRuleDto["metric"])}
          data-testid="alarm-rule-metric"
        >
          {Object.entries(METRIC_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs text-[var(--tc-text-muted)]">
        Threshold
        <input
          type="number"
          step="any"
          className="tc-input mt-1 w-full"
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
          data-testid="alarm-rule-threshold"
        />
      </label>
      <ChannelCooldownField
        channel={channel}
        cooldownMin={cooldownMin}
        onChannel={setChannel}
        onCooldown={setCooldownMin}
      />
      <div className="flex items-end">
        <button
          type="button"
          className="tc-btn tc-btn-primary w-full"
          disabled={busy || !id.trim()}
          onClick={() =>
            onCreate(id.trim(), buildRulePayload(metric, channel, Number(threshold), Number(cooldownMin) || 60))
          }
          data-testid="alarm-rule-save"
        >
          Save Rule
        </button>
      </div>
    </div>
  );
}

export default function AlarmRulesSection() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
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
      void qc.invalidateQueries({ queryKey: ["alarm-rules"] });
    },
    onError: (e) => setError(e.message),
  });
  const rules = query.data?.rules ?? [];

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
      {rules.length === 0 ? (
        <p className="text-xs text-[var(--tc-muted)]">No active alarm rules configured.</p>
      ) : (
        <ul className="divide-y divide-[var(--tc-divider)] rounded border border-[var(--tc-border)] text-xs">
          {rules.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <span>
                <strong className="font-mono">{r.id}</strong> · {r.metric} ({ruleThresholdText(r)}) · {r.channel} ·{" "}
                {Math.round(r.cooldownMs / 60_000)}m cooldown
              </span>
              <button
                type="button"
                className="tc-btn"
                disabled={remove.isPending}
                onClick={() => remove.mutate(r.id)}
                data-testid={`alarm-rule-delete-${r.id}`}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
