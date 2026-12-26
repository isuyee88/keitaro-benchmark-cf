/**
 * @module web/src/components/CampaignMabDialog
 * Campaign 多 Offer 智能调权（MAB）预览与应用抽屉：
 * 读取近 7d 每 Offer 点击/转化收入，计算贝叶斯平滑 EPC 推荐权重并支持一键应用到各 Flow offer 池。
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Badge, Button, Table } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import { evaluateAbVariants, type AbVariantEvaluation } from "../../../shared/ab-significance";
import { ApiError, apiFetch } from "../lib/api";
import Modal from "./Modal";
import ConfirmDialog from "./ConfirmDialog";
import { EmptyOrErrorState } from "./ui-blocks/barrel";

/**
 * 单个 Offer 的近 7 天表现与 MAB 推荐权重行数据。
 */
export interface MabOfferRow {
  offerId: string;
  clicks: number;
  revenue: number;
  conversions: number;
  currentWeight: number;
  recommendedWeight: number;
}

interface MabResponse {
  ok: boolean;
  error?: string;
  flows: number;
  offers: number;
  applied?: number;
  byFlow: Array<{ flowId: string; flowName: string; offers: MabOfferRow[] }>;
}

function AbStatBadge({ stat }: { stat: AbVariantEvaluation | undefined }) {
  if (!stat) return null;
  const pct = `${(stat.winProbability * 100).toFixed(1)}%`;
  if (stat.verdict === "insufficient_sample") {
    return (
      <Badge size="xs" variant="light" color="gray" data-testid={`mab-stat-${stat.id}`}>
        样本不足 (&lt;100)
      </Badge>
    );
  }
  if (stat.verdict === "winner") {
    return (
      <Badge size="xs" variant="light" color="teal" data-testid={`mab-stat-${stat.id}`}>
        胜率 {pct}
      </Badge>
    );
  }
  if (stat.verdict === "loser") {
    return (
      <Badge size="xs" variant="light" color="red" data-testid={`mab-stat-${stat.id}`}>
        劣势 {pct}
      </Badge>
    );
  }
  return (
    <Badge size="xs" variant="light" color="blue" data-testid={`mab-stat-${stat.id}`}>
      待观察 {pct}
    </Badge>
  );
}

function MabFlowCard({ flow }: { flow: MabResponse["byFlow"][number] }) {
  const { t } = useTranslation();
  const flowName = flow.flowName || t("mab.unnamed");
  const evals = evaluateAbVariants(
    flow.offers.map((o) => ({ id: o.offerId, clicks: o.clicks, conversions: o.conversions, revenue: o.revenue })),
  );
  const evalById = new Map(evals.map((e) => [e.id, e]));
  const hasLowSample = evals.some((e) => e.verdict === "insufficient_sample");

  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-2.5">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--tc-text-strong)]">
          {t("mab.flowHeading", { id: flow.flowId, name: flowName })}
        </span>
        {hasLowSample && (
          <span className="text-xs text-[var(--tc-muted)]">部分变体点击不足 100，建议积累样本后再切量</span>
        )}
      </div>
      <Table fz="xs" withRowBorders>
        <Table.Thead>
          <Table.Tr className="text-[var(--tc-muted)]">
            <Table.Th className="py-1 pr-2 font-normal">{t("mab.colOffer")}</Table.Th>
            <Table.Th className="py-1 pr-2 text-right font-normal">{t("mab.colClicks")}</Table.Th>
            <Table.Th className="py-1 pr-2 text-right font-normal">{t("mab.colConv")}</Table.Th>
            <Table.Th className="py-1 pr-2 text-right font-normal">{t("mab.colRev")}</Table.Th>
            <Table.Th className="py-1 pr-2 text-right font-normal">P2BB 显著性</Table.Th>
            <Table.Th className="py-1 pr-2 text-right font-normal">{t("mab.colCurrent")}</Table.Th>
            <Table.Th className="py-1 text-right font-normal">{t("mab.colRecommended")}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {flow.offers.map((o) => (
            <Table.Tr key={`${flow.flowId}-${o.offerId}`}>
              <Table.Td className="py-1 pr-2">#{o.offerId}</Table.Td>
              <Table.Td className="py-1 pr-2 text-right tabular-nums">{o.clicks}</Table.Td>
              <Table.Td className="py-1 pr-2 text-right tabular-nums">{o.conversions}</Table.Td>
              <Table.Td className="py-1 pr-2 text-right tabular-nums">${o.revenue.toFixed(2)}</Table.Td>
              <Table.Td className="py-1 pr-2 text-right">
                <AbStatBadge stat={evalById.get(o.offerId)} />
              </Table.Td>
              <Table.Td className="py-1 pr-2 text-right tabular-nums text-[var(--tc-muted)]">
                {o.currentWeight}
              </Table.Td>
              <Table.Td className="py-1 text-right tabular-nums font-semibold text-[var(--tc-accent)]">
                {o.recommendedWeight}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

function MabDialogBody({ preview }: { preview: UseQueryResult<MabResponse, Error> }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-[var(--tc-text-muted)]">{t("mab.description")}</p>
      {preview.isLoading && <p className="text-xs text-[var(--tc-muted)]">{t("mab.loading")}</p>}
      {preview.isError && (
        <EmptyOrErrorState
          kind="error"
          testId="mab-load-error"
          title={t("mab.loadFailedTitle", { defaultValue: "Could not load MAB recommendations" })}
          description={t("mab.loadFailedDescription", {
            defaultValue: "The 7-day Offer performance could not be loaded. Retry without closing this dialog.",
          })}
          actionLabel={t("common.retry", { defaultValue: "Retry" })}
          onAction={() => void preview.refetch()}
        />
      )}
      {preview.data && preview.data.byFlow.length === 0 && (
        <p className="text-xs text-[var(--tc-muted)]">{t("mab.empty")}</p>
      )}
      {preview.data?.byFlow.map((flow) => (
        <MabFlowCard key={flow.flowId} flow={flow} />
      ))}
    </div>
  );
}

/** #1540/F-MODAL-02：MAB 弹窗打开态同步给父级 Campaign 编辑器；Esc 由共享 Modal 的 dialog 栈顶独占。 */
function useMabOpenState(onOpenChange?: (open: boolean) => void) {
  const [open, setOpen] = useState(false);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return { open, changeOpen };
}

function useMabApply(campaignId: string | undefined) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  return useMutation<MabResponse, Error, void>({
    mutationFn: () =>
      apiFetch<MabResponse>(`/api/admin/campaigns/${encodeURIComponent(campaignId!)}/mab-weights`, {
        method: "POST",
      }),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ["entity", "campaigns"] });
      notifications.show({
        title: t("mab.appliedTitle"),
        message: t("mab.appliedMessage", {
          applied: data.applied == null ? data.offers : data.applied,
          offers: data.offers,
          flows: data.flows,
        }),
        color: "teal",
      });
    },
    onError: (e) => {
      // 不回显上游错误原文：400/409 给可操作文案，其余走安全兜底。
      const message =
        e instanceof ApiError && e.status === 409
          ? t("mab.applyConflict", {
              defaultValue: "The Campaign or Flow offer pools changed. Refresh the Campaign and retry.",
            })
          : e instanceof ApiError && e.status === 400
            ? t("mab.applyInvalid", {
                defaultValue: "The recommended weights were rejected. Check the Flow offer pools and retry.",
              })
            : t("mab.applyFailedMessage", {
                defaultValue: "Could not apply the recommended weights. Review the Flow offer pools and retry.",
              });
      notifications.show({ title: t("mab.applyFailedTitle"), message, color: "red" });
    },
  });
}

