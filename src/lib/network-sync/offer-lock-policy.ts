/**
 * offer-lock-policy.ts —— #1871 Phase 2：联盟 Offer 同步字段锁与熔断单一真相源（SSOT）。
 *
 * 统一收敛两套同步引擎（CSV/JSON connector `offer-sync.ts` 与 PartnerBoost/Impact API `sync-engine.ts`）
 * 对本地人工修改的保护语义：
 * - 同时尊重 `status_source = 'manual'` 与 `sync_locked_fields` JSON 数组；
 * - 统一 0-offer 熔断判定（上游返回空列表且本地存在 active Offer 时中止同步，防误停/误覆写）。
 */

export interface OfferFieldSnapshot {
  url: string;
  status: string;
  payout: number | null;
  currency: string | null;
}

export interface IncomingOfferFields {
  url: string;
  status: string;
  payout?: number | null;
  currency?: string | null;
}

export interface ResolvedOfferFieldUpdate {
  url: string;
  status: string;
  payout: number | null;
  currency: string | null;
  statusLocked: boolean;
  hasLockedFieldPreserved: boolean;
  hasWriteChanges: boolean;
}

/**
 * 合并 `sync_locked_fields`（JSON 字符串数组）与 `status_source === 'manual'`，
 * 返回统一字段锁集合，确保两套同步路径行为对称。
 */
export function parseOfferLockedFields(
  syncLockedFields: string | null | undefined,
  statusSource?: string | null,
): Set<string> {
  const locked = new Set<string>();
  if (syncLockedFields) {
    try {
      const parsed = JSON.parse(syncLockedFields);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const key = String(item).trim();
          if (key) locked.add(key);
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }
  if (statusSource === "manual") {
    locked.add("status");
  }
  return locked;
}

/** 统一 0-offer 熔断条件：上游返回 0 条且本地仍有活跃 Offer 时触发熔断保护。 */
export function hasZeroOfferCircuitTrip(fetchedCount: number, hasActiveOffers: boolean): boolean {
  return fetchedCount === 0 && hasActiveOffers;
}

function pickUnlocked<T>(isLocked: boolean, existingVal: T, incomingVal: T): { value: T; preserved: boolean } {
  if (isLocked) return { value: existingVal, preserved: incomingVal !== existingVal };
  return { value: incomingVal, preserved: false };
}

/**
 * 按统一字段锁计算更新后的核心字段，并判断是否需要执行 D1 写操作（避免无意义空写）。
 */
export function resolveSyncedOfferFields(
  existing: OfferFieldSnapshot,
  incoming: IncomingOfferFields,
  locked: ReadonlySet<string>,
): ResolvedOfferFieldUpdate {
  const statusLocked = locked.has("status");
  const incomingPayout = incoming.payout === undefined ? existing.payout : incoming.payout;
  const incomingCurrency = incoming.currency === undefined ? existing.currency : incoming.currency;

  const url = pickUnlocked(locked.has("url"), existing.url, incoming.url);
  const status = pickUnlocked(statusLocked, existing.status, incoming.status);
  const payout = pickUnlocked(locked.has("payout"), existing.payout, incomingPayout);
  const currency = pickUnlocked(locked.has("currency"), existing.currency, incomingCurrency);

  const hasLockedFieldPreserved = url.preserved || status.preserved || payout.preserved || currency.preserved;
  const hasWriteChanges =
    url.value !== existing.url ||
    status.value !== existing.status ||
    payout.value !== existing.payout ||
    currency.value !== existing.currency;

  return {
    url: url.value,
    status: status.value,
    payout: payout.value,
    currency: currency.value,
    statusLocked,
    hasLockedFieldPreserved,
    hasWriteChanges,
  };
}
