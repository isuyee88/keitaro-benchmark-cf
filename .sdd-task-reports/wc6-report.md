# W-C6 报告：激活 DO SQLite seen_keys 幂等自建 DDL

- **状态**：✅ 完成
- **分支**：`module/w-c6-dosql`
- **提交**：见文末（`git log -1`）
- **模块**：#753 子系统 C（DO 请求 ↓90%+），在 W-C5（#764）`seen_keys` 表双读双写基础上，让 DO SQLite storage 自身幂等自建该表，使 W-C5 的表路径优化真正生效。

---

## 1. 自建 DDL 位置与幂等策略

### DDL 常量（集中一处）
`src/durable/UniqueSqlCore.ts` 顶部：

```ts
const SEEN_TABLE_DDL = [
  "CREATE TABLE IF NOT EXISTS seen_keys (k TEXT PRIMARY KEY, exp INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_seen_keys_exp ON seen_keys(exp)",
];
```

集中成一数组常量，lead 发布时可一键核对/落地为迁移说明。可直接拼接为单串迁移 DDL：
`CREATE TABLE IF NOT EXISTS seen_keys (k TEXT PRIMARY KEY, exp INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS idx_seen_keys_exp ON seen_keys(exp);`

### 幂等策略
- 复用 W-C5 的懒探测路径。`provisioned(force)` 探测 `sqlite_master`；探测到表缺失时调用私有 `provisionSeenTable(sql)` 逐条 `exec(SEEN_TABLE_DDL)`（两条语句均 `IF NOT EXISTS`，天然幂等）。
- **首调自建**：缺表实例首次进入判重路径时探测 → 自建 → 返回 true → 缓存 `provisionedCache=true`，后续调用命中缓存不再重复建（“自建一次”）。
- **表已存在**：探测命中 present → 不执行任何 DDL，返回 true（“不重建”）。
- **并发安全**：单实例 DO 单线程，`sql.exec` 同步执行。
- **失败兜底**：自建抛错（catch）→ `provisionedCache=false` → 走纯 KV 回退，判重语义与改动前零差异；`alarm()` 用 `provisioned(true)` 强制重探，可自愈一次失败的建表或事后补建。

### 生命周期说明
- DO 的 SQLite storage（`ctx.storage.sql`）**不是 D1**，`migrations/*.sql` 无法给 DO 实例建表，因此 DDL 由核心在实例缺表时自建，符合 #753 子系统 C 的既定结论（见 wc5-report.md 的建议）。
- 未改动 `wrangler.jsonc`、`worker-configuration.d.ts`、`migrations/*.sql`（DO storage DDL 不经 D1）。
- force 重探路径（来自 alarm 冷路径）保证：一次自建失败不会永久停留在 KV 回退，下一轮 alarm 自动重试并切表路径。

## 2. 测试覆盖

新增/调整于 `src/durable/UniqueSqlCore.test.ts`（内存 seen_keys 表 mock 升级为**有状态**：`CREATE` 语句翻转载入并在 DDL 命中时计数）：

1. **缺表 → 首调自建一次 → 走表路径**：`judgeSeen` 后 `hasTable()=true`、DDL 恰好执行 2 次（CREATE TABLE + CREATE INDEX 各一）、写表 + 双写 KV；第二次 `judgeSeen` 命中缓存，`ddlCalls` 不再增长（自建一次）。
2. **表已存在 → 不重建**：`makeSqliteStorage(true)`，`provisioned(true)` 后 `ddlCalls()===0`，再次 force 重探仍为 0。
3. **自建失败 → KV 回退不变 + force 自愈**：首调 CREATE TABLE 抛错 → `hasTable()=false`、记录写入 KV（回退）；`provisioned(true)` 强探成功 → 切表路径判 repeat。
4. **无 sql 句柄 → 纯 KV 回退不变**：storage 无 `sql`，`provisioned=true` 恒 false，判重全走 KV。
5. **表已存在时表路径优先（回归）** + 原有 writeMode=sqlite / alarm DELETE..LIMIT 用例保持绿色。

回归确认：`GlobalUniqueShard.test.ts`（7）、`UniqueShard.test.ts`（104）、`lib/uniqueness.test.ts`（4）全部通过（这些用例无 sql 句柄，验证 KV 回退零变化）。

## 3. lint / tsc / prettier

- `npx eslint .` → **0 errors**（exit 0；现有 299 条 warning 均为仓库预存，与本次改动无关）。改动文件单独跑 eslint → 0/0。
- `npx tsc --noEmit` → 0 错误。
- `npx prettier --write src/durable/UniqueSqlCore.ts src/durable/UniqueSqlCore.test.ts` → 无变更（已符合格式）。

## 4. 验证命令

```
npx vitest run src/durable/UniqueSqlCore.test.ts src/durable/GlobalUniqueShard.test.ts src/routes/UniqueShard.test.ts   # 3 文件全绿（118 tests）
npx vitest run src/durable src/lib/uniqueness.test.ts                                                                     # durable 目录 + uniqueness lib（18 tests）
npx eslint .                                                                                                              # 0 errors
npx tsc --noEmit                                                                                                          # 0 errors
```

## 5. 风险 / 备注

- DO SQLite `exec` 多语句支持依赖运行时版本；为避免踩多语句边界，`SEEN_TABLE_DDL` 采用数组并在 `provisionSeenTable` 中**逐条 exec**（各自 `IF NOT EXISTS`，幂等），不依赖单串多语句。
- `provisionedCache` 在自建失败时缓存 false；恢复依赖 `alarm()` 的 `force` 重探（DO 4h 清理周期）。KV 回退期间判重语义与旧实现完全一致，无功能回归。
- 本次改动仅 `src/durable/UniqueSqlCore.ts` 与 `src/durable/UniqueSqlCore.test.ts`，未触碰发布配置或 D1。

## 6. Commit

```
187e28e91b1247e39e956bcc191eaf0c46e29d91 feat(durable): idempotent seen_keys self-provision in UniqueSqlCore
```