// StatusModal.tsx —— Maintenance → Status（参考为 800px 居中弹层）。
// 数据来自 /api/admin/system/status；Workers 无磁盘/CPU/内存指标，故只展示真实可得的计数与组件状态。
import { useQuery } from "@tanstack/react-query";
import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { apiFetch } from "../lib/api";
import { formatNumber } from "../lib/display-format";
import Modal from "./Modal";
import TcDataTable from "./TcDataTable";

type StatusLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

function useStatusLabel(): StatusLabelResolver {
  const { t } = useTranslation();
  return (key, defaultValue, values) => t(key, defaultValue, values ?? {});
}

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
  const tr = useStatusLabel();
  if (!cockpit?.campaigns?.length) return null;
  return (
    <>
      <h3 className="mb-2 mt-5 text-lg font-medium">{tr("statusModal.cockpitTitle", "Campaign State Cost Cockpit")}</h3>
      <TcDataTable
        rows={cockpit.campaigns.slice(0, 20)}
        getKey={(r) => r.campaignId}
        emptyText={tr("statusModal.noActiveCampaigns", "No active campaigns")}
        columns={[
          { accessor: "name", title: tr("statusModal.colCampaign", "Campaign") },
          { accessor: "tier", title: tr("statusModal.colTier", "Tier"), width: 84 },
          {
            accessor: "estimatedDoPer1kClicks",
            title: tr("statusModal.colEstDo", "Est DO/1k"),
            width: 96,
            render: (r) => `${r.estimatedDoPer1kClicks}`,
          },
          {
            accessor: "reasons",
            title: tr("statusModal.colBasis", "Basis"),
            render: (r) => r.reasons.join(", "),
          },
        ]}
      />
    </>
  );
}

function CockpitSummaryLines({ cockpit }: { cockpit?: CockpitPayload }) {
  const tr = useStatusLabel();
  if (!cockpit) return null;
  return (
    <>
      <Line
        label={tr("statusModal.clickStateTiers", "Click state tiers")}
        value={tr("statusModal.tiersValue", "edge {{edge}} · tracked {{tracked}} · exact {{exact}}", {
          edge: cockpit.tierSummary.edge,
          tracked: cockpit.tierSummary.tracked,
          exact: cockpit.tierSummary.exact,
        })}
      />
      {cockpit.cacheTelemetry && (
        <Line
          label={tr("statusModal.isolateCacheHitRate", "Isolate cache hit rate")}
          value={
            cockpit.cacheTelemetry.overallHitRate == null
              ? tr("statusModal.noSamples", "no samples yet")
              : tr("statusModal.cacheHitRate", "{{rate}}% (target {{target}}%)", {
                  rate: (cockpit.cacheTelemetry.overallHitRate * 100).toFixed(1),
                  target: (cockpit.cacheTelemetry.targetHitRate * 100).toFixed(0),
                })
          }
        />
      )}
    </>
  );
}

function RuntimeLines({ data, tr }: { data: StatusPayload; tr: StatusLabelResolver }) {
  return (
    <>
      <Line label={tr("statusModal.trackerVersion", "Tracker version")} value={data.runtime.version} />
      <Line label={tr("statusModal.environment", "Environment")} value={data.runtime.environment} />
      <Line label={tr("statusModal.dbSchema", "DB schema")} value={data.runtime.schema} />
      <Line label={tr("statusModal.serverTime", "Server time")} value={data.runtime.now} />
    </>
  );
}

