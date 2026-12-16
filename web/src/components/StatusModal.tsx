// StatusModal.tsx —— Maintenance → Status（参考为 800px 居中弹层）。
// 数据来自 /api/admin/system/status；Workers 无磁盘/CPU/内存指标，故只展示真实可得的计数与组件状态。
import { useQuery } from "@tanstack/react-query";
import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { apiFetch } from "../lib/api";
import { formatNumber } from "../lib/display-format";
import Modal from "./Modal";
import TcDataTable from "./TcDataTable";

interface StatusPayload {
  ok: true;
  runtime: { environment: string; version: string; now: string; schema: string };
  counters: {
    clicksRolled: number;
    uniquesRolled: number;
    conversions: number;
    approved: number;
    rejected: number;
    latestConversionAt: string | null;
    rollupRuns: number;
    rollupOkRuns: number;
    lastRollupHour: string | null;
    lastRollupUpdate: string | null;
    lastRollupError: string | null;
    aeClicks24h: number | null;
  };
  entities: Record<string, number>;
  components: Array<{ name: string; detail: string; status: string }>;
}

interface RollupFreshnessPayload {
  ok: true;
  watermarkHour: string | null;
  lagHours: number | null;
  sloHours: number;
  status: "fresh" | "stale";
}

interface CockpitCampaignRow {
  campaignId: string;
  name: string;
  state: string;
  statePolicy?: string;
  tier: "edge" | "tracked" | "exact";
  reasons: string[];
  estimatedDoPer1kClicks: number;
}

interface CockpitPayload {
  ok: true;
  tierSummary: { edge: number; tracked: number; exact: number };
  campaigns?: CockpitCampaignRow[];
  cacheTelemetry?: { overallHitRate: number | null; targetHitRate: number; totalHits: number; totalMisses: number };
}

function Line({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="grid grid-cols-[210px_1fr] py-[3px] text-sm">
      <span className="text-[var(--tc-text)]">{label}</span>
      <span className="break-words text-[var(--tc-text)]">{value}</span>
    </div>
  );
}

function CockpitTable({ cockpit }: { cockpit?: CockpitPayload }) {
  if (!cockpit?.campaigns?.length) return null;
  return (
    <>
      <h3 className="mb-2 mt-5 text-lg font-medium">Campaign State Cost Cockpit</h3>
      <TcDataTable
        rows={cockpit.campaigns.slice(0, 20)}
        getKey={(r) => r.campaignId}
        emptyText="No active campaigns"
        columns={[
          { accessor: "name", title: "Campaign" },
          { accessor: "tier", title: "Tier", width: 84 },
          {
            accessor: "estimatedDoPer1kClicks",
            title: "Est DO/1k",
            width: 96,
            render: (r) => `${r.estimatedDoPer1kClicks}`,
          },
          {
            accessor: "reasons",
            title: "Basis",
            render: (r) => r.reasons.join(", "),
          },
        ]}
      />
    </>
  );
}

function CockpitSummaryLines({ cockpit }: { cockpit?: CockpitPayload }) {
  if (!cockpit) return null;
  return (
    <>
      <Line
        label="Click state tiers"
        value={`edge ${cockpit.tierSummary.edge} · tracked ${cockpit.tierSummary.tracked} · exact ${cockpit.tierSummary.exact}`}
      />
      {cockpit.cacheTelemetry && (
        <Line
          label="Isolate cache hit rate"
          value={
            cockpit.cacheTelemetry.overallHitRate == null
              ? "no samples yet"
              : `${(cockpit.cacheTelemetry.overallHitRate * 100).toFixed(1)}% (target ${(cockpit.cacheTelemetry.targetHitRate * 100).toFixed(0)}%)`
          }
        />
      )}
    </>
  );
}

