# W-C (C2) 实现报告 — UniqueShard/GlobalUniqueShard SQLite 化（代码层，不含迁移收口）

- 分支：`module/w-c-do-sqlite`
- 提交：见文末 commit hash
- 范围：#753 子系统 C 的**代码层**实现：抽取共享 `UniqueSqlCore` 到索引化 `seen_keys` 表，双读过渡回退既有 KV，
  清理周期 60s → 4h、空表不调度 Alarm。**未新增/修改** `migrations/*.sql`、`wrangler.jsonc`、`worker-configuration.d.ts`。

---

## 1. UniqueSqlCore 设计

新增 `src/durable/UniqueSqlCore.ts`（`.test.ts` 配套），被 `UniqueShard` 与 `GlobalUniqueShard` 共用。

集中了原先在两个 DO 里重复的公共职责：

- **per-key 并发队列** `withKeyQueue`：同键串行、异键并行（保留原「并发首击恰好一次判新」语义）。
- **内存 LRU**（`touch` / `lruHit`，上限 50k、超出淘汰最旧）。
- **seen_keys 双读双写**：
  - `resolveSeenValue(key)`：seen_keys 表优先（`SELECT exp FROM seen_keys WHERE k = ?`），命中存活行直接合成
    `SeenRecord` 判 repeat（快速路径，省一次 KV 读）；表缺失/键不在表内/行已过期时回退 `storage.get(key)`。
  - `writeSeen(key, record)`：provisioned 时 `INSERT OR IGNORE INTO seen_keys(k, exp)`，并按
    `SEEN_WRITE_MODE` 双写 KV（默认）或只写新表。
- **统一判重核心** `judgeSeen({key, ttlMs, legacyKey?})`：LRU → 存储（seen_keys 优先）→ legacy 迁移 → miss 判新写回。
  对原 `isUnique` / `judge` 的逐键语义完全保留：`validSeenRecord && expiresAt>now` → repeat；`seen===undefined` 才查
  legacy 并迁移；`cursor`/`firstSeen` 汇聚规则、固定窗口不续期均不变。
- **只读判重** `seenAlive(key)`：stream 层候选 flow 用（不写回）。
- **统一 alarm** `alarm({ sweepKv })`：provisioned 时先 `DELETE FROM seen_keys WHERE exp <= ? LIMIT N`，再回退一段
  KV 旧前缀有界扫描（防双写/迁移前记录泄漏）；**空表不调度 Alarm**。
- **provisioned 探测缓存**：写路径用缓存；`alarm()` 用 `force` 重探，迁移事后落地时下一轮 alarm 自动切入表路径。

各 DO 保留自己特有的部分：`UniqueShard` 的 campaign/flow 键哈希（`seen:v2:`/`seen:v3:`）、legacy 键
（`seen_ip_ua|`/`seen_bind|`）、binding/bundle/flow-cap 命名空间；`GlobalUniqueShard` 的身份 `seen:g1:` 哈希。

`src/lib/uniqueness.ts` 新增 `SeenWriteMode` 类型与 `SEEN_WRITE_MODE = "dual"` 常量（一行切换只写新表）。

---

## 2. 双读/兼容策略（在线判重零丢失）

- **表缺失（迁移未跑/测试环境）**：`sqlHandle()` 返回 undefined（或 `sqlite_master` 探测无表）→ `provisioned=false`，
  全程走既有 KV get/put/list/delete，**行为与旧实现逐笔一致**（既有 111 个 DO 单测全部保持绿）。
- **表就绪（迁移后）**：读 seen_keys 优先、miss/过期回退 KV（同时覆盖双写期间的 KV 记录与迁移前的旧键）；
  写默认双写（KV + seen_keys），读任一层都不丢判重。双写窗口内 KV 不会成为单点，迁移/回滚均安全。
- **回收**：alarm 同时回收 seen_keys 过期行（`DELETE..LIMIT`）与 KV 旧 `seen:*` 前缀（有界分页、游标持久化），
  过渡期不泄漏。空表不续排 Alarm。

---

## 3. seen_keys DDL 建议（供 lead 补迁移，本提交不含 .sql）

