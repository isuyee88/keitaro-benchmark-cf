// UniqueShard：平数据库唯一性判定 DO。分片键 = campaignId → 同 campaign 的点击进同一实例，
// 单写者模型（任意并发双击在该实例内天然串行）。SQLite-backed（new_sqlite_classes）。
// 判据：拆主走 ip_ua（行业默认），cookie 命中仅作 repeat 佐证、不进判重内存。
import { DurableObject } from "cloudflare:workers";

const MAX_LRU = 50_000; // 内存 LRU 上限（超出淘汰最旧）
const DEFAULT_UNIQUE_KEY_TTL_MS = 30 * 60 * 1000; // 判重键有效期 30min（可配）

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

  private lruHit(key: string, now: number): boolean {
    const stored = this.lru.get(key);
    if (stored === undefined) return false;
    if (now - stored > DEFAULT_UNIQUE_KEY_TTL_MS) {
      this.lru.delete(key);
      return false;
    }
    this.touch(key, now);
    return true;
  }

  /**
   * 判定该 (ip, ua) 组合是否为新访客。
   * 语义顺序：内存 LRU 命中 → repeat；未命中查 storage → 命中也 repeat；都未命中 → unique 并写回。
   * 单写者内天然串行，第 2 次并发双击必判 repeat。
   */
  async isUnique(ip: string, ua: string): Promise<UniqueResult> {
    const now = Date.now();
    const key = `ip_ua|${ip}\0${ua}`;
    const storageKey = `seen_ip_ua|${ip}\0${ua}`;

    if (this.lruHit(key, now)) return { isUnique: false, dupe: "ip_ua" };

    // 辅助持久化（重启/冷启动兜底；写稀，低成本）
    const seen = await this.ctx.storage.get<number>(storageKey);
    if (seen !== undefined) {
      this.touch(key, now);
      return { isUnique: false, dupe: "ip_ua" };
    }
    await this.ctx.storage.put(storageKey, now);
    this.touch(key, now);
    return { isUnique: true, dupe: "ip_ua" };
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
