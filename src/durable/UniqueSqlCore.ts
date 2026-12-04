// UniqueSqlCore —— #753 子系统 C：UniqueShard 与 GlobalUniqueShard 共享的 seen:* 判重/清理核心。
//
// 双读过渡（在线判重零丢失）：
//   - 读取：seen_keys 表（索引化，k PRIMARY KEY / exp INTEGER）优先；命中存活记录直接判 repeat，
//     不到 KV。表缺失（迁移未跑）或键不在表内时，优雅回退原有 KV get，逐键语义与旧实现完全一致。
//   - 写入：按 SEEN_WRITE_MODE 双写（seen_keys + KV，默认）或只写新表；读任何一层都不丢判重。
//   - 清理：seen_keys 用 `DELETE ... WHERE exp <= ? LIMIT N` 取代逐键 list+delete；同时保留对
//     旧 KV seen:* 前缀的有界回收，回收双写/迁移前遗留的 KV 记录（防泄漏）。空表不调度 Alarm。
//
// 本核心不新增/修改 D1 迁移文件（DO SQLite storage 的 DDL 不经 migrations/*.sql）：seen_keys 表由核心在
// 首次探测到实例缺表时**幂等自建**（见 SEEN_TABLE_DDL 与 provisioned()/provisionSeenTable()），实例缓存
// 探测结果。表自建成功即走表路径（双读双写）；任何情况下（无 sql 句柄、建表失败、表仍缺失）都优雅回退 KV，
// 判重语义零变化。alarm() 时强制重探，可自愈一次失败的自建与事后补建。
import {
  SEEN_CLEANUP_INTERVAL_MS,
  SEEN_WRITE_MODE,
  validSeenRecord,
  type SeenRecord,
  type SeenWriteMode,
} from "../lib/uniqueness";

const SEEN_TABLE = "seen_keys";
// DO SQLite storage 的幂等自建 DDL（集中一处，便于 lead 发布时统一核对/落地迁移说明）。两条语句都用
// IF NOT EXISTS，整体幂等、并发安全（单实例 DO 单线程，exec 同步执行）。exec 逐条执行以避免依赖多语句支持。
const SEEN_TABLE_DDL = [
  "CREATE TABLE IF NOT EXISTS seen_keys (k TEXT PRIMARY KEY, exp INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_seen_keys_exp ON seen_keys(exp)",
];
// 每轮 alarm 从 seen_keys 一次性回收的过期行上限（bounded，非逐键扫描；4h 周期内足够排干积压）。
const SEEN_SQL_CLEANUP_BATCH = 1000;
const MAX_LRU = 50_000;

