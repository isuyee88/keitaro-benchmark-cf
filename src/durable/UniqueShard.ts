// UniqueShard：平数据库唯一性判定 DO。分片键 = campaignId → 同 campaign 的点击进同一实例，
// Same-key decisions and writes are queued. SQLite-backed (new_sqlite_classes).
// 判据：拆主走 ip_ua（行业默认），cookie 命中仅作 repeat 佐证、不进判重内存。
import { DurableObject } from "cloudflare:workers";
import { pickPairedRow } from "../lib/paired-visitor-binding";
import {
  bindingTtlSeconds,
  type VisitorBindingRequest,
  type VisitorBindingResult,
  type VisitorBundleBindingRequest,
  type VisitorBundleBindingResult,
} from "../lib/visitor-binding";
// 共享的三层唯一性 TTL/清理/seent 记录判据（GlobalUniqueShard 与 UniqueShard 同语义），见 ../lib/uniqueness.ts。
import {
  clampUniqueTtlMs,
  MAX_UNIQUE_KEY_TTL_MS,
  SEEN_CLEANUP_BATCH,
  SEEN_CLEANUP_INTERVAL_MS,
  validSeenRecord,
  type SeenRecord,
} from "../lib/uniqueness";

const MAX_LRU = 50_000; // 内存 LRU 上限（超出淘汰最旧）
// Limit clicks: atomic per-flow reservations. Sliding windows store per-minute buckets (≤60 / ≤1440 entries,
// independent of the cap size); all_time stores a single count.
const FLOW_CAP_PREFIX = "flow_cap:v1:";
// 名额预留凭据（可退还）：每笔 admitted 预留独立落一条 receipt，记录实际 +1 的 window/minute，
// release 据此在存储事务内对称减回并删凭据；删凭据即幂等（重复退还第二次读不到 → no-op）。
const FLOW_CAP_RES_PREFIX = "flow_cap:res:v1:";
const FLOW_CAP_WINDOW_MINUTES = { per_hour: 60, rolling_24h: 24 * 60 } as const;
const MAX_FLOW_CAP_LIMIT = 1_000_000_000;
export type FlowCapWindow = "per_hour" | "rolling_24h" | "all_time";
export interface FlowCapRequest {
  flowId: string;
  window: FlowCapWindow;
  limit: number;
}
/** All cap rows of one Flow, reserved together (all-or-nothing). */
export interface FlowCapBatchRequest {
  flowId: string;
  caps: Array<{ window: FlowCapWindow; limit: number }>;
}
export interface FlowCapResult {
  admitted: boolean;
  count: number;
  /** 可退还凭据：admitted 时非空，调用方在「转走/下游失败」时交给 releaseFlowClick 退还。 */
  reservationId: string | null;
}
export interface FlowCapReleaseRequest {
  flowId: string;
  reservationId: string;
}
export interface FlowCapReleaseResult {
  released: boolean;
}
/** 单笔预留的收据：记录本次 +1 的确切桶，release 只回退自己加的（对称、不误伤并发新增）。 */
interface FlowCapReservation {
  flowId: string;
  entries: Array<{ window: FlowCapWindow; minute: number }>;
}
const SEEN_PREFIX = "seen:v2:";
// #347 stream 层复合键前缀：expand-only 新前缀（tuple 加 flowId 维），v2 campaign 键保留读、不迁移。
const SEEN_V3_PREFIX = "seen:v3:";
// 单次批判定的候选 flow 上限：防御畸形超大 RPC；典型 campaign flow 数 <20（设计 §3 方案 A）。
const MAX_BATCH_FLOWS = 200;
const SEEN_CLEANUP_META = "seen_cleanup:v2";
const CLEANUP_BATCH = SEEN_CLEANUP_BATCH;
const SEEN_CLEANUP_PREFIXES = [SEEN_PREFIX, SEEN_V3_PREFIX, "seen_ip_ua|", "seen_bind|"] as const;
const BINDING_PREFIX = "visitor_binding:v1:";
const BINDING_META = "visitor_binding_meta:v1";
const MAX_BINDINGS = 50_000;
const BUNDLE_PREFIX = "visitor_bundle:v1:";
const BUNDLE_META = "visitor_bundle_meta:v1";
interface BundleRecord {
  generation: string;
  flowVersionId: string;
  policy: "sl" | "slo";
  landingId: string;
  offerId: string;
  expiresAt: number;
}
interface BindingRecord {
  flowId: string;
  generation: string;
  expiresAt: number;
}
interface BindingMeta {
  count: number;
  cursor: string;
}