function CounterLines({
  data,
  freshness,
  tr,
}: {
  data: StatusPayload;
  freshness?: RollupFreshnessPayload;
  tr: StatusLabelResolver;
}) {
  return (
    <>
      <Line
        label={tr("statusModal.clicksRolled", "Clicks (rolled)")}
        value={formatNumber(data.counters.clicksRolled)}
      />
      <Line
        label={tr("statusModal.uniqueClicksRolled", "Unique clicks (rolled)")}
        value={formatNumber(data.counters.uniquesRolled)}
      />
      <Line
        label={tr("statusModal.aeClicks24h", "Clicks (AE, 24h)")}
        value={
          data.counters.aeClicks24h == null
            ? tr("statusModal.unreachable", "unreachable")
            : formatNumber(data.counters.aeClicks24h)
        }
      />
      <Line label={tr("statusModal.conversions", "Conversions")} value={formatNumber(data.counters.conversions)} />
      <Line
        label={tr("statusModal.approvedRejected", "Approved / Rejected")}
        value={`${data.counters.approved} / ${data.counters.rejected}`}
      />
      <Line
        label={tr("statusModal.latestConversion", "Latest conversion")}
        value={data.counters.latestConversionAt ?? "—"}
      />
      <Line
        label={tr("statusModal.rollupRuns", "Rollup runs")}
        value={tr("statusModal.rollupRunsValue", "{{ok}} OK / {{total}} total", {
          ok: data.counters.rollupOkRuns,
          total: data.counters.rollupRuns,
        })}
      />
      <Line label={tr("statusModal.lastRollupHour", "Last rollup hour")} value={data.counters.lastRollupHour ?? "—"} />
      <Line
        label={tr("statusModal.lastRollupUpdate", "Last rollup update")}
        value={data.counters.lastRollupUpdate ?? "—"}
      />
      <Line
        label={tr("statusModal.lastRollupError", "Last rollup error")}
        value={data.counters.lastRollupError ?? tr("statusModal.none", "none")}
      />
      {freshness && (
        <Line
          label={tr("statusModal.rollupFreshness", "Rollup freshness SLO")}
          value={tr("statusModal.rollupFreshnessValue", "{{status}} ({{lag}}h lag · SLO ≤{{slo}}h)", {
            status: freshness.status === "fresh" ? tr("statusModal.fresh", "FRESH") : tr("statusModal.stale", "STALE"),
            lag: freshness.lagHours ?? "—",
            slo: freshness.sloHours,
          })}
        />
      )}
    </>
  );
}

function ComponentsTable({ data, tr }: { data: StatusPayload; tr: StatusLabelResolver }) {
  return (
    <>
      <h3 className="mb-2 mt-5 text-lg font-medium">{tr("statusModal.components", "Components")}</h3>
      <TcDataTable
        rows={data.components}
        getKey={(c) => c.name}
        emptyText={tr("statusModal.noComponents", "No components")}
        columns={[
          { accessor: "name", title: tr("statusModal.colName", "Name") },
          { accessor: "detail", title: tr("statusModal.colDetail", "Detail") },
          {
            accessor: "status",
            title: tr("statusModal.colStatus", "Status"),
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
  const tr = useStatusLabel();
  return (
    <div data-testid="status-panel">
      <RuntimeLines data={data} tr={tr} />
      <CounterLines data={data} freshness={freshness} tr={tr} />
      <CockpitSummaryLines cockpit={cockpit} />
      <Line
        label={tr("statusModal.entities", "Entities")}
        value={Object.entries(data.entities)
          .filter(([k]) => k !== "asOf")
          .map(([k, v]) => `${k} ${v}`)
          .join(" · ")}
      />
      <CockpitTable cockpit={cockpit} />
      <ComponentsTable data={data} tr={tr} />
    </div>
  );
}

/** Shared system status panel content used by both StatusPage and StatusModal. */
export function StatusPanelContent() {
  const { t } = useTranslation();
  const tr: StatusLabelResolver = (key, defaultValue, values) => t(key, defaultValue, values ?? {});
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
    <>
      {q.isLoading && <p className="text-sm text-[var(--tc-muted)]">{tr("statusModal.loading", "Loading…")}</p>}
      {q.error && (
        <div role="alert" className="space-y-2 text-sm text-[var(--tc-neg)]">
          <p>{tr("statusModal.loadFailed", "Load failed: {{message}}", { message: (q.error as Error).message })}</p>
          <Button size="xs" variant="default" onClick={() => void q.refetch()} loading={q.isFetching}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      )}
      {q.data && <StatusSummary data={q.data} freshness={freshness.data} cockpit={cockpit.data} />}
    </>
  );
}

export default function StatusModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Modal title={t("shell.nav.Status")} onClose={onClose}>
      <StatusPanelContent />
    </Modal>
  );
}
