import { useContext, useState } from "react";
import { Badge, Button, Drawer, Radio } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";
import {
  movePoolItem,
  normalizePoolSelection,
  poolSignature,
  removePoolItem,
  saveErrorKey,
  type CampaignOfferPoolItem,
  type OfferSummaryRow,
} from "../lib/campaign-offer-pool";
import { DialogDepth, closeIntent, layerZIndex } from "../lib/dialog-layer";
import ConfirmDialog from "./ConfirmDialog";
import StackedMultiSelect from "./StackedMultiSelect";
import { DrawerLayer } from "./TcDetailDrawer";
import { EmptyOrErrorState } from "./ui-blocks/barrel";

export type { CampaignOfferPoolItem };

interface CampaignOfferPoolCardProps {
  campaignId: string;
  defaultOfferId?: string | null;
  onPrimaryOfferChange?: (offerId: string) => void;
}

function OfferPoolRow({
  item,
  index,
  total,
  label,
  onSetPrimary,
  onMove,
  onRemove,
}: {
  item: CampaignOfferPoolItem;
  index: number;
  total: number;
  label: string;
  onSetPrimary: () => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <div
      data-testid={`campaign-offer-pool-row-${item.offerId}`}
      className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-3 py-2"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Radio
          checked={item.isPrimary}
          onChange={onSetPrimary}
          aria-label={`设 ${label} 为主 Offer`}
          label={
            <span className="text-sm font-medium text-[var(--tc-text)]">
              #{item.offerId} {label}
            </span>
          }
        />
        {item.isPrimary && (
          <Badge size="xs" color="blue" variant="light">
            主 Offer
          </Badge>
        )}
      </div>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={index === 0}
          aria-label={`上移 ${label}`}
          onClick={() => onMove(-1)}
        >
          ↑
        </Button>
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={index === total - 1}
          aria-label={`下移 ${label}`}
          onClick={() => onMove(1)}
        >
          ↓
        </Button>
        <Button type="button" size="xs" variant="light" color="red" onClick={onRemove}>
          移除
        </Button>
      </div>
    </div>
  );
}

/** 抽屉关闭守卫：保存中忽略；语义脏草稿先确认；干净草稿直接关闭。 */
function useOfferPoolDrawerGuard(
  saving: boolean,
  draft: CampaignOfferPoolItem[],
  savedItems: CampaignOfferPoolItem[],
  onClose: () => void,
) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty = poolSignature(draft) !== poolSignature(savedItems);
  const requestClose = () => {
    const intent = closeIntent(saving, dirty);
    if (intent === "ignore") return;
    if (intent === "confirm") {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };
  const confirmClose = () => {
    setConfirmDiscard(false);
    onClose();
  };
  return { confirmDiscard, setConfirmDiscard, requestClose, confirmClose };
}

function OfferPoolLoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <EmptyOrErrorState
      kind="error"
      testId="offer-pool-load-error"
      title={t("offerPool.loadFailedTitle", { defaultValue: "Could not load the Offer pool" })}
      description={t("offerPool.loadFailedDescription", {
        defaultValue: "Offer pool or Offer options are temporarily unavailable. Retry without closing this drawer.",
      })}
      actionLabel={t("common.retry", { defaultValue: "Retry" })}
      onAction={onRetry}
    />
  );
}

function OfferPoolSaveError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p role="alert" data-testid="offer-pool-save-error" className="text-xs text-[var(--tc-neg)]">
      {t(saveErrorKey(error), { defaultValue: "Could not save the Offer pool. Check the selected Offers and retry." })}
    </p>
  );
}

function OfferPoolActions({ saving, onCancel, onSave }: { saving: boolean; onCancel: () => void; onSave: () => void }) {
  return (
    <div className="flex justify-end gap-2 border-t border-[var(--tc-border)] pt-3">
      <Button type="button" variant="default" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      <Button
        type="button"
        variant="action-primary"
        loading={saving}
        data-testid="save-offer-pool-btn"
        onClick={onSave}
      >
        保存 Offer 池
      </Button>
    </div>
  );
}

