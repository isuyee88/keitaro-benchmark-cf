// UniqueShard：平数据库唯一性判定 DO。分片键 = campaignId → 同 campaign 的点击进同一实例，
// Same-key decisions and writes are queued. SQLite-backed (new_sqlite_classes).
// 判据：拆主走 ip_ua（行业默认），cookie 命中仅作 repeat 佐证、不进判重内存。
import { DurableObject } from "cloudflare:workers";
import { bindingTtlSeconds, type VisitorBindingRequest, type VisitorBindingResult } from "../lib/visitor-binding";

const MAX_LRU = 50_000; // 内存 LRU 上限（超出淘汰最旧）
const DEFAULT_UNIQUE_KEY_TTL_MS = 30 * 60 * 1000; // 判重键默认有效期 30min（#135 可按 campaign.cookies_ttl 覆盖）
const BINDING_PREFIX = "visitor_binding:v1:";
const BINDING_META = "visitor_binding_meta:v1";
const MAX_BINDINGS = 50_000;
const CLEANUP_BATCH = 32;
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
   * Legacy #135：opts.bindVisitors 只进判重键，不代表真实 Flow/Landing/Offer 绑定。
   * 真实 s 档 Flow 绑定由 selectVisitorFlow 独立处理；旧配置保持原判重口径：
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

  /** One RPC + one transaction: validate/reuse/select/renew, including bounded expiry cleanup. */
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

  get campaignId(): string {
    return this.state.campaignId;
  }
}
