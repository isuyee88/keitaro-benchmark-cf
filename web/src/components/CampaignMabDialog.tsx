// CampaignMabDialog.tsx —— Campaign 多 Offer 智能调权（MAB）预览与应用抽屉：
// 读取近 7d 每 Offer 点击/转化收入 → 贝叶斯平滑 EPC 推荐权重 → 一键应用到各 Flow offer 池。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Button } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";
import Modal from "./Modal";
import ConfirmDialog from "./ConfirmDialog";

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

function MabFlowCard({ flow }: { flow: MabResponse["byFlow"][number] }) {
  const { t } = useTranslation();
  const flowName = flow.flowName || t("mab.unnamed");
  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-2.5">
      <div className="mb-1.5 text-xs font-medium text-[var(--tc-text-strong)]">
        {t("mab.flowHeading", { id: flow.flowId, name: flowName })}
      </div>
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="text-left text-[var(--tc-muted)]">
            <th className="py-1 pr-2 font-normal">{t("mab.colOffer")}</th>
            <th className="py-1 pr-2 text-right font-normal">{t("mab.colClicks")}</th>
            <th className="py-1 pr-2 text-right font-normal">{t("mab.colConv")}</th>
            <th className="py-1 pr-2 text-right font-normal">{t("mab.colRev")}</th>
            <th className="py-1 pr-2 text-right font-normal">{t("mab.colCurrent")}</th>
            <th className="py-1 text-right font-normal">{t("mab.colRecommended")}</th>
          </tr>
        </thead>
        <tbody>
          {flow.offers.map((o) => (
            <tr key={`${flow.flowId}-${o.offerId}`} className="border-t border-[var(--tc-border)]">
              <td className="py-1 pr-2">#{o.offerId}</td>
              <td className="py-1 pr-2 text-right tabular-nums">{o.clicks}</td>
              <td className="py-1 pr-2 text-right tabular-nums">{o.conversions}</td>
              <td className="py-1 pr-2 text-right tabular-nums">${o.revenue.toFixed(2)}</td>
              <td className="py-1 pr-2 text-right tabular-nums text-[var(--tc-muted)]">{o.currentWeight}</td>
              <td className="py-1 text-right tabular-nums font-semibold text-[var(--tc-accent)]">
                {o.recommendedWeight}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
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
        <div role="alert" className="space-y-2 text-xs text-[var(--tc-neg)]">
          <p>{preview.error.message}</p>
          <Button size="xs" variant="default" onClick={() => void preview.refetch()} loading={preview.isFetching}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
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
      notifications.show({ title: t("mab.applyFailedTitle"), message: e.message, color: "red" });
    },
  });
}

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
      <button
        type="button"
        className="tc-btn text-xs"
        disabled={!campaignId}
        title={t("mab.openTitle")}
        onClick={() => changeOpen(true)}
        data-testid="campaign-mab-open"
      >
        {t("mab.open")}
      </button>
      {open && (
        <Modal
          title={t("mab.dialogTitle", { id: campaignId ?? "" })}
          onClose={() => changeOpen(false)}
          closeDisabled={apply.isPending}
          width={720}
          footer={
            <div className="flex justify-end gap-2">
              <button type="button" className="tc-btn" onClick={() => changeOpen(false)} disabled={apply.isPending}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                disabled={apply.isPending || !preview.data?.byFlow.length}
                onClick={() => setPendingApply(true)}
                data-testid="campaign-mab-apply"
              >
                {apply.isPending ? t("mab.applying") : t("mab.applyRecommended")}
              </button>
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
