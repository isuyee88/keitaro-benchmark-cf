import type { D1Database } from "@cloudflare/workers-types";
import { normalizeRedirectType, type OfferRedirectType } from "./click-response";
import { parseNetworkOfferParameters, type NetworkOfferParameter } from "./network-offer-parameters";
import { offerLandingMetadata, type OfferLandingMetadata } from "./offer-landing-metadata";
import { executeBatch, hotPathSession, prepareStmt, queryOne } from "../infra/db";

export const MAX_ALTERNATIVE_HOPS = 8;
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
  network_offer_parameters?: string | null;
  name?: string;
  values_json?: string | null;
  /** 单次 LEFT JOIN 带出的物化计数器列（缺行时为 null）。 */
  cap_total_used?: number | null;
  cap_day_key?: string | null;
  cap_day_used?: number | null;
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

const primary = (db: D1Database) => (typeof db.withSession === "function" ? hotPathSession(db) : db);
const USAGE_SQL = `SELECT o.*, n.offer_parameters AS network_offer_parameters, COUNT(c.id) AS total_used,
  COALESCE(SUM(CASE WHEN c.created_at >= ? AND c.created_at < ? THEN 1 ELSE 0 END),0) AS day_used
  FROM offers o LEFT JOIN networks n ON n.id=o.network_id AND n.status='active' AND n.archived_at IS NULL
  LEFT JOIN conversions c ON c.offer_id = CAST(o.id AS TEXT) AND c.capacity_counted = 1
  WHERE o.id = ? AND o.conversion_timezone IS ? AND o.archived_at IS NULL GROUP BY o.id`;
// #379 点击热路径的 Offer 读取（O(1)）：只读 offer 行 + 它的单个 network 参数，绝不 JOIN conversions。
// 注意 EXPLAIN QUERY PLAN 守卫不变式：热容量路径不得触碰 conversions 表（那是配额守卫）。
// 与原来的 USAGE_LITE_SQL 相比去掉 `o.conversion_timezone IS ?` 守卫——单次读取内不存在时区切换竞态。
// #perf 热路径单次往返：早期实现先读 offer 行、若 cap 开启再读计数器（两次串行 D1 往返，
// Worker 与主库跨区时每次都是数十毫秒）。改为一条 LEFT JOIN 同时取回两者，cap 开关都只花一次往返；
// 计数器缺行时三列为 NULL，语义与 `counter?.x ?? 0` 等价。
export const HOT_OFFER_SQL = `SELECT o.*, n.offer_parameters AS network_offer_parameters,
  c.total_used AS cap_total_used, c.day_key AS cap_day_key, c.day_used AS cap_day_used
FROM offers o LEFT JOIN networks n ON n.id=o.network_id AND n.status='active' AND n.archived_at IS NULL
LEFT JOIN offer_capacity_counters c ON c.offer_id = CAST(o.id AS TEXT)
WHERE o.id = ? AND o.archived_at IS NULL`;
type UsageRow = CapacityOfferRow & { total_used: number; day_used: number };

