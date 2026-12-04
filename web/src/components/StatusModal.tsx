// StatusModal.tsx —— Maintenance → Status（参考为 800px 居中弹层）。
// 数据来自 /api/admin/system/status；Workers 无磁盘/CPU/内存指标，故只展示真实可得的计数与组件状态。
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../lib/api";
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

function Line({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="grid grid-cols-[210px_1fr] py-[3px] text-sm">
      <span className="text-[var(--tc-text)]">{label}</span>
      <span className="break-words text-[var(--tc-text)]">{value}</span>
    </div>
  );
}

export default function StatusModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({
    queryKey: ["system-status"],
    queryFn: () => apiFetch<StatusPayload>("/api/admin/system/status"),
    retry: false,
  });

  return (
    <Modal title="Status" onClose={onClose}>
      {q.isLoading && <p className="text-sm text-[var(--tc-muted)]">Loading…</p>}
      {q.error && (
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          Load failed: {(q.error as Error).message}
        </p>
      )}
      {q.data && (
        <div data-testid="status-panel">
          <Line label="Tracker version" value={q.data.runtime.version} />
          <Line label="Environment" value={q.data.runtime.environment} />
          <Line label="DB schema" value={q.data.runtime.schema} />
          <Line label="Server time" value={q.data.runtime.now} />
          <Line label="Clicks (rolled)" value={q.data.counters.clicksRolled.toLocaleString()} />
          <Line label="Unique clicks (rolled)" value={q.data.counters.uniquesRolled.toLocaleString()} />
          <Line
            label="Clicks (AE, 24h)"
            value={q.data.counters.aeClicks24h == null ? "unreachable" : q.data.counters.aeClicks24h.toLocaleString()}
          />
          <Line label="Conversions" value={q.data.counters.conversions.toLocaleString()} />
          <Line label="Approved / Rejected" value={`${q.data.counters.approved} / ${q.data.counters.rejected}`} />
          <Line label="Latest conversion" value={q.data.counters.latestConversionAt ?? "—"} />
          <Line
            label="Rollup runs"
            value={`${q.data.counters.rollupOkRuns} OK / ${q.data.counters.rollupRuns} total`}
          />
          <Line label="Last rollup hour" value={q.data.counters.lastRollupHour ?? "—"} />
          <Line label="Last rollup update" value={q.data.counters.lastRollupUpdate ?? "—"} />
          <Line label="Last rollup error" value={q.data.counters.lastRollupError ?? "none"} />
          <Line
            label="Entities"
            value={Object.entries(q.data.entities)
              .map(([k, v]) => `${k} ${v}`)
              .join(" · ")}
          />

          <h3 className="mb-2 mt-5 text-lg font-medium">Components</h3>
          <TcDataTable
            rows={q.data.components}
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
      )}
    </Modal>
  );
}