function validRecord(value: unknown): value is BindingRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<BindingRecord>;
  return (
    typeof record.flowId === "string" &&
    typeof record.generation === "string" &&
    typeof record.expiresAt === "number" &&
    Number.isFinite(record.expiresAt)
  );
}

const bundleId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 128;
const bundleHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function validBundleRecord(value: unknown): value is BundleRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<BundleRecord>;
  return (
    bundleId(record.generation) &&
    bundleHash(record.flowVersionId) &&
    (record.policy === "sl" || record.policy === "slo") &&
    (record.landingId === "" || bundleId(record.landingId)) &&
    (record.offerId === "" || bundleId(record.offerId)) &&
    typeof record.expiresAt === "number" &&
    Number.isFinite(record.expiresAt)
  );
}

function validBundleRequest(input: VisitorBundleBindingRequest): boolean {
  const ids = (value: unknown): value is string[] =>
    Array.isArray(value) && value.length <= 50 && value.every(bundleId) && new Set(value).size === value.length;
  if (
    !input ||
    !bundleHash(input.visitorKey) ||
    !bundleId(input.generation) ||
    !bundleId(input.flowId) ||
    !bundleHash(input.flowVersionId) ||
    (input.policy !== "sl" && input.policy !== "slo") ||
    (input.stage !== "entry" && input.stage !== "cta") ||
    (input.selectionStage !== "before" && input.selectionStage !== "after") ||
    !ids(input.eligibleLandingIds) ||
    !ids(input.eligibleOfferIds) ||
    input.ttlSeconds !== bindingTtlSeconds(input.ttlSeconds)
  )
    return false;
  if (input.pairedRows !== undefined || input.rowSeed !== undefined) {
    if (
      !Number.isInteger(input.rowSeed) ||
      input.rowSeed! < 0 ||
      input.rowSeed! > 0xffff_ffff ||
      !Array.isArray(input.pairedRows) ||
      input.pairedRows.length < 1 ||
      input.pairedRows.length > 50 ||
      !input.pairedRows.every(
        (row) =>
          row &&
          (row.landingId === "" || input.eligibleLandingIds.includes(row.landingId)) &&
          input.eligibleOfferIds.includes(row.offerId) &&
          Number.isInteger(row.weight) &&
          row.weight > 0 &&
          row.weight <= 10_000,
      )
    )
      return false;
    if (
      input.stage === "cta" &&
      (input.eligibleLandingIds.length !== 1 ||
        input.proposedLandingId === "" ||
        input.eligibleLandingIds[0] !== input.proposedLandingId ||
        !input.pairedRows.every((row) => row.landingId === input.proposedLandingId) ||
        (input.selectionStage === "before" && input.eligibleOfferIds.length !== 1))
    )
      return false;
    const proposed = pickPairedRow(input.pairedRows, input.rowSeed!);
    const deferred = input.stage === "entry" && input.selectionStage === "after" && proposed.landingId !== "";
    return (
      proposed.landingId === input.proposedLandingId &&
      (deferred ? input.proposedOfferId === "" : proposed.offerId === input.proposedOfferId)
    );
  }
  if (
    input.eligibleLandingIds.length
      ? !input.eligibleLandingIds.includes(input.proposedLandingId)
      : input.proposedLandingId !== ""
  )
    return false;
  const deferred = input.stage === "entry" && input.selectionStage === "after" && input.proposedLandingId !== "";
  if (deferred) {
    if (input.eligibleOfferIds.length !== 0 || input.proposedOfferId !== "") return false;
  } else if (!input.eligibleOfferIds.length || !input.eligibleOfferIds.includes(input.proposedOfferId)) return false;
  return (
    input.stage !== "cta" ||
    (input.eligibleLandingIds.length === 1 &&
      input.proposedLandingId !== "" &&
      (input.selectionStage !== "before" || input.eligibleOfferIds.length === 1))
  );
}

interface UniqueResult {
  isUnique: boolean;
  // 命中判定依据（"ip"/"ip_ua"；cookie 佐证只影响 repeat 置信，不改变 isUnique）
  dupe: string;
}

interface ShardState {
  campaignId: string;
}