export class UniqueSqlCore {
  readonly lru: Map<string, SeenRecord> = new Map();
  // Same-key calls wait so only one starts each unique window（与原 UniqueShard/GlobalUniqueShard 相同语义）。
  private readonly keyQueues = new Map<string, Promise<void>>();
  private provisionedCache: boolean | null = null;

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly opts: { writeMode?: SeenWriteMode } = {},
  ) {}

  /** 防御性取 sql 句柄：仅 sqlite-backed（new_sqlite_classes）DO 才有；测试/旧实例 storage 无 sql → 回退 KV。 */
  private sqlHandle(): SqlStorage | undefined {
    return (this.storage as unknown as { sql?: SqlStorage }).sql;
  }

  /**
   * seen_keys 表/索引是否可用（每次运行幂等 DDL 确保表与 exp 索引都在，缺则自建/补建）。结果按实例缓存；
   * force 用于 alarm 冷路径重探，可自愈一次失败并拾取任何事后补建。无 sql 句柄（非 sqlite-backed/测试 storage）
   * 恒返回 false → KV 回退。DDL 全部 IF NOT EXISTS，表已存在时只需补建缺失索引，成本可忽略。
   */
  async provisioned(force = false): Promise<boolean> {
    if (!force && this.provisionedCache !== null) return this.provisionedCache;
    const sql = this.sqlHandle();
    let ok = false;
    if (sql) {
      try {
        // 恒执行幂等 DDL：表缺失→自建；表已在但索引缺失→补建索引。CREATE * IF NOT EXISTS 均为 no-op，
        // 成本可忽略。任何一条失败抛错 → 走 KV 回退（catch 兜底），不破坏判重。
        ok = this.provisionSeenTable(sql);
      } catch {
        ok = false;
      }
    }
    this.provisionedCache = ok;
    return ok;
  }

  /** 幂等自建 seen_keys（CREATE TABLE / INDEX，均 IF NOT EXISTS）。表已存在时为 no-op；失败抛错由调用方兜底回退 KV。 */
  private provisionSeenTable(sql: SqlStorage): boolean {
    for (const stmt of SEEN_TABLE_DDL) sql.exec(stmt);
    return true;
  }

  withKeyQueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.keyQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => (release = resolve));
    this.keyQueues.set(key, current);

    return previous.then(() =>
      operation().finally(() => {
        release();
        if (this.keyQueues.get(key) === current) this.keyQueues.delete(key);
      }),
    );
  }

  touch(key: string, record: SeenRecord): void {
    this.lru.delete(key);
    this.lru.set(key, record);
    if (this.lru.size > MAX_LRU) {
      const oldest = this.lru.keys().next().value;
      if (oldest !== undefined) this.lru.delete(oldest);
    }
  }

  lruHit(key: string, now: number): boolean {
    const stored = this.lru.get(key);
    if (stored === undefined) return false;
    if (now >= stored.expiresAt) {
      this.lru.delete(key);
      return false;
    }
    this.lru.delete(key);
    this.lru.set(key, stored);
    return true;
  }

  /**
   * 双读：seen_keys 表优先（存活行合成 SeenRecord，快速路径，省一次 KV 读）；否则回退 KV get。
   * 返回的未知值交给外层沿用「validSeenRecord + expiresAt>now → repeat；seen===undefined 才查 legacy」的
   * 原语义，保证迁移过渡期/回退期判重零丢失、行为与旧实现逐笔一致。
   */
  private async resolveSeenValue(key: string): Promise<unknown> {
    const sql = (await this.provisioned()) ? this.sqlHandle() : undefined;
    if (sql) {
      const rows = sql.exec("SELECT exp FROM seen_keys WHERE k = ?", key).toArray() as Array<{
        exp: SqlStorageValue;
      }>;
      const exp = rows[0]?.exp;
      if (typeof exp === "number" && exp > Date.now()) return { firstSeen: 0, expiresAt: exp };
    }
    return this.storage.get<unknown>(key);
  }

  /**
   * 在线判重核心：LRU → 存储（seen_keys 优先）→ legacy 迁移 → miss 判新并写回。固定窗口不续期。
   * 与原 UniqueShard.isUnique / GlobalUniqueShard.judge 除「存储读写改走 seen_keys 双读双写」外语义完全一致：
   * 同一键由 per-key 队列串行，并发首击恰好一次判新；cursor / firstSeen 汇聚规则不变。
   */
  async judgeSeen(input: { key: string; ttlMs: number; legacyKey?: string }): Promise<{ isUnique: boolean }> {
    return this.withKeyQueue(input.key, async () => {
      const now = Date.now();
      if (this.lruHit(input.key, now)) return { isUnique: false };

      const seen = await this.resolveSeenValue(input.key);
      if (validSeenRecord(seen) && seen.expiresAt > now) {
        await this.scheduleCleanup();
        this.touch(input.key, { firstSeen: Math.max(0, seen.expiresAt - input.ttlMs), expiresAt: seen.expiresAt });
        return { isUnique: false };
      }

      const legacy =
        seen === undefined && input.legacyKey !== undefined
          ? await this.storage.get<unknown>(input.legacyKey)
          : undefined;
      const reusable = typeof legacy === "number" && Number.isFinite(legacy) && legacy + input.ttlMs > now;
      const firstSeen = reusable ? legacy : now;
      const record: SeenRecord = { firstSeen, expiresAt: firstSeen + input.ttlMs };
      await this.scheduleCleanup();
      await this.writeSeen(input.key, record);
      if (legacy !== undefined && input.legacyKey !== undefined) await this.storage.delete(input.legacyKey);
      this.touch(input.key, record);
      return { isUnique: firstSeen === now };
    });
  }

  /** 只读判重（stream 层候选 flow 用，不写回）：键已见返回 true，否则 false。 */
  async seenAlive(key: string): Promise<boolean> {
    const now = Date.now();
    if (this.lruHit(key, now)) return true;
    const seen = await this.resolveSeenValue(key);
    if (validSeenRecord(seen) && seen.expiresAt > now) {
      this.touch(key, { firstSeen: 0, expiresAt: seen.expiresAt });
      return true;
    }
    return false;
  }

  /** 写入 seen:* 记录：provisioned 时写 seen_keys（+按开关写 KV），否则只写 KV（旧行为）。 */
  private async writeSeen(key: string, record: SeenRecord): Promise<void> {
    const sql = (await this.provisioned()) ? this.sqlHandle() : undefined;
    if (sql) {
      sql.exec("INSERT OR IGNORE INTO seen_keys(k, exp) VALUES (?, ?)", key, record.expiresAt);
      if ((this.opts.writeMode ?? SEEN_WRITE_MODE) !== "sqlite") await this.storage.put(key, record);
    } else {
      await this.storage.put(key, record);
    }
  }

  /** 与旧实现一致：alarm 未设置才排（有实时记录即代表需要回收）。空表场景由 alarm() 收尾不重排。 */
  async scheduleCleanup(): Promise<void> {
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(Date.now() + SEEN_CLEANUP_INTERVAL_MS);
  }

  /**
   * 统一 alarm：provisioned 时先用 `DELETE ... WHERE exp <= ? LIMIT N` 回收 seen_keys，再回退一段
   * KV 旧前缀扫描（sweepKv，由各 DO 传入自己的前缀集合与游标 meta）。仅当 seen_keys 非空或有 KV 遗留
   * 才续排 Alarm —— 空表不调度。
   */
  async alarm(cfg: { sweepKv: () => Promise<boolean> }): Promise<void> {
    let sqlRemaining = false;
    if (await this.provisioned(true)) {
      const sql = this.sqlHandle()!;
      sql.exec("DELETE FROM seen_keys WHERE exp <= ? LIMIT ?", Date.now(), SEEN_SQL_CLEANUP_BATCH);
      sqlRemaining = Number(sql.exec("SELECT COUNT(*) AS c FROM seen_keys").one().c) > 0;
    }
    const kvRemaining = await cfg.sweepKv();
    // 仅有记录（seen_keys 非空或有 KV 遗留）才续排 Alarm —— 空表不调度。
    if (kvRemaining || sqlRemaining) await this.storage.setAlarm(Date.now() + SEEN_CLEANUP_INTERVAL_MS);
  }
}