function OfferPoolDiscardConfirm({
  open,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={open}
      title={t("offerPool.discardTitle", { defaultValue: "Discard unsaved Offer pool changes?" })}
      message={t("offerPool.discardMessage", {
        defaultValue: "Your Offer pool selection has unsaved changes. Discard them and close?",
      })}
      confirmLabel={t("offerPool.discardConfirm", { defaultValue: "Discard" })}
      cancelLabel={t("offerPool.discardCancel", { defaultValue: "Keep editing" })}
      tone="danger"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

function OfferPoolDraftList({
  draft,
  offersById,
  setDraft,
}: {
  draft: CampaignOfferPoolItem[];
  offersById: Map<string, OfferSummaryRow>;
  setDraft: React.Dispatch<React.SetStateAction<CampaignOfferPoolItem[]>>;
}) {
  if (draft.length === 0) {
    return <p className="text-xs text-[var(--tc-muted)]">当前未选择任何 Offer，保存后将清空 Offer 池。</p>;
  }
  return (
    <div className="space-y-2">
      {draft.map((item, idx) => (
        <OfferPoolRow
          key={item.offerId}
          item={item}
          index={idx}
          total={draft.length}
          label={item.offerName ?? offersById.get(item.offerId)?.name ?? `Offer #${item.offerId}`}
          onSetPrimary={() => setDraft((prev) => prev.map((p) => ({ ...p, isPrimary: p.offerId === item.offerId })))}
          onMove={(delta) => setDraft((prev) => movePoolItem(prev, idx, delta))}
          onRemove={() => setDraft((prev) => removePoolItem(prev, item.offerId))}
        />
      ))}
    </div>
  );
}

// Esc 由 dialog-layer 栈顶独占（DrawerLayer 的 useDialogLayer）；嵌套 MultiSelect 展开时先由
// StackedMultiSelect 的 popup 层消费。关闭 Mantine 自带 capture listener，避免抢关外层。
function OfferPoolDrawer({
  opened,
  onClose,
  campaignId,
  draft,
  setDraft,
  allOffers,
  offersById,
  saving,
  error,
  savedItems,
  loadError,
  onRetryLoad,
  onSave,
}: {
  opened: boolean;
  onClose: () => void;
  campaignId: string;
  draft: CampaignOfferPoolItem[];
  setDraft: React.Dispatch<React.SetStateAction<CampaignOfferPoolItem[]>>;
  allOffers: OfferSummaryRow[];
  offersById: Map<string, OfferSummaryRow>;
  saving: boolean;
  error: unknown;
  savedItems: CampaignOfferPoolItem[];
  loadError: unknown;
  onRetryLoad: () => void;
  onSave: () => void;
}) {
  const { t } = useTranslation();
  const depth = useContext(DialogDepth) + 1;
  const { confirmDiscard, setConfirmDiscard, requestClose, confirmClose } = useOfferPoolDrawerGuard(
    saving,
    draft,
    savedItems,
    onClose,
  );
  return (
    <Drawer
      opened={opened}
      onClose={requestClose}
      position="right"
      size="lg"
      zIndex={layerZIndex(depth)}
      title={`Campaign #${campaignId} Offer 池管理`}
      closeOnEscape={false}
      lockScroll={depth === 1}
      closeOnClickOutside={!saving}
      trapFocus
      returnFocus
      closeButtonProps={{ "aria-label": t("common.close", { defaultValue: "Close" }) }}
    >
      <DrawerLayer onClose={requestClose}>
        <div className="space-y-4" data-testid="campaign-offer-pool-drawer">
          <StackedMultiSelect
            label="选择关联 Offers"
            placeholder="搜索或选择 Offer"
            searchable
            clearable
            data-testid="offer-pool-offers-select"
            data={allOffers.map((o) => ({ value: String(o.id), label: `#${o.id} ${o.name ?? "Unnamed"}` }))}
            value={draft.map((d) => d.offerId)}
            onChange={(nextIds) => setDraft((prev) => normalizePoolSelection(prev, nextIds, offersById))}
          />
          <OfferPoolLoadError error={loadError} onRetry={onRetryLoad} />
          <OfferPoolDraftList draft={draft} offersById={offersById} setDraft={setDraft} />
          <OfferPoolSaveError error={error} />
          <OfferPoolActions saving={saving} onCancel={requestClose} onSave={onSave} />
          <OfferPoolDiscardConfirm
            open={confirmDiscard}
            onCancel={() => setConfirmDiscard(false)}
            onConfirm={confirmClose}
          />
        </div>
      </DrawerLayer>
    </Drawer>
  );
}

function useCampaignOfferPool(campaignId: string, opened: boolean, onSuccess: (primaryId?: string | null) => void) {
  const qc = useQueryClient();
  const poolQ = useQuery({
    queryKey: ["campaign-offer-pool", campaignId],
    queryFn: () =>
      apiFetch<{ ok: boolean; items: CampaignOfferPoolItem[] }>(`/api/admin/campaigns/${campaignId}/offers`),
    enabled: Boolean(campaignId),
  });
  const offersQ = useQuery({
    queryKey: ["admin-offers-pool-options"],
    queryFn: () => apiFetch<{ items?: OfferSummaryRow[] }>("/api/admin/offers?limit=500"),
    enabled: opened,
  });
  const saveMut = useMutation({
    mutationFn: (items: CampaignOfferPoolItem[]) =>
      apiFetch<{ ok: boolean; items: CampaignOfferPoolItem[]; primaryOfferId?: string | null }>(
        `/api/admin/campaigns/${campaignId}/offers`,
        {
          method: "PUT",
          body: JSON.stringify({
            items: items.map((item, idx) => ({ offerId: item.offerId, isPrimary: item.isPrimary, sortOrder: idx })),
          }),
        },
      ),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["campaign-offer-pool", campaignId] });
      void qc.invalidateQueries({ queryKey: ["entity", "campaigns", campaignId] });
      onSuccess(res.primaryOfferId);
    },
  });
  return { poolQ, offersQ, saveMut };
}

