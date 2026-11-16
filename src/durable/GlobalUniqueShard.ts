// GlobalUniqueShard：global 层（全 tracker）唯一性判定 DO（docs/uniqueness-three-layer-design-2026-11-15.md §3 方案 A）。
// 分片键 = idFromName(globalShardName(ip, ua)) → N=16 身份哈希分片：同一身份恒进同片，避免单实例全 tracker 热点，
// 分片内强一致、per-key 队列防并发双判。SQLite-backed (new_sqlite_classes)。
// 与 UniqueShard 同 TTL（默认 24h 固定窗口，campaign.cookies_ttl 可覆盖）与 alarm 清理语义；
// 判据键 = (ip, ua)，无 campaign/flow 维度（global 跨全 tracker）。5KB LRU 上限淘汰最旧。
import { DurableObject } from "cloudflare:workers";
import {
  clampUniqueTtlMs,
  SEEN_CLEANUP_BATCH,
  SEEN_CLEANUP_INTERVAL_MS,
  validSeenRecord,
  type SeenRecord,
} from "../lib/uniqueness";

const MAX_LRU = 50_000;
// 与 UniqueShard 的 seen:v2:/seen:v3: 同族但独立命名空间（GlobalUniqueShard 实例存储不与 UniqueShard 共享）。
const SEEN_PREFIX = "seen:g1:";
const SEEN_CLEANUP_META = "seen_cleanup:g1";

export interface GlobalUniqueBatchEntry {
  ip: string;
  ua: string;
  ttlMs?: number;
}

function validIdentity(ip: unknown, ua: unknown): boolean {
  return typeof ip === "string" && ip.length > 0 && ip.length <= 256 && typeof ua === "string" && ua.length <= 2048;
}

export class GlobalUniqueShard extends DurableObject {
  // Only opaque keys live in memory or new durable records.
  private lru: Map<string, SeenRecord> = new Map();
  // Same-key calls wait so only one starts each unique window.
  private keyQueues: Map<string, Promise<void>> = new Map();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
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
    // 固定窗口：命中仅提升淘汰序，不续期（与 UniqueShard 及 cookies_ttl 签发语义一致）。
    this.lru.delete(key);
    this.lru.set(key, stored);
    return true;
  }

  private async seenKey(ip: string, ua: string): Promise<string> {
    const data = new TextEncoder().encode(JSON.stringify(["global", ip, ua]));
    const digest = await crypto.subtle.digest("SHA-256", data);
    return SEEN_PREFIX + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  private async scheduleSeenCleanup(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + SEEN_CLEANUP_INTERVAL_MS);
  }

  /** Bounded paged cleanup of expired global seen records（与 UniqueShard.alarm 同语义：批量扫描 + 持久化游标 + wrap 收尾）。 */
  async alarm(): Promise<void> {
    const hasRecords = await this.ctx.storage.transaction(async (txn) => {
      const meta = (await txn.get<string>(SEEN_CLEANUP_META)) as string | undefined;
      const cursor = typeof meta === "string" && meta.startsWith(SEEN_PREFIX) ? meta : undefined;
      const page = await txn.list<unknown>({ prefix: SEEN_PREFIX, startAfter: cursor, limit: SEEN_CLEANUP_BATCH });
      let remaining = false;
      for (const [key, value] of page) {
        const expiresAt = validSeenRecord(value) ? value.expiresAt : 0;
        if (expiresAt <= Date.now()) {
          await txn.delete(key);
          this.lru.delete(key);
        } else remaining = true;
      }
      const nextCursor = page.size === SEEN_CLEANUP_BATCH ? [...page.keys()][page.size - 1] : "";
      // 有游标或整页满时仍需一轮收尾扫描后才停。
      remaining ||= page.size === SEEN_CLEANUP_BATCH || !!cursor;
      if (remaining) await txn.put(SEEN_CLEANUP_META, nextCursor);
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

  // 判该 (ip, ua) 是否为全 tracker 新访客，判定与标记同 RPC（唯一窗口内串行）。
  private async judge(ip: string, ua: string, ttlMs: number): Promise<boolean> {
    const storageKey = await this.seenKey(ip, ua);
    return this.withKeyQueue(storageKey, async () => {
      const now = Date.now();
      if (this.lruHit(storageKey, now)) return false;
      const seen = await this.ctx.storage.get<unknown>(storageKey);
      if (validSeenRecord(seen) && seen.expiresAt > now) {
        await this.scheduleSeenCleanup();
        this.touch(storageKey, seen);
        return false;
      }
      const record = { firstSeen: now, expiresAt: now + ttlMs };
      await this.scheduleSeenCleanup();
      await this.ctx.storage.put(storageKey, record);
      this.touch(storageKey, record);
      return true;
    });
  }

  /**
   * 单个 (ip, ua) 判定并标记。
   * 语义与 UniqueShard.isUnique 一致：LRU → storage → miss 判新并写回；固定窗口不续期。
   * 调用方以 globalShardName(ip, ua) 选片后调用；此处返回 { isUnique }（true=判新 / false=repeat）。
   */
  async isUnique(ip: string, ua: string, opts?: { ttlMs?: number }): Promise<{ isUnique: boolean }> {
    if (!validIdentity(ip, ua)) return { isUnique: true };
    return { isUnique: await this.judge(ip, ua, clampUniqueTtlMs(opts?.ttlMs)) };
  }

  /**
   * 批量化接口：一次 RPC 判多键（数组序一一对应）。防御：非法身份跳过（不判重、不抛）。
   * 分片责任在调用方（所有键须属本实例，即 globalShardName(key) 相同——单 import 批调用场景）。
   */
  async isUniqueBatch(entries: GlobalUniqueBatchEntry[]): Promise<boolean[]> {
    const list = Array.isArray(entries) ? entries.slice(0, 200) : [];
    return Promise.all(
      list.map((entry) =>
        !entry || !validIdentity(entry.ip, entry.ua)
          ? Promise.resolve(true)
          : this.judge(entry.ip, entry.ua, clampUniqueTtlMs(entry.ttlMs)),
      ),
    );
  }
}
