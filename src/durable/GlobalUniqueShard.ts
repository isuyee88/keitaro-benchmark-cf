// GlobalUniqueShard：global 层（全 tracker）唯一性判定 DO（docs/uniqueness-three-layer-design-2026-11-15.md §3 方案 A）。
// 分片键 = idFromName(globalShardName(ip, ua)) → N=16 身份哈希分片：同一身份恒进同片，避免单实例全 tracker 热点，
// 分片内强一致、per-key 队列防并发双判。SQLite-backed (new_sqlite_classes)。
// 判重与清理逻辑抽到 UniqueSqlCore（src/durable/UniqueSqlCore.ts）：seen:* 读写走索引化 seen_keys 表
// （双读：表优先、缺失回退 KV），清理周期 60s → 4h、空表不调度 Alarm。
// 判据键 = (ip, ua)，无 campaign/flow 维度（global 跨全 tracker）。
import { DurableObject } from "cloudflare:workers";
import { clampUniqueTtlMs, SEEN_CLEANUP_BATCH, validSeenRecord } from "../lib/uniqueness";
import { UniqueSqlCore } from "./UniqueSqlCore";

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
  private readonly core = new UniqueSqlCore(this.ctx.storage);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private async seenKey(ip: string, ua: string): Promise<string> {
    const data = new TextEncoder().encode(JSON.stringify(["global", ip, ua]));
    const digest = await crypto.subtle.digest("SHA-256", data);
    return SEEN_PREFIX + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  /** 有界分页回收旧 KV seen:* 记录（有无 seen_keys 表都执行，防双写/迁移前记录泄漏）；返回是否仍有记录。 */
  private async sweepKvSeen(): Promise<boolean> {
    const hasRecords = await this.ctx.storage.transaction(async (txn) => {
      const meta = (await txn.get<string>(SEEN_CLEANUP_META)) as string | undefined;
      const cursor = typeof meta === "string" && meta.startsWith(SEEN_PREFIX) ? meta : undefined;
      const page = await txn.list<unknown>({ prefix: SEEN_PREFIX, startAfter: cursor, limit: SEEN_CLEANUP_BATCH });
      let remaining = false;
      for (const [key, value] of page) {
        const expiresAt = validSeenRecord(value) ? value.expiresAt : 0;
        if (expiresAt <= Date.now()) {
          await txn.delete(key);
          this.core.lru.delete(key);
        } else remaining = true;
      }
      const nextCursor = page.size === SEEN_CLEANUP_BATCH ? [...page.keys()][page.size - 1] : "";
      // 有游标或整页满时仍需一轮收尾扫描后才停。
      remaining ||= page.size === SEEN_CLEANUP_BATCH || !!cursor;
      if (remaining) await txn.put(SEEN_CLEANUP_META, nextCursor);
      else await txn.delete(SEEN_CLEANUP_META);
      return remaining;
    });
    return hasRecords;
  }

  /** 判该 (ip, ua) 是否为全 tracker 新访客，判定与标记同 RPC（唯一窗口内串行）。 */
  private async judge(ip: string, ua: string, ttlMs: number): Promise<boolean> {
    const storageKey = await this.seenKey(ip, ua);
    return (await this.core.judgeSeen({ key: storageKey, ttlMs })).isUnique;
  }

  /** 统一 alarm：seen_keys 过期回收 + KV 旧键有界回收，空表不调度。 */
  async alarm(): Promise<void> {
    await this.core.alarm({ sweepKv: () => this.sweepKvSeen() });
  }

  /**
   * 单个 (ip, ua) 判定并标记。
   * 语义与 UniqueShard.isUnique 一致：LRU → 存储（seen_keys 优先）→ miss 判新并写回；固定窗口不续期。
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