function StatusSummary({
  data,
  freshness,
  cockpit,
}: {
  data: StatusPayload;
  freshness?: RollupFreshnessPayload;
  cockpit?: CockpitPayload;
}) {
  return (
    <div data-testid="status-panel">
      <Line label="Tracker version" value={data.runtime.version} />
      <Line label="Environment" value={data.runtime.environment} />
      <Line label="DB schema" value={data.runtime.schema} />
      <Line label="Server time" value={data.runtime.now} />
      <Line label="Clicks (rolled)" value={formatNumber(data.counters.clicksRolled)} />
      <Line label="Unique clicks (rolled)" value={formatNumber(data.counters.uniquesRolled)} />
      <Line
        label="Clicks (AE, 24h)"
        value={data.counters.aeClicks24h == null ? "unreachable" : formatNumber(data.counters.aeClicks24h)}
      />
      <Line label="Conversions" value={formatNumber(data.counters.conversions)} />
      <Line label="Approved / Rejected" value={`${data.counters.approved} / ${data.counters.rejected}`} />
      <Line label="Latest conversion" value={data.counters.latestConversionAt ?? "—"} />
      <Line label="Rollup runs" value={`${data.counters.rollupOkRuns} OK / ${data.counters.rollupRuns} total`} />
      <Line label="Last rollup hour" value={data.counters.lastRollupHour ?? "—"} />
      <Line label="Last rollup update" value={data.counters.lastRollupUpdate ?? "—"} />
      <Line label="Last rollup error" value={data.counters.lastRollupError ?? "none"} />
      {freshness && (
        <Line
          label="Rollup freshness SLO"
          value={`${freshness.status.toUpperCase()} (${freshness.lagHours ?? "—"}h lag · SLO ≤${freshness.sloHours}h)`}
        />
      )}
      <CockpitSummaryLines cockpit={cockpit} />
      <Line
        label="Entities"
        value={Object.entries(data.entities)
          .filter(([k]) => k !== "asOf")
          .map(([k, v]) => `${k} ${v}`)
          .join(" · ")}
      />
      <CockpitTable cockpit={cockpit} />
      <h3 className="mb-2 mt-5 text-lg font-medium">Components</h3>
      <TcDataTable
        rows={data.components}
        getKey={(c) => c.name}
        emptyText="No components"
        columns={[
          { accessor: "name", title: "Name" },
          { accessor: "detail", title: "Detail" },
          {
            accessor: "status",
            title: "Status",
            width: 180,
            render: (c) => (
              <span
                className={
                  c.status.startsWith("OK") || c.status === "BOUND"
                    ? "text-[var(--tc-success)]"
                    : "text-[var(--tc-danger-accent)]"
                }
              >
                {c.status}
              </span>
            ),
          },
        ]}
      />
    </div>
  );
}

export default function StatusModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["system-status"],
    queryFn: () => apiFetch<StatusPayload>("/api/admin/system/status"),
    retry: false,
  });
  const freshness = useQuery({
    queryKey: ["rollup-freshness"],
    queryFn: () => apiFetch<RollupFreshnessPayload>("/api/admin/rollup/freshness"),
    retry: false,
  });
  const cockpit = useQuery({
    queryKey: ["system-cockpit"],
    queryFn: () => apiFetch<CockpitPayload>("/api/admin/system/status/cockpit"),
    retry: false,
  });

  return (
    <Modal title={t("shell.nav.Status")} onClose={onClose}>
      {q.isLoading && <p className="text-sm text-[var(--tc-muted)]">Loading…</p>}
      {q.error && (
        <div role="alert" className="space-y-2 text-sm text-[var(--tc-neg)]">
          <p>Load failed: {(q.error as Error).message}</p>
          <Button size="xs" variant="default" onClick={() => void q.refetch()} loading={q.isFetching}>
            Retry
          </Button>
        </div>
      )}
      {q.data && <StatusSummary data={q.data} freshness={freshness.data} cockpit={cockpit.data} />}
    </Modal>
  );
}