function capacityFromUsage(usage: UsageRow, window: ReturnType<typeof offerCapacityDay>): OfferCapacity {
  if (
    !Number.isSafeInteger(usage.total_used) ||
    !Number.isSafeInteger(usage.day_used) ||
    usage.day_used < 0 ||
    usage.total_used < usage.day_used
  )
    throw new Error("Offer capacity unavailable");
  const dailyLimit = cap(usage.daily_cap);
  const totalLimit = cap(usage.total_cap);
  const enabled = usage.conversion_cap_enabled === 1;
  return {
    offerId: String(usage.id),
    enabled,
    timezone: usage.conversion_timezone || "UTC",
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
}

/** One batched read for a list page; each VALUES block stays within D1's 100 bound-variable limit. */
export async function readOfferCapacities(
  db: D1Database,
  rows: readonly Record<string, unknown>[],
  nowMs = Date.now(),
) {
  if (rows.length > 500) throw new Error("Offer capacity page too large");
  const windows = new Map<string, ReturnType<typeof offerCapacityDay>>();
  const ids = new Set<string>();
  const subjects = rows.map((row) => {
    const id = String(row.id ?? "");
    if (
      !id ||
      id.length > 128 ||
      ids.has(id) ||
      (row.conversion_timezone != null && typeof row.conversion_timezone !== "string")
    )
      throw new Error("Invalid Offer capacity target");
    ids.add(id);
    const timezone = (row.conversion_timezone as string | null) || "UTC";
    const window = windows.get(timezone) ?? offerCapacityDay(timezone, nowMs);
    windows.set(timezone, window);
    return { id, timezone: row.conversion_timezone ?? null, window };
  });
  const session = primary(db);
  const statements = [];
  for (let offset = 0; offset < subjects.length; offset += 24) {
    const chunk = subjects.slice(offset, offset + 24);
    statements.push(
      prepareStmt(
        session,
        `WITH requested(since,until,id,timezone) AS (VALUES ${chunk.map(() => "(?,?,?,?)").join(",")})
          SELECT o.*, COUNT(c.id) AS total_used,
          COALESCE(SUM(CASE WHEN c.created_at >= r.since AND c.created_at < r.until THEN 1 ELSE 0 END),0) AS day_used
          FROM requested r JOIN offers o ON o.id = r.id AND o.conversion_timezone IS r.timezone
          LEFT JOIN conversions c ON c.offer_id = CAST(o.id AS TEXT) AND c.capacity_counted = 1
          WHERE o.archived_at IS NULL GROUP BY o.id`,
        chunk.flatMap((subject) => [subject.window.since, subject.window.until, subject.id, subject.timezone]),
      ),
    );
  }
  const capacities = new Map<string, OfferCapacity>();
  if (!statements.length) return capacities;
  const results = await executeBatch<UsageRow>(session, statements);
  for (const result of results) {
    if (!result.success || !Array.isArray(result.results)) throw new Error("Offer capacity unavailable");
    for (const row of result.results) {
      const window = windows.get(row.conversion_timezone || "UTC");
      if (!window || capacities.has(String(row.id))) throw new Error("Offer capacity unavailable");
      capacities.set(String(row.id), capacityFromUsage(row, window));
    }
  }
  return capacities;
}

async function loadCapacity(db: D1Database, offerId: string, nowMs: number, skipCounts = false) {
  // #379 点击热路径：换代全量扫描为 O(1) 读——offer 行 + 物化计数器行，绝不扫 conversions。
  // 该分支被 resolveCapacityOffer（点击分流）调用；EXPLAIN QUERY PLAN 守卫要求热路径不触碰 conversions 表。
  if (skipCounts) {
    const session = primary(db);
    // 单次往返：offer 行 + network 参数 + 物化计数器（LEFT JOIN 一次取回，见 HOT_OFFER_SQL 注释）。
    const hot = await queryOne<CapacityOfferRow>(session, HOT_OFFER_SQL, [offerId]);
    if (!hot) return null;
    const timezone = hot.conversion_timezone || "UTC";
    const window = offerCapacityDay(timezone, nowMs);
    // #379 P0.5：未开 cap 时点击路径用量恒 0（不读计数器、不碰 conversions）。后台展示仍走带计数路径。
    if (hot.conversion_cap_enabled !== 1) {
      return { row: hot, capacity: capacityFromUsage({ ...hot, total_used: 0, day_used: 0 }, window) };
    }
    // 已开 cap：计数器行已随上面的 LEFT JOIN 一并取回（counter 缺行 → 三列 NULL → 按 0 计）。
    // day_key 与当前民事日一致时才采用 day_used。
    const usage: UsageRow = {
      ...hot,
      total_used: hot.cap_total_used ?? 0,
      // 计数器只留"最近一天"；非当天的一天按 0 计（当天有真实转化会由递增把 day_key 拉回今天）。
      day_used: hot.cap_day_key === window.localDate ? (hot.cap_day_used ?? 0) : 0,
    };
    return { row: hot, capacity: capacityFromUsage(usage, window) };
  }
  const row = await queryOne<CapacityOfferRow>(
    primary(db),
    "SELECT id,url,status,archived_at,conversion_cap_enabled,daily_cap,total_cap,conversion_timezone,alternative_offer_id,redirect_type FROM offers WHERE id = ? AND archived_at IS NULL",
    [offerId],
  );
  if (!row) return null;
  const timezone = row.conversion_timezone || "UTC";
  const window = offerCapacityDay(timezone, nowMs);
  // 后台/管理端读取保留 conversions 全量聚合（准确），不做任何物化折损。
  // #379 P0.5：conversion_cap_enabled!==1 时 exhausted 恒为 false（capacityFromUsage 依 enabled 判定），
  // 仍走 USAGE_SQL 以对后台/展示给出真实用量。
  const usage = await queryOne<UsageRow>(primary(db), USAGE_SQL, [
    window.since,
    window.until,
    offerId,
    row.conversion_timezone,
  ]);
  if (!usage) throw new Error("Offer capacity unavailable");
  const capacity = capacityFromUsage(usage, window);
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
export async function resolveCapacityOffer(
  db: D1Database,
  offerId: string,
  nowMs = Date.now(),
): Promise<
  | (OfferLandingMetadata & {
      offerId: string;
      url: string;
      status?: string;
      redirectType: OfferRedirectType;
      networkOfferParameters?: NetworkOfferParameter[];
      capacity: OfferCapacity;
    })
  | null
> {
  const seen = new Set<string>();
  for (let hop = 0; hop < MAX_ALTERNATIVE_HOPS && offerId && !seen.has(offerId); hop++) {
    seen.add(offerId);
    // 点击交付只判 exhausted；未开 cap 时跳过 conversions 聚合（P0.5）。后台用量展示走 readOfferCapacity(s)。
    const loaded = await loadCapacity(db, offerId, nowMs, true);
    if (!loaded || loaded.row.archived_at || loaded.row.status !== "active") return null;
    if (!loaded.capacity.exhausted)
      return {
        ...offerLandingMetadata(loaded.row),
        offerId: String(loaded.row.id),
        url: loaded.row.url,
        status: loaded.row.status,
        redirectType: normalizeRedirectType(loaded.row.redirect_type),
        networkOfferParameters: parseNetworkOfferParameters(loaded.row.network_offer_parameters),
        capacity: loaded.capacity,
      };
    offerId = loaded.row.alternative_offer_id || "";
  }
  return null;
}
