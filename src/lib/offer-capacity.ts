import type { D1Database } from "@cloudflare/workers-types";
import { normalizeRedirectType } from "./click-response";

const MAX_ALTERNATIVE_HOPS = 8;
const DAY_MS = 86_400_000;

export interface OfferCapacity {
  offerId: string;
  enabled: boolean;
  exhausted: boolean;
  timezone: string;
  day: {
    localDate: string;
    since: string;
    until: string;
    used: number;
    limit: number | null;
    remaining: number | null;
  };
  total: { used: number; limit: number | null; remaining: number | null };
}

interface CapacityOfferRow {
  id: number | string;
  url: string;
  status: string;
  archived_at: string | null;
  conversion_cap_enabled: number;
  daily_cap: number | null;
  total_cap: number | null;
  conversion_timezone: string | null;
  alternative_offer_id: string | null;
  redirect_type: string;
}

/** Civil dates stay ordered across DST; find their actual UTC boundaries without assuming 24-hour days. */
export function offerCapacityDay(timezone: string, nowMs = Date.now()) {
  if (!Number.isFinite(nowMs) || !timezone || timezone.length > 64)
    throw new Error("Invalid capacity clock or timezone");
  const formatter = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const dateAt = (ms: number) => {
    const parts = formatter.formatToParts(ms);
    return ["year", "month", "day"].map((key) => parts.find((p) => p.type === key)!.value).join("-");
  };
  const localDate = dateAt(nowMs);
  const [year, month, day] = localDate.split("-").map(Number);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  const start = (date: string) => {
    let low = Math.floor(nowMs) - 2 * DAY_MS;
    let high = Math.floor(nowMs) + 2 * DAY_MS;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (dateAt(middle) < date) low = middle + 1;
      else high = middle;
    }
    return new Date(low).toISOString();
  };
  return { localDate, since: start(localDate), until: start(nextDate) };
}

function cap(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_000_000_000)
    throw new Error("Invalid Offer capacity");
  return value;
}

const primary = (db: D1Database) => (typeof db.withSession === "function" ? db.withSession("first-primary") : db);

async function loadCapacity(db: D1Database, offerId: string, nowMs: number) {
  const row = await primary(db)
    .prepare(
      "SELECT id,url,status,archived_at,conversion_cap_enabled,daily_cap,total_cap,conversion_timezone,alternative_offer_id,redirect_type FROM offers WHERE id = ?",
    )
    .bind(offerId)
    .first<CapacityOfferRow>();
  if (!row) return null;
  const timezone = row.conversion_timezone || "UTC";
  const window = offerCapacityDay(timezone, nowMs);
  // Read counts and current configuration together; a concurrent zone edit cannot become available zero.
  const usage = await primary(db)
    .prepare(
      `SELECT o.*, COUNT(c.id) AS total_used,
      COALESCE(SUM(CASE WHEN c.created_at >= ? AND c.created_at < ? THEN 1 ELSE 0 END),0) AS day_used
     FROM offers o LEFT JOIN conversions c ON c.offer_id = CAST(o.id AS TEXT) AND c.capacity_counted = 1
     WHERE o.id = ? AND o.conversion_timezone IS ? GROUP BY o.id`,
    )
    .bind(window.since, window.until, offerId, row.conversion_timezone)
    .first<CapacityOfferRow & { total_used: number; day_used: number }>();
  if (
    !usage ||
    !Number.isSafeInteger(usage.total_used) ||
    !Number.isSafeInteger(usage.day_used) ||
    usage.day_used < 0 ||
    usage.total_used < usage.day_used
  )
    throw new Error("Offer capacity unavailable");
  const dailyLimit = cap(usage.daily_cap);
  const totalLimit = cap(usage.total_cap);
  const enabled = usage.conversion_cap_enabled === 1;
  const capacity: OfferCapacity = {
    offerId: String(row.id),
    enabled,
    timezone,
    exhausted:
      enabled &&
      ((dailyLimit !== null && usage.day_used >= dailyLimit) ||
        (totalLimit !== null && usage.total_used >= totalLimit)),
    day: {
      ...window,
      used: usage.day_used,
      limit: dailyLimit,
      remaining: dailyLimit === null ? null : Math.max(0, dailyLimit - usage.day_used),
    },
    total: {
      used: usage.total_used,
      limit: totalLimit,
      remaining: totalLimit === null ? null : Math.max(0, totalLimit - usage.total_used),
    },
  };
  return { row: usage, capacity };
}

export async function readOfferCapacity(
  db: D1Database,
  offerId: string,
  nowMs = Date.now(),
): Promise<OfferCapacity | null> {
  return (await loadCapacity(db, offerId, nowMs))?.capacity ?? null;
}

/** Capacity is based on received conversions, not click reservations. Each Campaign shares the same Offer ledger. */
export async function resolveCapacityOffer(db: D1Database, offerId: string, nowMs = Date.now()) {
  const seen = new Set<string>();
  for (let hop = 0; hop < MAX_ALTERNATIVE_HOPS && offerId && !seen.has(offerId); hop++) {
    seen.add(offerId);
    const loaded = await loadCapacity(db, offerId, nowMs);
    if (!loaded || loaded.row.archived_at || loaded.row.status !== "active") return null;
    if (!loaded.capacity.exhausted)
      return {
        offerId: String(loaded.row.id),
        url: loaded.row.url,
        redirectType: normalizeRedirectType(loaded.row.redirect_type),
        capacity: loaded.capacity,
      };
    offerId = loaded.row.alternative_offer_id || "";
  }
  return null;
}
