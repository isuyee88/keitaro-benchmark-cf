// #1185：Campaign Offer 池纯逻辑（归一化/移动/删除/脏签名/错误分类）从组件拆出，便于单测与体积门禁。
import { ApiError } from "./api";

export interface CampaignOfferPoolItem {
  offerId: string;
  isPrimary: boolean;
  sortOrder: number;
  offerName?: string | null;
  offerUrl?: string | null;
  state?: string | null;
}

export interface OfferSummaryRow {
  id: number | string;
  name?: string | null;
  url?: string | null;
  state?: string | null;
}

/** 多选变化后重建草稿：保留既有主 Offer/名称，未指定主 Offer 时把首项设为主。 */
export function normalizePoolSelection(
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

/** 上移/下移（越界保持原样），重排后回写 sortOrder。 */
export function movePoolItem(prev: CampaignOfferPoolItem[], idx: number, delta: -1 | 1): CampaignOfferPoolItem[] {
  const target = idx + delta;
  if (target < 0 || target >= prev.length) return prev;
  const copy = [...prev];
  const [moved] = copy.splice(idx, 1);
  copy.splice(target, 0, moved);
  return copy.map((p, i) => ({ ...p, sortOrder: i }));
}

/** 移除 Offer；仍有剩余项且主 Offer被移除时，把首项升为主。 */
export function removePoolItem(prev: CampaignOfferPoolItem[], offerId: string): CampaignOfferPoolItem[] {
  const next = prev.filter((p) => p.offerId !== offerId);
  if (next.length > 0 && !next.some((p) => p.isPrimary)) next[0] = { ...next[0], isPrimary: true };
  return next;
}

/** 语义脏检查：只比较 Offer 集合、主 Offer 与顺序，不因名称/URL 元数据回填误判为脏。 */
export function poolSignature(items: CampaignOfferPoolItem[]): string {
  return JSON.stringify(
    [...items]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => [item.offerId, Boolean(item.isPrimary), item.sortOrder]),
  );
}

/** 保存失败文案 key：409 冲突、400 校验各有可操作提示，其余走安全兜底。 */
export function saveErrorKey(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) return "offerPool.saveConflict";
  if (error instanceof ApiError && error.status === 400) return "offerPool.saveInvalid";
  return "offerPool.saveFailed";
}
