// CampaignMabDialog.tsx —— Campaign 多 Offer 智能调权（MAB）预览与应用抽屉：
// 读取近 7d 每 Offer 点击/转化收入 → 贝叶斯平滑 EPC 推荐权重 → 一键应用到各 Flow offer 池。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Modal } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { apiFetch } from "../lib/api";
import { useEscapeLayer } from "../lib/dialog-layer";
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
  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-2.5">
      <div className="mb-1.5 text-xs font-medium text-[var(--tc-text-strong)]">
        Flow #{flow.flowId} · {flow.flowName || "(unnamed)"}
      </div>
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="text-left text-[var(--tc-muted)]">
            <th className="py-1 pr-2 font-normal">Offer</th>
            <th className="py-1 pr-2 text-right font-normal">Clicks</th>
            <th className="py-1 pr-2 text-right font-normal">Conv</th>
            <th className="py-1 pr-2 text-right font-normal">Rev</th>
            <th className="py-1 pr-2 text-right font-normal">当前%</th>
            <th className="py-1 text-right font-normal">推荐%</th>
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

function MabDialogBody({
  preview,
  applying,
  onClose,
  onApply,
}: {
  preview: UseQueryResult<MabResponse, Error>;
  applying: boolean;
  onClose: () => void;
  onApply: () => void;
}) {
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-[var(--tc-text-muted)]">
        按近 7 天各 Offer 的贝叶斯平滑 EPC（点击收入/点击数）自动分配流量权重，高产出 Offer 自动吃到大头， 同时保留 10%
        探索下限探测其他 Offer 是否恢复。
      </p>
      {preview.isLoading && <p className="text-xs text-[var(--tc-muted)]">加载点击/转化统计…</p>}
      {preview.isError && <p className="text-xs text-[var(--tc-neg)]">{preview.error.message}</p>}
      {preview.data && preview.data.byFlow.length === 0 && (
        <p className="text-xs text-[var(--tc-muted)]">该 Campaign 暂无关联的 active Flow offer 池。</p>
      )}
      {preview.data?.byFlow.map((flow) => (
        <MabFlowCard key={flow.flowId} flow={flow} />
      ))}
      <div className="flex justify-end gap-2">
        <button type="button" className="tc-btn" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="tc-btn tc-btn-primary"
          disabled={applying || !preview.data?.byFlow.length}
          onClick={onApply}
          data-testid="campaign-mab-apply"
        >
          {applying ? "Applying…" : "一键应用推荐权重"}
        </button>
      </div>
    </div>
  );
}

/** #1540/F-MODAL-02：MAB 弹窗打开态 + dialog-layer Escape 栈——Esc 只关最上层弹窗，不冒泡离开 Campaign。 */
function useMabOpenState(onOpenChange?: (open: boolean) => void) {
  const [open, setOpen] = useState(false);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  useEscapeLayer(() => changeOpen(false), open);
  return { open, changeOpen };
}

function useMabApply(campaignId: string | undefined) {
  const qc = useQueryClient();
  return useMutation<MabResponse, Error, void>({
    mutationFn: () =>
      apiFetch<MabResponse>(`/api/admin/campaigns/${encodeURIComponent(campaignId!)}/mab-weights`, {
        method: "POST",
      }),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ["entity", "campaigns"] });
      notifications.show({
        title: "MAB 权重已应用",
        message: `已更新 ${data.applied == null ? data.offers : data.applied}/${data.offers} 处 offer 权重（${data.flows} 个 Flow）`,
        color: "teal",
      });
    },
    onError: (e) => {
      notifications.show({ title: "应用失败", message: e.message, color: "red" });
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
        title="多 Offer 智能调权：按近 7 天 EPC 分配流量权重"
        onClick={() => changeOpen(true)}
        data-testid="campaign-mab-open"
      >
        MAB 调权
      </button>
      <Modal
        opened={open}
        onClose={() => changeOpen(false)}
        // Esc 由 dialog-layer 栈顶独占，关闭 Mantine 内置 capture 监听，避免双重关闭/事件继续冒泡。
        closeOnEscape={false}
        title={`MAB 智能调权 · Campaign #${campaignId ?? ""}`}
        centered
        size={720}
        transitionProps={{ transition: "pop", duration: 180 }}
      >
        <MabDialogBody
          preview={preview}
          applying={apply.isPending}
          onClose={() => changeOpen(false)}
          onApply={() => setPendingApply(true)}
        />
      </Modal>
      <ConfirmDialog
        open={pendingApply}
        title="一键应用 MAB 推荐权重"
        message={
          preview.data
            ? `把推荐权重应用到 ${preview.data.flows} 个 Flow 的 ${preview.data.offers} 个 Offer？此操作会立即改写线上流量分配。`
            : "把推荐权重应用到该 Campaign 关联的 Flow offer 池？此操作会立即改写线上流量分配。"
        }
        confirmLabel="应用权重"
        tone="danger"
        busy={apply.isPending}
        onCancel={() => setPendingApply(false)}
        onConfirm={() => {
          setPendingApply(false);
          apply.mutate();
        }}
      />
    </>
  );
}
