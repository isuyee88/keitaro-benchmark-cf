// UniqueShard：平数据库唯一性判定 DO。分片键 = campaignId → 同 campaign 的点击进同一实例，
// Same-key decisions and writes are queued. SQLite-backed (new_sqlite_classes).
// 判据：拆主走 ip_ua（行业默认），cookie 命中仅作 repeat 佐证、不进判重内存。
import { DurableObject } from "cloudflare:workers";

const MAX_LRU = 50_000; // 内存 LRU 上限（超出淘汰最旧）
const DEFAULT_UNIQUE_KEY_TTL_MS = 30 * 60 * 1000; // 判重键默认有效期 30min（#135 可按 campaign.cookies_ttl 覆盖）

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
  // LRU（Map 自带插入序，超上限淘汰最旧）：key = `ip_ua|<ip>\0<ua>` 等
  private lru: Map<string, number> = new Map();
  // Same-key calls wait; unrelated visitor/bind keys run independently.
  private keyQueues: Map<string, Promise<void>> = new Map();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 每实例只存一份 campaignId（用其命名分片时写入，作为持久化标记/扩展点）
    this.state = { campaignId: (ctx.id as unknown as { name?: string }).name || "" };
  }

  private touch(key: string, now: number): void {
    this.lru.delete(key);
    this.lru.set(key, now);
    if (this.lru.size > MAX_LRU) {
      const oldest = this.lru.keys().next().value;
      if (oldest !== undefined) this.lru.delete(oldest);
    }
  }

  private lruHit(key: string, now: number, ttlMs: number = DEFAULT_UNIQUE_KEY_TTL_MS): boolean {
    const stored = this.lru.get(key);
    if (stored === undefined) return false;
    if (now - stored > ttlMs) {
      this.lru.delete(key);
      return false;
    }
    // 固定窗口：命中仅提升淘汰序，不续期（与下方 storage 分支「从记录时间起算」一致，
    // 也对齐 cookies_ttl 的 cookie 签发语义——滑动续期会让活跃访客永不判新）。
    this.lru.delete(key);
    this.lru.set(key, stored);
    return true;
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
   * #135：opts.bindVisitors 进判重键（对齐 Keitaro bind_visitors "'s' for flows. 'sl' for flows
   * and landing pages. 'slo' for flows, landing pages and offers."）——
   *   "s"   = 仅 ip_ua（默认，键形态与旧版一致）；
   *   "sl"  = ip_ua + landing（同访客在不同 landing 维度判新）；
   *   "slo" = ip_ua + landing + offer。
   * landingId/offerId 取签发时 payload 值（决策后不回填）。opts.ttlMs 覆盖键有效期
   * （campaign.cookies_ttl 秒 ×1000；缺省回退 30min）。
   */
  async isUnique(
    ip: string,
    ua: string,
    opts?: { ttlMs?: number; bindVisitors?: "s" | "sl" | "slo"; landingId?: string; offerId?: string },
  ): Promise<UniqueResult> {
    const bind = opts?.bindVisitors && opts.bindVisitors !== "s" ? opts.bindVisitors : undefined;
    const ttlMs = opts?.ttlMs && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_UNIQUE_KEY_TTL_MS;
    const dim =
      bind === "slo"
        ? `${opts?.landingId ?? ""}\0${opts?.offerId ?? ""}`
        : bind === "sl"
          ? `${opts?.landingId ?? ""}`
          : "";
    const key = bind ? `bind|${bind}\0${ip}\0${ua}\0${dim}` : `ip_ua|${ip}\0${ua}`;
    const storageKey = bind ? `seen_bind|${bind}\0${ip}\0${ua}\0${dim}` : `seen_ip_ua|${ip}\0${ua}`;
    return this.withKeyQueue(storageKey, async () => {
      const now = Date.now();

      if (this.lruHit(key, now, ttlMs)) return { isUnique: false, dupe: bind ?? "ip_ua" };

      // 辅助持久化（重启/冷启动兜底；写稀，低成本）
      const seen = await this.ctx.storage.get<number>(storageKey);
      if (seen !== undefined) {
        // 旧持久化记录按旧 TTL 判过期；新 TTL 也从记录时间起算
        if (now - seen > ttlMs) {
          await this.ctx.storage.put(storageKey, now);
          this.touch(key, now);
          return { isUnique: true, dupe: bind ?? "ip_ua" };
        }
        this.touch(key, seen); // 固定窗口：LRU 时间对齐 storage 记录值（窗口起点），不用 now 续期
        return { isUnique: false, dupe: bind ?? "ip_ua" };
      }

      await this.ctx.storage.put(storageKey, now);
      this.touch(key, now);
      return { isUnique: true, dupe: bind ?? "ip_ua" };
    });
  }

  /** 回传/清洗扩展点：显式把某个 ip_ua 标记为已见（预留给 M4 关联，本轮无调用方）。 */
  async markSeen(ip: string, ua: string): Promise<void> {
    const now = Date.now();
    const key = `ip_ua|${ip}\0${ua}`;
    const storageKey = `seen_ip_ua|${ip}\0${ua}`;
    await this.ctx.storage.put(storageKey, now);
    this.touch(key, now);
  }

  get campaignId(): string {
    return this.state.campaignId;
  }
}
