import { useContext, useState } from "react";
import { Badge, Button, Drawer, MultiSelect, Radio } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import { DialogDepth, layerZIndex, popupZIndex } from "../lib/dialog-layer";

export interface CampaignOfferPoolItem {
  offerId: string;
  isPrimary: boolean;
  sortOrder: number;
  offerName?: string | null;
  offerUrl?: string | null;
  state?: string | null;
}

interface OfferSummaryRow {
  id: number | string;
  name?: string | null;
  url?: string | null;
  state?: string | null;
}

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

function normalizePoolSelection(
  prev: CampaignOfferPoolItem[],
  nextIds: string[],
  offersById: Map<string, OfferSummaryRow>,
): CampaignOfferPoolItem[] {
  const prevById = new Map(prev.map((p) => [p.offerId, p]));
  const items = nextIds.map((oid, idx) => {
    const existing = prevById.get(oid);
    const meta = offersById.get(oid);
    return {
      offerId: oid,
      isPrimary: existing?.isPrimary ?? false,
      sortOrder: idx,
      offerName: existing?.offerName ?? meta?.name ?? null,
      offerUrl: existing?.offerUrl ?? meta?.url ?? null,
    };
  });
  if (items.length > 0 && !items.some((i) => i.isPrimary)) {
    items[0] = { ...items[0], isPrimary: true };
  }
  return items;
}

function movePoolItem(prev: CampaignOfferPoolItem[], idx: number, delta: -1 | 1): CampaignOfferPoolItem[] {
  const target = idx + delta;
  if (target < 0 || target >= prev.length) return prev;
  const copy = [...prev];
  const [moved] = copy.splice(idx, 1);
  copy.splice(target, 0, moved);
  return copy.map((p, i) => ({ ...p, sortOrder: i }));
}

function removePoolItem(prev: CampaignOfferPoolItem[], offerId: string): CampaignOfferPoolItem[] {
  const next = prev.filter((p) => p.offerId !== offerId);
  if (next.length > 0 && !next.some((p) => p.isPrimary)) next[0] = { ...next[0], isPrimary: true };
  return next;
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
  onSave: () => void;
}) {
  const depth = useContext(DialogDepth) + 1;
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="right"
      size="lg"
      zIndex={layerZIndex(depth)}
      title={`Campaign #${campaignId} Offer 池管理`}
      data-testid="campaign-offer-pool-drawer"
    >
      <DialogDepth.Provider value={depth}>
        <div className="space-y-4">
          <MultiSelect
            label="选择关联 Offers"
            placeholder="搜索或选择 Offer"
            searchable
            clearable
            comboboxProps={{ zIndex: popupZIndex(depth) }}
            data={allOffers.map((o) => ({ value: String(o.id), label: `#${o.id} ${o.name ?? "Unnamed"}` }))}
            value={draft.map((d) => d.offerId)}
            onChange={(nextIds) => setDraft((prev) => normalizePoolSelection(prev, nextIds, offersById))}
          />
          <OfferPoolDraftList draft={draft} offersById={offersById} setDraft={setDraft} />
          {Boolean(error) && (
            <p role="alert" className="text-xs text-[var(--tc-neg)]">
              {(error as Error).message}
            </p>
          )}
          <div className="flex justify-end gap-2 border-t border-[var(--tc-border)] pt-3">
            <Button type="button" variant="default" onClick={onClose}>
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
        </div>
      </DialogDepth.Provider>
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
        onSave={() => saveMut.mutate(draft)}
      />
    </>
  );
}