/**
 * Campaign 多 Offer 智能调权（MAB）预览与应用弹窗组件。
 */
export default function CampaignMabDialog({
  campaignId,
  onOpenChange,
}: {
  campaignId: string | undefined;
  /** 打开态同步给父级 Campaign 编辑器，使其 Escape 兜底不抢走弹窗（F-MODAL-02）。 */
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { open, changeOpen } = useMabOpenState(onOpenChange);
  // #1546：一键应用会立即改写 Flow offer 池权重（影响线上流量分配）——先确认并展示影响面。
  const [pendingApply, setPendingApply] = useState(false);
  const preview = useQuery<MabResponse, Error>({
    queryKey: ["campaign", campaignId, "mab-weights"],
    queryFn: () => apiFetch<MabResponse>(`/api/admin/campaigns/${encodeURIComponent(campaignId!)}/mab-weights`),
    enabled: open && Boolean(campaignId),
    staleTime: 30_000,
  });

  const apply = useMabApply(campaignId);

  return (
    <>
      <Button
        variant="default"
        size="xs"
        disabled={!campaignId}
        title={t("mab.openTitle")}
        onClick={() => changeOpen(true)}
        data-testid="campaign-mab-open"
      >
        {t("mab.open")}
      </Button>
      {open && (
        <Modal
          title={t("mab.dialogTitle", { id: campaignId ?? "" })}
          onClose={() => changeOpen(false)}
          closeDisabled={apply.isPending}
          width={720}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="default" onClick={() => changeOpen(false)} disabled={apply.isPending}>
                {t("common.cancel")}
              </Button>
              <Button
                disabled={apply.isPending || !preview.data?.byFlow.length}
                onClick={() => setPendingApply(true)}
                data-testid="campaign-mab-apply"
              >
                {apply.isPending ? t("mab.applying") : t("mab.applyRecommended")}
              </Button>
            </div>
          }
        >
          <MabDialogBody preview={preview} />
          <ConfirmDialog
            open={pendingApply}
            title={t("mab.confirmTitle")}
            message={
              preview.data
                ? t("mab.confirmMessage", { flows: preview.data.flows, offers: preview.data.offers })
                : t("mab.confirmMessageFallback")
            }
            confirmLabel={t("mab.confirmLabel")}
            tone="danger"
            busy={apply.isPending}
            onCancel={() => setPendingApply(false)}
            onConfirm={() => {
              setPendingApply(false);
              apply.mutate();
            }}
          />
        </Modal>
      )}
    </>
  );
}