export default function CampaignOfferPoolCard({
  campaignId,
  defaultOfferId,
  onPrimaryOfferChange,
}: CampaignOfferPoolCardProps) {
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState<CampaignOfferPoolItem[]>([]);
  const { poolQ, offersQ, saveMut } = useCampaignOfferPool(campaignId, opened, (primaryOfferId) => {
    if (primaryOfferId !== undefined) onPrimaryOfferChange?.(primaryOfferId ?? "");
    setOpened(false);
  });

  const allOffers = offersQ.data?.items ?? [];
  const offersById = new Map(allOffers.map((o) => [String(o.id), o]));
  const items = poolQ.data?.items ?? [];
  const primaryItem = items.find((i) => i.isPrimary) ?? (defaultOfferId ? { offerId: defaultOfferId } : null);
  const summaryText = primaryItem
    ? `主 Offer: #${primaryItem.offerId}${"offerName" in primaryItem && primaryItem.offerName ? ` · ${primaryItem.offerName}` : ""}`
    : "暂未配置 Offer 池（可在此多选并指定主 Offer，自动同步 default_offer_id）";

  return (
    <>
      <div
        data-testid="campaign-offer-pool-card"
        className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3"
      >
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-sm font-medium text-[var(--tc-text)]">
            <span>Campaign Offer 池</span>
            <Badge size="xs" variant="light">
              {items.length} 个 Offer
            </Badge>
          </div>
          <p className="text-xs text-[var(--tc-muted)]">{summaryText}</p>
        </div>
        <Button
          type="button"
          size="xs"
          variant="default"
          data-testid="open-offer-pool-btn"
          onClick={() => {
            setDraft(items);
            setOpened(true);
          }}
        >
          管理 Offer 池
        </Button>
      </div>
      <OfferPoolDrawer
        opened={opened}
        onClose={() => setOpened(false)}
        campaignId={campaignId}
        draft={draft}
        setDraft={setDraft}
        allOffers={allOffers}
        offersById={offersById}
        saving={saveMut.isPending}
        error={saveMut.error}
        savedItems={items}
        loadError={poolQ.isError ? poolQ.error : offersQ.isError ? offersQ.error : null}
        onRetryLoad={() => {
          if (poolQ.isError) void poolQ.refetch();
          if (offersQ.isError) void offersQ.refetch();
        }}
        onSave={() => saveMut.mutate(draft)}
      />
    </>
  );
}
