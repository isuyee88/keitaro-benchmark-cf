import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Group, Table } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../lib/api";
import { safeErrorMessage } from "../../lib/safe-error";
import { decideProposal, type ProposalDecisionResult } from "../../lib/proposal-flow";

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
  const { t } = useTranslation();
  if (items.length === 0)
    return (
      <p className="text-xs text-[var(--tc-muted)]">
        {t("settings.proposals.empty", { defaultValue: "No pending optimization proposals." })}
      </p>
    );
  return (
    <Table striped horizontalSpacing="sm" verticalSpacing="xs" withTableBorder>
      <Table.Tbody>
        {items.map((p) => (
          <Table.Tr key={p.id}>
            <Table.Td>
              <strong className="uppercase">{p.action}</strong> · Campaign #{p.campaignId} · {p.targetType}{" "}
              <code className="font-mono">{p.targetId}</code> — {p.reason}
            </Table.Td>
            <Table.Td w={170} style={{ textAlign: "right" }}>
              <Group gap={4} justify="flex-end" wrap="nowrap">
                <Button size="xs" disabled={busy} onClick={() => onDecide(p.id, "approved")}>
                  {t("settings.proposals.approveApply", { defaultValue: "Approve & apply" })}
                </Button>
                <Button size="xs" variant="default" disabled={busy} onClick={() => onDecide(p.id, "rejected")}>
                  {t("settings.proposals.reject", { defaultValue: "Reject" })}
                </Button>
              </Group>
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/** 列表三态：加载 / 失败（可重试）/ 成功（含真实空态），失败不得伪装成“没有提案”。 */
function ProposalListRegion({
  listQuery,
  busy,
  onDecide,
}: {
  listQuery: {
    isLoading: boolean;
    isError: boolean;
    isFetching: boolean;
    error: Error | null;
    data?: { ok: true; items: ProposalItem[] };
    refetch: () => unknown;
  };
  busy: boolean;
  onDecide: (id: string, decision: "approved" | "rejected") => void;
}) {
  const { t } = useTranslation();
  if (listQuery.isLoading) {
    return (
      <p role="status" data-testid="proposals-loading" className="text-xs text-[var(--tc-muted)]">
        {t("settings.proposals.loading", { defaultValue: "Loading optimization proposals…" })}
      </p>
    );
  }
  if (listQuery.isError) {
    return (
      <div
        role="alert"
        data-testid="proposals-list-error"
        className="flex flex-wrap items-center gap-2 text-xs text-[var(--tc-neg)]"
      >
        <span>
          {t("settings.proposals.loadFailed", {
            message: (listQuery.error as Error).message,
            defaultValue: `Failed to load optimization proposals: ${(listQuery.error as Error).message}`,
          })}
        </span>
        <Button size="xs" variant="default" onClick={() => void listQuery.refetch()} loading={listQuery.isFetching}>
          {t("common.retry", { defaultValue: "Retry" })}
        </Button>
      </div>
    );
  }
  return <ProposalsList items={listQuery.data?.items ?? []} busy={busy} onDecide={onDecide} />;
}

/** 扫描与审批动作：Approve 必须走后端 /review + /apply 两步（见 proposal-flow.ts）。 */
function useProposalActions() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scan = useMutation<{ ok: true; scannedZones: number; created?: number }, Error, void>({
    mutationFn: () =>
      apiFetch("/api/admin/proposals/evaluate-zones", {
        method: "POST",
        body: JSON.stringify({ hours: 24, persist: true }),
      }),
    onSuccess: (res) => {
      setError(null);
      setNotice(
        t("settings.proposals.scanned", {
          zones: res.scannedZones,
          created: res.created ?? 0,
          defaultValue: `Scanned ${res.scannedZones} zones · ${res.created ?? 0} new proposals created.`,
        }),
      );
      void qc.invalidateQueries({ queryKey: ["optimization-proposals"] });
    },
    onError: (e) => {
      setNotice(null);
      setError(safeErrorMessage(e, t("settings.proposals.scanFailed", { defaultValue: "Failed to scan zones." })));
    },
  });
  const decide = useMutation<ProposalDecisionResult, Error, { id: string; decision: "approved" | "rejected" }>({
    mutationFn: ({ id, decision }) =>
      decideProposal(
        {
          review: (proposalId, value) =>
            apiFetch(`/api/admin/proposals/${encodeURIComponent(proposalId)}/review`, {
              method: "POST",
              body: JSON.stringify({ decision: value }),
            }),
          apply: (proposalId) =>
            apiFetch(`/api/admin/proposals/${encodeURIComponent(proposalId)}/apply`, {
              method: "POST",
              body: JSON.stringify({}),
            }),
        },
        id,
        decision,
      ),
    onSuccess: (res) => {
      setNotice(res.notice);
      setError(res.error);
      void qc.invalidateQueries({ queryKey: ["optimization-proposals"] });
    },
    onError: (e) => {
      setNotice(null);
      setError(
        safeErrorMessage(e, t("settings.proposals.actionFailed", { defaultValue: "Failed to update proposal." })),
      );
    },
  });
  return { notice, error, scan, decide };
}

export default function OptimizationProposalsSection() {
  const { t } = useTranslation();
  const { notice, error, scan, decide } = useProposalActions();
  const listQuery = useQuery({
    queryKey: ["optimization-proposals"],
    queryFn: () => apiFetch<{ ok: true; items: ProposalItem[] }>("/api/admin/proposals?status=pending"),
    retry: false,
  });

  return (
    <section className="mb-6 space-y-3 rounded border border-[var(--tc-border)] p-4" data-testid="proposals-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--tc-text-strong)]">
            {t("settings.proposals.title", { defaultValue: "Optimization Proposals (Approve & Execute)" })}
          </h2>
          <p className="text-xs text-[var(--tc-muted)]">
            {t("settings.proposals.description", {
              defaultValue:
                "Evaluates materialized zone performance and queues stop-loss / scale-up proposals for manual approval. Approving executes the proposal immediately; rejecting only records the decision.",
            })}
          </p>
        </div>
        <Button size="sm" disabled={scan.isPending} onClick={() => scan.mutate()} data-testid="proposals-scan-zones">
          {scan.isPending
            ? t("settings.proposals.scanning", { defaultValue: "Scanning…" })
            : t("settings.proposals.scan", { defaultValue: "Scan Zones (24h)" })}
        </Button>
      </div>
      {notice && (
        <p
          role="status"
          data-testid="proposals-notice"
          className={`text-xs ${error ? "text-[var(--tc-text-muted)]" : "text-[var(--tc-pos)]"}`}
        >
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" data-testid="proposals-error" className="text-xs text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      <ProposalListRegion
        listQuery={listQuery}
        busy={decide.isPending}
        onDecide={(id, decision) => decide.mutate({ id, decision })}
      />
    </section>
  );
}
