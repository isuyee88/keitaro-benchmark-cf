import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api";

interface ProposalItem {
  id: string;
  campaignId: string;
  targetType: string;
  targetId: string;
  action: "pause" | "blacklist" | "scale_up" | "lower_bid";
  reason: string;
  metrics: { clicks: number; conversions: number; spend: number; revenue: number; roi: number };
  status: string;
  reviewedBy: string | null;
  createdAt: string;
}

function ProposalsList({
  items,
  busy,
  onDecide,
}: {
  items: ProposalItem[];
  busy: boolean;
  onDecide: (id: string, decision: "approved" | "rejected") => void;
}) {
  if (items.length === 0) return <p className="text-xs text-[var(--tc-muted)]">No pending optimization proposals.</p>;
  return (
    <ul className="divide-y divide-[var(--tc-divider)] rounded border border-[var(--tc-border)] text-xs">
      {items.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <div className="min-w-0 flex-1">
            <strong className="uppercase">{p.action}</strong> · Campaign #{p.campaignId} · {p.targetType}{" "}
            <code className="font-mono">{p.targetId}</code> — {p.reason}
          </div>
          <div className="flex shrink-0 gap-1">
            <button
              type="button"
              className="tc-btn tc-btn-primary px-2 py-0.5 text-xs"
              disabled={busy}
              onClick={() => onDecide(p.id, "approved")}
            >
              Approve
            </button>
            <button
              type="button"
              className="tc-btn px-2 py-0.5 text-xs"
              disabled={busy}
              onClick={() => onDecide(p.id, "rejected")}
            >
              Reject
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function OptimizationProposalsSection() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: ["optimization-proposals"],
    queryFn: () => apiFetch<{ ok: true; items: ProposalItem[] }>("/api/admin/proposals?status=pending"),
  });

  const scan = useMutation<{ ok: true; scannedZones: number; created?: number }, Error, void>({
    mutationFn: () =>
      apiFetch("/api/admin/proposals/evaluate-zones", {
        method: "POST",
        body: JSON.stringify({ hours: 24, persist: true }),
      }),
    onSuccess: (res) => {
      setError(null);
      setNotice(`Scanned ${res.scannedZones} zones · ${res.created ?? 0} new proposals created.`);
      void qc.invalidateQueries({ queryKey: ["optimization-proposals"] });
    },
    onError: (e) => setError(e.message),
  });

  const decide = useMutation<unknown, Error, { id: string; decision: "approved" | "rejected" }>({
    mutationFn: ({ id, decision }) =>
      apiFetch(`/api/admin/proposals/${encodeURIComponent(id)}/review`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      }),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ["optimization-proposals"] });
    },
    onError: (e) => setError(e.message),
  });

  return (
    <section className="mb-6 space-y-3 rounded border border-[var(--tc-border)] p-4" data-testid="proposals-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--tc-text-strong)]">Optimization Proposals (Propose-Only)</h2>
          <p className="text-xs text-[var(--tc-text-muted)]">
            Evaluates materialized zone performance and queues stop-loss / scale-up proposals for manual approval.
          </p>
        </div>
        <button
          type="button"
          className="tc-btn tc-btn-primary text-xs"
          disabled={scan.isPending}
          onClick={() => scan.mutate()}
          data-testid="proposals-scan-zones"
        >
          {scan.isPending ? "Scanning…" : "Scan Zones (24h)"}
        </button>
      </div>
      {notice && <p className="text-xs text-[var(--tc-pos)]">{notice}</p>}
      {error && (
        <p role="alert" className="text-xs text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      <ProposalsList
        items={listQuery.data?.items ?? []}
        busy={decide.isPending}
        onDecide={(id, decision) => decide.mutate({ id, decision })}
      />
    </section>
  );
}