export class UniqueShard extends DurableObject {
  private state: ShardState;
  // Only opaque keys live in memory or new durable records.
  private lru: Map<string, SeenRecord> = new Map();
  // Same-key calls wait; unrelated visitor/bind keys run independently.
  private keyQueues: Map<string, Promise<void>> = new Map();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 每实例只存一份 campaignId（用其命名分片时写入，作为持久化标记/扩展点）
    this.state = { campaignId: (ctx.id as unknown as { name?: string }).name || "" };
  }

  private touch(key: string, record: SeenRecord): void {
    this.lru.delete(key);
    this.lru.set(key, record);
    if (this.lru.size > MAX_LRU) {
      const oldest = this.lru.keys().next().value;
      if (oldest !== undefined) this.lru.delete(oldest);
    }
  }

  private lruHit(key: string, now: number): boolean {
    const stored = this.lru.get(key);
    if (stored === undefined) return false;
    if (now >= stored.expiresAt) {
      this.lru.delete(key);
      return false;
    }
    // 固定窗口：命中仅提升淘汰序，不续期（与下方 storage 分支「从记录时间起算」一致，
    // 也对齐 cookies_ttl 的 cookie 签发语义——滑动续期会让活跃访客永不判新）。
    this.lru.delete(key);
    this.lru.set(key, stored);
    return true;
  }

  private async seenKey(tuple: string[]): Promise<string> {
    return this.seenKeyWith(SEEN_PREFIX, tuple);
  }

  /** #347：键前缀参数化（v2 campaign 键 / v3 flow 复合键共用同一 opaque SHA-256 形态）。 */
  private async seenKeyWith(prefix: string, tuple: string[]): Promise<string> {
    const data = new TextEncoder().encode(JSON.stringify([this.state.campaignId || this.ctx.id.toString(), ...tuple]));
    const digest = await crypto.subtle.digest("SHA-256", data);
    return prefix + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  private async scheduleSeenCleanup(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + SEEN_CLEANUP_INTERVAL_MS);
  }

  /** Bounded pages only; unrelated visitor affinity records are never scanned or deleted. */
  async alarm(): Promise<void> {
    const hasRecords = await this.ctx.storage.transaction(async (txn) => {
      const meta = (await txn.get<Record<string, string>>(SEEN_CLEANUP_META)) ?? {};
      const next: Record<string, string> = {};
      let remaining = false;
      for (const prefix of SEEN_CLEANUP_PREFIXES) {
        const cursor = typeof meta[prefix] === "string" && meta[prefix].startsWith(prefix) ? meta[prefix] : undefined;
        const page = await txn.list<unknown>({ prefix, startAfter: cursor, limit: CLEANUP_BATCH });
        for (const [key, value] of page) {
          // Legacy records did not snapshot TTL; retain them for the maximum supported year.
          const expiresAt =
            prefix === SEEN_PREFIX || prefix === SEEN_V3_PREFIX
              ? validSeenRecord(value)
                ? value.expiresAt
                : 0
              : typeof value === "number" && Number.isFinite(value)
                ? value + MAX_UNIQUE_KEY_TTL_MS
                : 0;
          if (expiresAt <= Date.now()) {
            await txn.delete(key);
            this.lru.delete(key);
          } else remaining = true;
        }
        next[prefix] = page.size === CLEANUP_BATCH ? [...page.keys()][page.size - 1] : "";
        // An exhausted cursor still needs a wrapping pass before stopping.
        remaining ||= page.size === CLEANUP_BATCH || !!cursor;
      }
      if (remaining) await txn.put(SEEN_CLEANUP_META, next);
      else await txn.delete(SEEN_CLEANUP_META);
      return remaining;
    });
    if (hasRecords) await this.ctx.storage.setAlarm(Date.now() + SEEN_CLEANUP_INTERVAL_MS);
  }

  private async withKeyQueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.keyQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => (release = resolve));
    this.keyQueues.set(key, current);

    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.keyQueues.get(key) === current) this.keyQueues.delete(key);
    }
  }

  /**
   * 判定该 (ip, ua) 组合是否为新访客。
   * 语义顺序：内存 LRU 命中 → repeat；未命中查 storage → 命中也 repeat；都未命中 → unique 并写回。
   * Same-key calls share a queue so only one starts each unique window.
   * Legacy #135：opts.bindVisitors 只进判重键，不代表真实 Flow/Landing/Offer 绑定。
   * 真实 s 档 Flow 绑定由 selectVisitorFlow 独立处理；旧配置保持原判重口径：
   *   "s"   = 仅 ip_ua（默认，判定维度与旧版一致）；
   *   "sl"  = ip_ua + landing（同访客在不同 landing 维度判新）；
   *   "slo" = ip_ua + landing + offer。
   * landingId/offerId 取签发时 payload 值（决策后不回填）。opts.ttlMs 覆盖键有效期
   * （campaign.cookies_ttl 秒 ×1000；缺省回退 24h——#347 P0 对齐 Keitaro cookies_ttl 默认值）。
   */
  async isUnique(
    ip: string,
    ua: string,
    opts?: { ttlMs?: number; bindVisitors?: "s" | "sl" | "slo"; landingId?: string; offerId?: string },
  ): Promise<UniqueResult> {
    const bind = opts?.bindVisitors && opts.bindVisitors !== "s" ? opts.bindVisitors : undefined;
    const ttlMs = clampUniqueTtlMs(opts?.ttlMs);
    const dim =
      bind === "slo"
        ? `${opts?.landingId ?? ""}\0${opts?.offerId ?? ""}`
        : bind === "sl"
          ? `${opts?.landingId ?? ""}`
          : "";
    const legacyKey = bind ? `seen_bind|${bind}\0${ip}\0${ua}\0${dim}` : `seen_ip_ua|${ip}\0${ua}`;
    const tuple = bind
      ? [bind, ip, ua, opts?.landingId ?? "", ...(bind === "slo" ? [opts?.offerId ?? ""] : [])]
      : ["s", ip, ua];
    const storageKey = await this.seenKey(tuple);
    return this.withKeyQueue(storageKey, async () => {
      const now = Date.now();

      if (this.lruHit(storageKey, now)) return { isUnique: false, dupe: bind ?? "ip_ua" };
      const seen = await this.ctx.storage.get<unknown>(storageKey);
      if (validSeenRecord(seen) && seen.expiresAt > now) {
        await this.scheduleSeenCleanup();
        this.touch(storageKey, seen);
        return { isUnique: false, dupe: bind ?? "ip_ua" };
      }
      const legacy = seen === undefined ? await this.ctx.storage.get<unknown>(legacyKey) : undefined;
      const reusable = typeof legacy === "number" && Number.isFinite(legacy) && legacy + ttlMs > now;
      const firstSeen = reusable ? legacy : now;
      const record = { firstSeen, expiresAt: firstSeen + ttlMs };
      await this.scheduleSeenCleanup();
      await this.ctx.storage.put(storageKey, record);
      if (legacy !== undefined) await this.ctx.storage.delete(legacyKey);
      this.touch(storageKey, record);
      return { isUnique: !reusable, dupe: bind ?? "ip_ua" };
    });
  }

  /** 回传/清洗扩展点：显式把某个 ip_ua 标记为已见（预留给 M4 关联，本轮无调用方）。 */
  async markSeen(ip: string, ua: string): Promise<void> {
    await this.isUnique(ip, ua);
  }

  /**
   * #347 stream 层（方案 A P1）：单 RPC 批判定——campaign 键判定（写回，与 isUnique 完全同语义）
   * + 每个候选 flow 键判定（只读，不写回）。延迟预算依据：设计文档 §3 方案 A「campaign+stream
   * 合并为 1 RPC/点击（不变）」——调用方（click.ts）以本次调用替换原 isUnique 调用，热路径 0 新增跳；
   * DO 内为 O(候选 flows) 次键查询，LRU 命中近零，miss 走并发 storage.get（典型 flow 数 <20）。
   * flow 键判重的写回由调用方在选中 flow 后经 markFlowSeen 完成（waitUntil 异步，不加响应延迟）；
   * 未选中的候选 flow 不记首见（设计 §5 风险 2 契约：filter rejected 即未进 flow）。
   */
  async isUniqueBatch(
    ip: string,
    ua: string,
    opts?: {
      ttlMs?: number;
      bindVisitors?: "s" | "sl" | "slo";
      landingId?: string;
      offerId?: string;
      flows?: string[];
    },
  ): Promise<UniqueResult & { perFlow: Record<string, boolean> }> {
    const base = await this.isUnique(ip, ua, opts);
    const candidates: string[] = [];
    if (Array.isArray(opts?.flows)) {
      const seen = new Set<string>();
      for (const flowId of opts!.flows) {
        if (typeof flowId !== "string" || !flowId || flowId.length > 128 || seen.has(flowId)) continue;
        seen.add(flowId);
        candidates.push(flowId);
        if (candidates.length >= MAX_BATCH_FLOWS) break;
      }
    }
    const judged = await Promise.all(
      candidates.map(async (flowId) => {
        const key = await this.flowSeenKey(flowId, ip, ua);
        return this.withKeyQueue(key, async () => {
          const now = Date.now();
          if (this.lruHit(key, now)) return false;
          const stored = await this.ctx.storage.get<unknown>(key);
          if (validSeenRecord(stored) && stored.expiresAt > now) {
            this.touch(key, stored);
            return false;
          }
          // 只判定不写回：写回责任在 markFlowSeen（选中后），避免把未进入的 flow 记成已见。
          return true;
        });
      }),
    );
    const perFlow: Record<string, boolean> = {};
    candidates.forEach((flowId, index) => {
      perFlow[flowId] = judged[index];
    });
    return { ...base, perFlow };
  }

  /**
   * #347：选中 flow 后写回该 flow 的首见记录（seen:v3: 复合键，固定窗口不续期）。
   * 由 click.ts 经 waitUntil 异步调用——不在响应热路径上（设计 §3 方案 A 的延迟预算：
   * campaign+stream 合并 1 RPC/点击，0 新增跳）；对存活记录幂等（并发写回收敛到同一首见）。
   */
  async markFlowSeen(flowId: string, ip: string, ua: string, opts?: { ttlMs?: number }): Promise<void> {
    // 防御：非法 ID 静默忽略（异步路径无响应可失败；与 isUnique 的宽容 opts 语义一致）。
    if (typeof flowId !== "string" || !flowId || flowId.length > 128) return;
    const ttlMs = clampUniqueTtlMs(opts?.ttlMs);
    const key = await this.flowSeenKey(flowId, ip, ua);
    await this.withKeyQueue(key, async () => {
      const now = Date.now();
      if (this.lruHit(key, now)) return;
      const stored = await this.ctx.storage.get<unknown>(key);
      if (validSeenRecord(stored) && stored.expiresAt > now) {
        this.touch(key, stored);
        return;
      }
      const record = { firstSeen: now, expiresAt: now + ttlMs };
      await this.scheduleSeenCleanup();
      await this.ctx.storage.put(key, record);
      this.touch(key, record);
    });
  }

  private flowSeenKey(flowId: string, ip: string, ua: string): Promise<string> {
    return this.seenKeyWith(SEEN_V3_PREFIX, ["f", flowId, ip, ua]);
  }

  /** One RPC + one transaction: validate/reuse/select/renew, including bounded expiry cleanup. */
  /**
   * Limit clicks: reserve one click for a Flow against every cap row it has, all-or-nothing.
   * One call, one transaction, serialized per Flow: a later row's denial never consumes an earlier
   * row's slot, and N concurrent clicks against cap K admit exactly K.
   */
  async reserveFlowClick(input: FlowCapRequest | FlowCapBatchRequest): Promise<FlowCapResult> {
    const flowId = input?.flowId;
    const caps: Array<{ window: FlowCapWindow; limit: number }> =
      input && "caps" in input ? input.caps : input ? [{ window: input.window, limit: input.limit }] : [];
    if (
      typeof flowId !== "string" ||
      flowId.length === 0 ||
      flowId.length > 128 ||
      !Array.isArray(caps) ||
      caps.length === 0 ||
      caps.length > 16 ||
      !caps.every(
        (cap) =>
          cap &&
          ["per_hour", "rolling_24h", "all_time"].includes(cap.window) &&
          Number.isSafeInteger(cap.limit) &&
          cap.limit >= 1 &&
          cap.limit <= MAX_FLOW_CAP_LIMIT,
      )
    ) {
      throw new Error("Invalid flow cap request");
    }
    return this.withKeyQueue(`${FLOW_CAP_PREFIX}${flowId}`, () =>
      this.ctx.storage.transaction(async (txn) => {
        const minute = Math.floor(Date.now() / 60_000);
        const windows = [...new Set(caps.map((cap) => cap.window))];
        const state = new Map<FlowCapWindow, { key: string; count: number; buckets: Array<[number, number]> }>();
        for (const window of windows) {
          const key = `${FLOW_CAP_PREFIX}${window}:${flowId}`;
          const stored = await txn.get<unknown>(key);
          if (window === "all_time") {
            const count = Number.isSafeInteger(stored) && (stored as number) >= 0 ? (stored as number) : 0;
            state.set(window, { key, count, buckets: [] });
            continue;
          }
          const oldest = minute - FLOW_CAP_WINDOW_MINUTES[window];
          const buckets = (Array.isArray(stored) ? stored : []).filter(
            (b): b is [number, number] =>
              Array.isArray(b) && Number.isSafeInteger(b[0]) && b[0] > oldest && Number.isSafeInteger(b[1]) && b[1] > 0,
          );
          state.set(window, { key, count: buckets.reduce((sum, [, n]) => sum + n, 0), buckets });
        }
        // Check every row first; only if all have room is any slot consumed.
        const full = caps.find((cap) => state.get(cap.window)!.count >= cap.limit);
        if (full) return { admitted: false, count: state.get(full.window)!.count, reservationId: null };
        // 预留凭据在成功写入名额的同一事务里落盘：原子一致（名额 +1 与 receipt 同生共死）。
        const reservationId = crypto.randomUUID();
        const entries: Array<{ window: FlowCapWindow; minute: number }> = [];
        let count = 0;
        for (const [window, entry] of state) {
          if (window === "all_time") {
            await txn.put(entry.key, entry.count + 1);
            entries.push({ window, minute: 0 });
          } else {
            const last = entry.buckets.at(-1);
            if (last && last[0] === minute) last[1] += 1;
            else entry.buckets.push([minute, 1]);
            await txn.put(entry.key, entry.buckets);
            entries.push({ window, minute });
          }
          count = Math.max(count, entry.count + 1);
        }
        await txn.put(`${FLOW_CAP_RES_PREFIX}${reservationId}`, { flowId, entries } satisfies FlowCapReservation);
        return { admitted: true, count, reservationId };
      }),
    );
  }

  /**
   * Limit clicks: symmetric refund of one reservation. Runs inside the same per-flow queue as
   * reserveFlowClick and a storage transaction, so a release can never interleave with a concurrent
   * reserve on the same counter. Idempotent: the receipt is deleted in the same transaction that
   * decrements, so a repeated release finds no receipt and is a no-op (returns released:false).
   * Sliding-window entries refund only the exact minute bucket they incremented; buckets that already
   * rolled out of the window are intentionally left alone (the window drop already reduced the count).
   */
  async releaseFlowClick(input: FlowCapReleaseRequest): Promise<FlowCapReleaseResult> {
    if (
      !input ||
      typeof input.flowId !== "string" ||
      input.flowId.length === 0 ||
      input.flowId.length > 128 ||
      typeof input.reservationId !== "string" ||
      input.reservationId.length === 0 ||
      input.reservationId.length > 128
    ) {
      throw new Error("Invalid flow cap release request");
    }
    return this.withKeyQueue(`${FLOW_CAP_PREFIX}${input.flowId}`, () =>
      this.ctx.storage.transaction(async (txn) => {
        const receiptKey = `${FLOW_CAP_RES_PREFIX}${input.reservationId}`;
        const receipt = await txn.get<FlowCapReservation>(receiptKey);
        if (!receipt) return { released: false };
        // 防御：凭据与 flow 不符说明调用方把不同 flow 的凭据交叉退还，宁可拒绝也不动别人的名额。
        if (receipt.flowId !== input.flowId) throw new Error("Flow cap release mismatch");
        for (const entry of receipt.entries) {
          const capKey = `${FLOW_CAP_PREFIX}${entry.window}:${receipt.flowId}`;
          if (entry.window === "all_time") {
            const stored = await txn.get<unknown>(capKey);
            const count = Number.isSafeInteger(stored) && (stored as number) > 0 ? (stored as number) : 0;
            if (count > 0) await txn.put(capKey, count - 1);
            else await txn.delete(capKey);
          } else {
            const stored = await txn.get<unknown>(capKey);
            const buckets = (Array.isArray(stored) ? stored : []) as Array<[number, number]>;
            const next = buckets
              .map(([m, n]) => (m === entry.minute ? ([m, n - 1] as [number, number]) : ([m, n] as [number, number])))
              .filter(([, n]) => Number.isSafeInteger(n) && n > 0);
            if (next.length) await txn.put(capKey, next);
            else await txn.delete(capKey);
          }
        }
        await txn.delete(receiptKey);
        return { released: true };
      }),
    );
  }

  async selectVisitorFlow(input: VisitorBindingRequest): Promise<VisitorBindingResult> {
    const validId = (value: unknown): value is string =>
      typeof value === "string" && value.length > 0 && value.length <= 128;
    if (
      !input ||
      !/^[a-f0-9]{64}$/.test(input.visitorKey) ||
      !validId(input.generation) ||
      !Array.isArray(input.eligibleFlowIds) ||
      input.eligibleFlowIds.length > 10_000 ||
      !input.eligibleFlowIds.every(validId) ||
      (input.newFlowId !== null && !input.eligibleFlowIds.includes(input.newFlowId)) ||
      input.ttlSeconds !== bindingTtlSeconds(input.ttlSeconds)
    ) {
      throw new Error("Invalid visitor binding request");
    }
    // The shared count/cursor also belongs to this queue; uniqueness retains its independent per-key queues.
    return this.withKeyQueue(BINDING_META, async () => {
      const result = await this.ctx.storage.transaction(async (txn) => {
        const now = Date.now();
        const storageKey = `${BINDING_PREFIX}${input.visitorKey}`;
        const storedMeta = await txn.get<BindingMeta>(BINDING_META);
        const meta = storedMeta ?? { count: 0, cursor: "" };
        if (
          !Number.isInteger(meta.count) ||
          meta.count < 0 ||
          meta.count > MAX_BINDINGS ||
          typeof meta.cursor !== "string"
        ) {
          throw new Error("Invalid visitor binding metadata");
        }
        const stored = await txn.get<unknown>(storageKey);
        const expired = await txn.list<unknown>({
          prefix: BINDING_PREFIX,
          startAfter: meta.cursor || undefined,
          limit: CLEANUP_BATCH,
        });
        const deletions = [...expired]
          .filter(([, value]) => !validRecord(value) || value.expiresAt <= now)
          .map(([key]) => key);
        const removedCurrent = deletions.includes(storageKey);
        const count = Math.max(0, meta.count - deletions.length);
        const cursor = expired.size < CLEANUP_BATCH ? "" : [...expired.keys()][expired.size - 1];
        const reusable =
          validRecord(stored) &&
          stored.expiresAt > now &&
          stored.generation === input.generation &&
          input.eligibleFlowIds.includes(stored.flowId);
        const flowId = reusable ? stored.flowId : input.newFlowId;
        const existed = stored !== undefined && !removedCurrent;
        const capacityExceeded = !!flowId && !existed && count >= MAX_BINDINGS;
        // All related writes are in the same storage transaction. An error cannot leave count and records apart.
        for (const key of deletions) await txn.delete(key);
        if (flowId && !capacityExceeded) {
          await txn.put(storageKey, {
            flowId,
            generation: input.generation,
            expiresAt: now + input.ttlSeconds * 1000,
          } satisfies BindingRecord);
        } else if (!flowId && existed) {
          await txn.delete(storageKey);
        }
        await txn.put(BINDING_META, {
          count: count + (flowId && !existed && !capacityExceeded ? 1 : !flowId && existed ? -1 : 0),
          cursor,
        } satisfies BindingMeta);
        return { flowId, capacityExceeded };
      });
      // Commit cleanup/cursor even when full, so later pages can free expired capacity.
      if (result.capacityExceeded) throw new Error("Visitor binding capacity exceeded");
      return { flowId: result.flowId };
    });
  }

  /** Only eligible pool IDs are sticky. Historical CTA requests cannot replace a newer entry's bundle. */
  async selectVisitorBundle(input: VisitorBundleBindingRequest): Promise<VisitorBundleBindingResult> {
    if (!validBundleRequest(input)) throw new Error("Invalid visitor bundle request");
    const proposed = { landingId: input.proposedLandingId, offerId: input.proposedOfferId };
    // sl has no target to retain when this Flow has no eligible Landing.
    if (
      input.policy === "sl" &&
      (input.pairedRows ? !input.pairedRows.some((row) => row.landingId) : input.proposedLandingId === "")
    )
      return proposed;
    // A Before capability already fixes its Offer; sl never binds Offers at CTA.
    if (input.stage === "cta" && (input.selectionStage === "before" || input.policy === "sl")) return proposed;
    return this.withKeyQueue(BUNDLE_META, async () => {
      const result = await this.ctx.storage.transaction(async (txn) => {
        const now = Date.now();
        const storageKey = `${BUNDLE_PREFIX}${input.visitorKey}:${encodeURIComponent(input.flowId)}`;
        const stored = await txn.get<unknown>(storageKey);
        const reusable =
          validBundleRecord(stored) &&
          stored.expiresAt > now &&
          stored.generation === input.generation &&
          stored.policy === input.policy &&
          stored.flowVersionId === input.flowVersionId;
        if (input.stage === "cta" && (!reusable || stored.landingId !== input.proposedLandingId))
          return { ...proposed, capacityExceeded: false };
        const meta = (await txn.get<BindingMeta>(BUNDLE_META)) ?? { count: 0, cursor: "" };
        if (
          !Number.isInteger(meta.count) ||
          meta.count < 0 ||
          meta.count > MAX_BINDINGS ||
          typeof meta.cursor !== "string" ||
          meta.cursor.length > 1024 ||
          (meta.cursor !== "" && !meta.cursor.startsWith(BUNDLE_PREFIX))
        )
          throw new Error("Invalid visitor bundle metadata");
        const page = await txn.list<unknown>({
          prefix: BUNDLE_PREFIX,
          startAfter: meta.cursor || undefined,
          limit: CLEANUP_BATCH,
        });
        const deletions = [...page]
          .filter(([, value]) => !validBundleRecord(value) || value.expiresAt <= now)
          .map(([key]) => key);
        const existed = stored !== undefined && !deletions.includes(storageKey);
        const count = Math.max(0, meta.count - deletions.length);
        const cursor = page.size < CLEANUP_BATCH ? "" : [...page.keys()][page.size - 1];
        const ordinaryLandingId =
          reusable && input.eligibleLandingIds.includes(stored.landingId) ? stored.landingId : input.proposedLandingId;
        const proposedSelectingOffer = input.proposedOfferId !== "";
        const ordinaryOfferId =
          proposedSelectingOffer &&
          input.policy === "slo" &&
          reusable &&
          input.eligibleOfferIds.includes(stored.offerId)
            ? stored.offerId
            : input.proposedOfferId;
        const paired = input.pairedRows
          ? (() => {
              const rows = input.pairedRows!;
              const boundRows = reusable ? rows.filter((row) => row.landingId === stored.landingId) : [];
              if (input.stage === "entry" && input.selectionStage === "after") {
                // Picking a complete row gives each Landing its original summed weight.
                // A real Landing defers its Offer; an Offer-only branch delivers immediately.
                const selected = pickPairedRow(boundRows.length ? boundRows : rows, input.rowSeed!);
                if (selected.landingId) return { ...selected, offerId: "" };
                return (
                  (reusable && input.policy === "slo"
                    ? boundRows.find((row) => row.offerId === stored.offerId)
                    : undefined) ?? selected
                );
              }
              return (
                (reusable && input.policy === "slo"
                  ? boundRows.find((row) => row.offerId === stored.offerId)
                  : undefined) ??
                pickPairedRow(input.policy === "sl" && boundRows.length ? boundRows : rows, input.rowSeed!)
              );
            })()
          : null;
        const landingId = paired?.landingId ?? ordinaryLandingId;
        const offerId = paired?.offerId ?? ordinaryOfferId;
        const selectingOffer = paired ? offerId !== "" : proposedSelectingOffer;
        const deferredOffer =
          reusable &&
          stored.landingId === landingId &&
          (!input.pairedRows ||
            input.pairedRows.some((row) => row.landingId === landingId && row.offerId === stored.offerId))
            ? stored.offerId
            : "";
        const record: BundleRecord = {
          generation: input.generation,
          flowVersionId: input.flowVersionId,
          policy: input.policy,
          landingId,
          offerId: input.policy === "sl" ? "" : selectingOffer ? offerId : deferredOffer,
          expiresAt: now + input.ttlSeconds * 1000,
        };
        const capacityExceeded = !existed && count >= MAX_BINDINGS;
        for (const key of deletions) await txn.delete(key);
        if (!capacityExceeded) await txn.put(storageKey, record);
        await txn.put(BUNDLE_META, {
          count: count + (!existed && !capacityExceeded ? 1 : 0),
          cursor,
        } satisfies BindingMeta);
        return { landingId, offerId, capacityExceeded };
      });
      // Expiry cursor progress is durable even when a new record cannot fit.
      if (result.capacityExceeded) throw new Error("Visitor bundle capacity exceeded");
      return { landingId: result.landingId, offerId: result.offerId };
    });
  }

  get campaignId(): string {
    return this.state.campaignId;
  }
}