> ⚠️ 重要：`migrations/*.sql` 作用于 D1 数据库；`seen_keys` 必须建在 **Durable Object 的 SQLite 存储**
> （`new_sqlite_classes` 的 `ctx.storage.sql`）里，D1 迁移无法建到 DO 存储。请 lead 确认 DO SQLite DDL 的收口路径，
> 本代码只会在该表存在时启用，不存在则纯 KV 回退，故无论通过何机制建表都可安全合入。

```sql
CREATE TABLE IF NOT EXISTS seen_keys (
  k   TEXT PRIMARY KEY,           -- 不透明 SHA-256 键（含 seen:v2:/seen:v3:/seen:g1: 前缀，天然跨实例唯一）
  exp INTEGER NOT NULL            -- 到期 ms；固定窗口首见时间 = exp - ttlMs（仅上报/统计用，判重用不到）
) STRICT;
CREATE INDEX IF NOT EXISTS seen_keys_exp_idx ON seen_keys(exp);  -- 支撑 WHERE exp <= ? 的回收扫描
```

要点：`k` 主键即判重索引；清理只按 `exp`，故单独加 `exp` 索引。代码用 `INSERT OR IGNORE` 写、`WHERE exp <= ? LIMIT N` 删，
均依赖主键/索引形状，请按其建表。

---

## 4. 清理周期改动

- `SEEN_CLEANUP_INTERVAL_MS`：`60_000` → `14_400_000`（**60s → 4h**），见 `src/lib/uniqueness.ts`。
- **空表不调度 Alarm**：`UniqueSqlCore.alarm` 仅当 seen_keys 非空或有 KV 遗留记录才 `setAlarm`（4h 后）；
  空表结束且不续排。
- 每次批删上限 `SEEN_SQL_CLEANUP_BATCH = 1000`（`DELETE..LIMIT 1000`），4h 周期足以排干积压。

---

## 5. 验证结果（全部绿）

| 检查 | 结果 |
|---|---|
| `npx vitest run src/routes/UniqueShard.test.ts src/durable/GlobalUniqueShard.test.ts src/durable/UniqueSqlCore.test.ts src/routes/visitor-binding.test.ts src/routes/paired-deliverability.test.ts src/routes/click-visitor.test.ts` | **208 passed** |
| `npx vitest run src/routes/click.test.ts src/routes/click-execution.test.ts src/lib/do-entry-exports.test.ts` | **145 passed** |
| `npx tsc --noEmit` | **0 error** |
| `npx eslint` <改动文件> | 0 error / 0 warn |
| `npx prettier --write` <改动文件> | 通过 |

`npx eslint .` 全量：**1 个既有 error** 位于 `src/lib/offer-import.ts`（`validateOfferImportRow` complexity 17，>15），
与本任务改动无关（该文件未改动、基线已存在；未擅自改它或加分白名单，留 lead 处理棘轮）。

---

## 6. 风险与备注

- **DO SQLite DDL 承载机制待 lead 确认**：`migrations/*.sql` 是 D1 迁移，不能把表建进 DO SQLite 存储；若直接走
  D1，`seen_keys` 只会出现在 D1、本代码探测不到 → 恒为 KV 回退（功能停用但不破坏）。需按上文 DDL 落到 DO 存储。
- **provisioned 缓存按实例**：探测为 false 的实例在 `alarm()` 会用 `force` 重探；迁移后需一次 DO 重启或等待下轮
  alarm 切入表路径。写路径用缓存避免每次判重多一次 `sqlite_master` 查询。
- **双写默认 `dual`**：迁移过渡期 KV 与 seen_keys 双写、双读、双回收，判重零丢失；切 `sqlite` 只写新表后，读与
  回收仍覆盖 KV 旧数据，直到自然回收干净。`SEEN_WRITE_MODE` 一处切换。
- 在线判重语义（UV 计数、CID/clickId 绑定、RPC 契约）不变；既有 `UniqueShard.test.ts`（104）与
  `GlobalUniqueShard.test.ts`（7）全部绿。

---

## 7. Commit

- hash：`847b17e03770ccff135f7e09e0d82a4bf6f484a4`（代码所在提交；本报告文件为跟随提交）
- 改动：`src/durable/UniqueShard.ts`（-130）、`src/durable/GlobalUniqueShard.ts`（-95）、
  `src/durable/UniqueSqlCore.ts`（+185，新）、`src/durable/UniqueSqlCore.test.ts`（+122，新）、`src/lib/uniqueness.ts`（+8/-2）。