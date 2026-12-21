import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Group, SegmentedControl, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../lib/api";
import { safeErrorMessage } from "../../lib/safe-error";
import { decideProposal, type ProposalDecisionResult } from "../../lib/proposal-flow";
import TcDataTable, { type TcDataTableColumn } from "../../components/TcDataTable";
import ProposalEvidenceDrawer, {
  isAipReadOnlyItem,
  KNOWN_PROPOSAL_STATUSES,
  proposalStatusColor,
  type ProposalItem,
} from "./ProposalEvidenceDrawer";

type StatusFilter = "pending" | "approved" | "rejected" | "executed" | "all";

function buildProposalColumns({
  t,
  busy,
  onDecide,
  onInspect,
}: {
  t: ReturnType<typeof useTranslation>["t"];
  busy: boolean;
  onDecide: (item: ProposalItem, decision: "approved" | "rejected") => void;
  onInspect: (item: ProposalItem, triggerEl: HTMLElement | null) => void;
}): TcDataTableColumn<ProposalItem>[] {
  return [
    {
      accessor: "action",
      title: t("settings.proposals.colAction", { defaultValue: "Action" }),
      width: 110,
      render: (p) => <strong className="uppercase">{p.action}</strong>,
    },
    {
      accessor: "targetId",
      title: t("settings.proposals.colTarget", { defaultValue: "Target" }),
      render: (p) => (
        <span className="text-xs">
          Campaign #{p.campaignId} · {p.targetType} <code className="font-mono">{p.targetId}</code> — {p.reason}
        </span>
      ),
    },
    {
      accessor: "status",
      title: t("settings.proposals.colStatus", { defaultValue: "Status" }),
      width: 130,
      render: (p) => (
        <Group gap={4} wrap="nowrap">
          <Badge size="xs" variant="light" color={proposalStatusColor(p.status)}>
            {p.status}
          </Badge>
          {isAipReadOnlyItem(p) && (
            <Badge size="xs" variant="outline" color="violet">
              AIP
            </Badge>
          )}
        </Group>
      ),
    },
    {
      accessor: "actions",
      title: t("settings.proposals.colActions", { defaultValue: "Actions" }),
      width: 260,
      textAlign: "right",
      render: (p) => {
        const readOnly = isAipReadOnlyItem(p);
        const canExecute = !readOnly && p.status === "pending" && KNOWN_PROPOSAL_STATUSES.has(p.status);
        return (
          <Group gap={6} justify="flex-end" wrap="nowrap">
            <Button
              size="xs"
              mih={36}
              variant="subtle"
              onClick={(e) => onInspect(p, e.currentTarget)}
              data-testid={`proposal-evidence-${p.id}`}
            >
              {t("settings.proposals.evidence", { defaultValue: "Evidence" })}
            </Button>
            {canExecute && (
              <>
                <Button size="xs" mih={36} disabled={busy} onClick={() => onDecide(p, "approved")}>
                  {t("settings.proposals.approveApply", { defaultValue: "Approve & apply" })}
                </Button>
                <Button size="xs" mih={36} variant="default" disabled={busy} onClick={() => onDecide(p, "rejected")}>
                  {t("settings.proposals.reject", { defaultValue: "Reject" })}
                </Button>
              </>
            )}
          </Group>
        );
      },
    },
  ];
}

/** 列表三态：加载 / 失败（可重试）/ 成功（含真实空态），失败不得伪装成“没有提案”。 */
function ProposalListRegion({
  listQuery,
  busy,
  onDecide,
  onInspect,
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
  onDecide: (item: ProposalItem, decision: "approved" | "rejected") => void;
  onInspect: (item: ProposalItem, triggerEl: HTMLElement | null) => void;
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
        <Button
          size="xs"
          mih={36}
          variant="default"
          onClick={() => void listQuery.refetch()}
          loading={listQuery.isFetching}
        >
          {t("common.retry", { defaultValue: "Retry" })}
        </Button>
      </div>
    );
  }
  const items = listQuery.data?.items ?? [];
  if (items.length === 0) {
    return (
      <p className="text-xs text-[var(--tc-muted)]">
        {t("settings.proposals.empty", { defaultValue: "No pending optimization proposals." })}
      </p>
    );
  }
  const columns = buildProposalColumns({ t, busy, onDecide, onInspect });
  return (
    <TcDataTable
      rows={items}
      columns={columns}
      getKey={(r) => r.id}
      testId="proposals-table"
      emptyText={t("settings.proposals.empty", { defaultValue: "No pending optimization proposals." })}
      getRowAttributes={(r) => ({ "data-testid": `proposal-row-${r.id}` })}
      resizableColumns
      storeColumnsKey="tc-proposals-cols-v1"
      columnToggleKey="tc-proposals-vis-v1"
    />
  );
}

/** 扫描与审批动作：Legacy Approve 走 /review + /apply；AIP 仅走只读隔离（不调用 /apply）。 */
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
  const decide = useMutation<ProposalDecisionResult, Error, { item: ProposalItem; decision: "approved" | "rejected" }>({
    mutationFn: ({ item, decision }) =>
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
        item.id,
        decision,
        { executionMode: isAipReadOnlyItem(item) ? "aip_readonly" : "legacy" },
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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("pending");
  const [inspected, setInspected] = useState<ProposalItem | null>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const queryPath = statusFilter === "all" ? "/api/admin/proposals" : `/api/admin/proposals?status=${statusFilter}`;

  const listQuery = useQuery({
    queryKey: ["optimization-proposals", statusFilter],
    queryFn: () => apiFetch<{ ok: true; items: ProposalItem[] }>(queryPath),
    retry: false,
  });

  const handleCloseDrawer = () => {
    setInspected(null);
    lastTriggerRef.current?.focus();
  };

  return (
    <section className="mb-6 space-y-3 rounded border border-[var(--tc-border)] p-4" data-testid="proposals-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--tc-text-strong)]">
            {t("settings.proposals.title", { defaultValue: "Optimization Proposals (Approve & Execute)" })}
          </h2>
          <Text size="xs" c="dimmed">
            {t("settings.proposals.description", {
              defaultValue:
                "Evaluates materialized zone performance and queues stop-loss / scale-up proposals for manual approval. Approving executes the proposal immediately; rejecting only records the decision.",
            })}
          </Text>
        </div>
        <Group gap="xs" wrap="wrap">
          <SegmentedControl
            size="xs"
            value={statusFilter}
            onChange={(v) => setStatusFilter(v as StatusFilter)}
            data={[
              { label: "Pending", value: "pending" },
              { label: "Approved", value: "approved" },
              { label: "Executed", value: "executed" },
              { label: "Rejected", value: "rejected" },
              { label: "All", value: "all" },
            ]}
          />
          <Button
            size="sm"
            mih={36}
            disabled={scan.isPending}
            onClick={() => scan.mutate()}
            data-testid="proposals-scan-zones"
          >
            {scan.isPending
              ? t("settings.proposals.scanning", { defaultValue: "Scanning…" })
              : t("settings.proposals.scan", { defaultValue: "Scan Zones (24h)" })}
          </Button>
        </Group>
      </div>
      {notice && (
        <p role="status" data-testid="proposals-notice" className="text-xs text-[var(--tc-pos)]">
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
        onDecide={(item, decision) => decide.mutate({ item, decision })}
        onInspect={(item, triggerEl) => {
          lastTriggerRef.current = triggerEl;
          setInspected(item);
        }}
      />
      <ProposalEvidenceDrawer proposal={inspected} onClose={handleCloseDrawer} />
    </section>
  );
}
