# D1 周期 R2 备份与恢复演练 Runbook（#1185 D5 F3 / D12）

> 适用代码：`ops/scripts/prod/d1-backup.mjs`、`ops/scripts/prod/d1-restore-drill.mjs`、`ops/scripts/prod/backup-common.mjs`、
> `.github/workflows/backup.yml`。**基线**：`5bd4cb8e`（`feat/1185-data` 开发基线）· **核对日期**：2026-12-17。
> 本文是运维操作手册；「首次真实备份/演练是否已执行」必须以 `docs/evidence/` 或 workflow run 记录为准，不得用本地注入测试冒充。

## 1. 目标与边界

- 每日把生产 D1 全量导出到专用**私有** R2 桶 `keitaro-d1-backups`，路径 `backups/d1/<db>/<YYYY-MM-DD>/`：
  - `dump.sql.gz`：`wrangler d1 export --remote` 的明文 SQL 经 gzip 压缩；
  - `metadata.json`：sha256、压缩/解压字节数、导出时间、数据库标识，以及**从 dump 本身算出的恢复基线快照**
    （核心表行数、按状态收入、`d1_migrations` 名称列表）。
- **不新增 Worker R2 binding**：Worker 运行时与点击链路零改动；建桶/上传/下载全部走 account API 的 wrangler CLI。
- **只读生产**：`d1 export` 与只读查询不写业务数据；恢复演练只导入 `keitaro-restore-drill-*` 的 SCRATCH D1，
  代码层对目标库名/id 做双重守卫，绝不触碰生产库。
- **不自动删除任何远端对象/数据库**（AGENTS.md §6）：保留策略由 owner 在 R2 lifecycle 配置；演练后的 SCRATCH 库由 owner 手动删除。
- 范围：D1 业务表 + `d1_migrations`。**不包含** Analytics Engine（AE 90 天保留期外不可恢复）、KV、DO 存储、R2 `keitaro-landing-media`。
- RPO：约 24h（每日 02:30 UTC 一次）；若需更短 RPO，使用 D1 Time Travel（Paid 30 天）作为补充，本方案不替代 Time Travel。

## 2. 数据流

```
GitHub Actions (backup.yml, 02:30 UTC / workflow_dispatch)
  └─ node ops/scripts/prod/d1-backup.mjs --ensure-bucket
       ├─ wrangler r2 bucket create keitaro-d1-backups   （幂等；已存在视为成功）
       ├─ wrangler d1 export <prod-db> --remote --output dump.sql
       ├─ node:sqlite 内存库执行 dump.sql → 计算恢复基线快照（不能导入即 fail-closed，不上传）
       ├─ gzip + sha256（本地计算）
       ├─ wrangler r2 object put keitaro-d1-backups/backups/d1/<db>/<YYYY-MM-DD>/dump.sql.gz --remote
       └─ wrangler r2 object put .../metadata.json --remote
  └─ upload artifact: backup-out/metadata.json + backup-out/backup-summary.json（30 天）

恢复演练（手动，季度 / 重大迁移或发布前）
  └─ node ops/scripts/prod/d1-restore-drill.mjs --date <YYYY-MM-DD> --scratch-db keitaro-restore-drill-<YYYYMMDD> --scratch-db-id <uuid>
       ├─ r2 object get metadata.json + dump.sql.gz
       ├─ 校验字节数 + 压缩 sha256 + 解压后字节数/sha256（不符即 exit 1，不导入）
       ├─ 生成仅含 SCRATCH_DB 绑定的临时 wrangler 配置（不读生产 wrangler.jsonc 的 DB 绑定）
       ├─ wrangler d1 execute SCRATCH_DB --remote --config <tmp> --file dump.sql --yes
       ├─ 在 SCRATCH 上查询：行数 / 收入 / d1_migrations
       └─ 与 metadata.snapshot 逐项比对 → restore-drill-report.json；不一致 exit 1
```

**为什么基线快照来自 dump 而不是线上 D1**：导出与另查之间存在写入窗口（02:30 UTC 仍有转化/点击入库），
用「导出后的线上数字」比对会稳定误报。脚本用 Node 24 内置 `node:sqlite` 把导出的 SQL 导入内存库后计算快照，
既与导出时刻完全一致，又在上传前验证 dump 可被真实 SQLite 导入。

## 3. Owner 一次性准备（账户级，代码无法代办）

| 项 | 需要做的事 | 不做的后果 |
|---|---|---|
| 仓库 secrets | 确认 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID` 已配置（与 deploy 共用） | workflow 在 Preflight 步骤失败并明确提示 |
| Token 权限 | `CLOUDFLARE_API_TOKEN` 需 **D1 Read**（导出）+ **R2 Edit**（建桶/写对象）。若现 token 缺 R2 Edit：在 Cloudflare Dashboard 给 token 补权限，或为备份单独建 token 并替换该 secret | `--ensure-bucket-only` fail-closed；错误信息含 owner 步骤（不泄露 token） |
| 私有桶 | 无需手动建：workflow 会 `wrangler r2 bucket create keitaro-d1-backups`（已存在视为成功）。若 token 无建桶权限，owner 在 Dashboard → R2 手动创建私有桶（**不要开 Public access**），再补 R2 Edit | 建桶失败即 workflow 失败；不会产生半成品对象 |
| R2 生命周期 | 在 R2 控制台/API 为 `keitaro-d1-backups` 配置保留策略（示例：保留 90 天；按合规要求调整）。备份对象含业务数据/PII，桶必须私有、仅备份账号可读 | 对象无限增长（脚本不会自动删除） |
| 恢复演练 SCRATCH D1 | 演练前由 owner 执行 `wrangler d1 create keitaro-restore-drill-<YYYYMMDD>`，记录返回的 `database_id`；演练后经明确批准再 `wrangler d1 delete` 清理 | 无法执行恢复演练（脚本不自动创建/删除 D1） |

> 账户绑定项（桶、token R2 权限、lifecycle、scratch 库）当前**尚未在真实账户验证**；首次运行 `workflow_dispatch`
> 后请把 run 链接与 metadata 摘要落到 `docs/evidence/`，再视为已验证。

## 4. 备份操作

### 4.1 自动 / 手动（推荐）

- 自动：`.github/workflows/backup.yml` 每日 `30 2 * * *`（UTC 02:30）触发；`concurrency: d1-backup` 单实例串行，不取消进行中任务。
- 手动：GitHub Actions → **backup** → **Run workflow**（`workflow_dispatch`）。补跑/首次验证都用它。
- 查看结果：job summary 输出版本/对象路径/sha256/快照摘要；artifact `d1-backup-metadata-<run_id>` 保留 30 天。
- 首次运行失败时按报错定位：
  - `Preflight`：secrets 缺失；
  - `Ensure private R2 bucket`：token 缺 R2 Edit / 账户未开 R2 → 按 §3 处理；
  - `Export ...`：导出超时（`D1_BACKUP_TIMEOUT_MS`，默认 15 分钟）、导出超过 `D1_BACKUP_MAX_BYTES`（默认 1 GiB）、
    或 dump 无法被 SQLite 导入（例如新增了 Node 内置 SQLite 尚不支持的语法/表）；脚本 fail-closed、不上传半成品。

### 4.2 本机手动执行（排障 / 补跑）

```powershell
$env:CLOUDFLARE_API_TOKEN = "<token>"      # 不要写进仓库/日志
$env:CLOUDFLARE_ACCOUNT_ID = "<account>"
node ops/scripts/prod/d1-backup.mjs --date 2026-12-17 --out-dir backup-out --ensure-bucket
```

- 输出：stdout 为 JSON（含 `objects.dump.sha256`、`snapshot` 等）；日志在 stderr（token 已脱敏）。
- 退出码：`0` 成功；`1` 完整性/大小上限失败（未上传或已停止）；`2` 配置/凭据/wrangler 失败。
- 同一天重复执行会**覆盖**同日对象（幂等，对象键固定为 `dump.sql.gz` / `metadata.json`）。
- 本地 `backup-out/` 含 `dump.sql.gz`（PII）与 `metadata.json`：明文 `dump.sql` 上传后脚本即删除；剩余文件请勿提交仓库，排障后清理。

### 4.3 验证备份存在

wrangler 无 R2 对象列举命令，可用 Dashboard → R2 → `keitaro-d1-backups` → `backups/d1/...` 查看，或只取回 metadata 校验：

```powershell
node node_modules/wrangler/bin/wrangler.js r2 object get `
  keitaro-d1-backups/backups/d1/keitaro-benchmark-db/2026-12-17/metadata.json `
  --file metadata.json --remote
```

确认字段：`schemaVersion=1`、`database.name=keitaro-benchmark-db`、`objects.dump.sha256`、`snapshot.tables.conversions`、
`snapshot.revenue.approvedRevenue`、`snapshot.migrations.latest`。

## 5. 恢复演练（季度 + 重大迁移/发布前）

演练目标：证明「最近一份备份能导入独立库，且迁移链/行数/收入与备份基线一致」，并留存证据。

### 5.1 准备 SCRATCH D1（owner 操作）

```powershell
node node_modules/wrangler/bin/wrangler.js d1 create keitaro-restore-drill-20261217
# 记录输出中的 database_id（UUID）；库名必须以 keitaro-restore-drill- 开头
```

### 5.2 执行演练

```powershell
$env:CLOUDFLARE_API_TOKEN = "<token>"
$env:CLOUDFLARE_ACCOUNT_ID = "<account>"
node ops/scripts/prod/d1-restore-drill.mjs `
  --date 2026-12-17 `
  --scratch-db keitaro-restore-drill-20261217 `
  --scratch-db-id <scratch-uuid> `
  --work-dir restore-drill-out
```

- 脚本行为：下载 metadata + dump → 完整性校验 → 导入 SCRATCH（临时配置只绑定 `SCRATCH_DB`，`--config` 显式隔离）→
  在 SCRATCH 上查询行数/收入/`d1_migrations` → 与 metadata 基线比对 → 写 `restore-drill-out/restore-drill-report.json`。
- 默认演练结束清理本地明文 SQL / gz / 临时配置（保留 `metadata.json` 与报告）；`--keep-artifacts` 可保留排障（PII 注意清理）。
- 退出码：`0` 全部一致；`1` 完整性校验失败或快照不一致；`2` 配置/凭据/SCRATCH 目标守卫/基础设施失败。
- 报告关键字段：`pass`、`integrity.sha256Verified`、`migrations`、`rowCounts`、`revenue`、`mismatches`。

### 5.3 判定与失败处置（fail-closed）

| 失败现象 | 含义 | 处置 |
|---|---|---|
| `sha256 不一致` / `字节数不一致` / `解压失败` | R2 对象损坏或 metadata 与对象不匹配 | 不导入；用更早日期备份重试；排查 R2 写入/传输；不得手工改 sha256 蒙混 |
| `metadata 数据库 id 与当前 wrangler.jsonc 生产库不一致` | 拿错库/配置漂移 | 核对 `wrangler.jsonc` 与备份来源；不演练 |
| `dump key 不匹配` | 请求日期与 metadata 指向的对象不一致 | 核对 `--date`/`--prefix`/`--bucket` |
| `migrations` 不一致或 `SCRATCH 缺少 d1_migrations` | 迁移链未随 dump 恢复/导出缺迁移表 | 不通过；先修复导出/导入链路，重跑备份后再演练 |
| `table.*` / `revenue.*` 不一致 | 导入丢行/金额口径漂移 | 不通过；检查导入日志、`--max-bytes`、是否拿错对象；修复后重跑 |
| 目标库名/id 非 SCRATCH 或等于生产库 | 守卫拒绝（触网前） | 改用 `keitaro-restore-drill-*` 独立库 |

### 5.4 演练后清理（owner 操作，需明确批准）

- 删除 SCRATCH D1：`node node_modules/wrangler/bin/wrangler.js d1 delete keitaro-restore-drill-20261217`（破坏性，按 AGENTS.md §6 逐次批准）。
- 清理本机 `restore-drill-out/`（含 PII 的下载物如保留）与 artifact；报告/证据摘要可归档到 `docs/evidence/`。
- 演练**不**自动删除 R2 备份对象。

### 5.5 证据登记（AGENTS.md §5 四要素）

在 `docs/evidence/` 记录：基线 commit（`git rev-parse HEAD`）、演练日期（UTC）、备份日期/对象键、sha256、
`restore-drill-report.json` 摘要（migrations count/latest、各表行数、approvedRevenue、mismatches=[]）、执行人、退出码。
缺任一要素不得声称「恢复演练通过」。

## 6. 停用 / 回滚

- 停用备份：禁用或删除 `.github/workflows/backup.yml`；无 Worker 绑定/生产配置变更，无需回滚部署。
- 回滚脚本：`ops/scripts/prod/d1-backup.mjs`、`d1-restore-drill.mjs`、`backup-common.mjs` 为新增独立文件；移除不影响主链路。
- 已写入 R2 的对象不会自动删除；如需清理，按 R2 生命周期或 owner 明确批准后逐对象/批量删除。
- 迁移 `0093_retention_purge.sql` 与备份/恢复演练独立（见 `docs/d1-retention-and-outbox-proposal.md`）。

## 7. 已知限制 / 待 owner 完成

1. **尚未对真实账户执行首次备份与首次恢复演练**：本地测试用注入 exec/hooks 验证了全链路逻辑（含真实 SQLite 加载 dump 与比对），
   不能替代真实 R2 建桶/上传/下载与 D1 SCRATCH 导入证据。
2. R2 桶/token R2 Edit/lifecycle 是账户绑定项，需 owner 在 Dashboard 完成或确认；workflow 对缺失权限 fail-closed 并提示步骤。
3. `wrangler d1 export` 是否始终包含 `d1_migrations`：若导出格式变更导致缺失，备份会 fail-closed（`snapshotFromDumpSql` 报缺表），
   需按第 4.1 节排障，不得跳过迁移链校验。
4. 备份为每日全量；大库导出/导入受 D1 30s 单查询、5GB 导入文件、1 GiB 本方案上限等约束；超限时按报错调整（优先排查体积增长与保留清理）。
5. AE / KV / DO 不在本备份范围；D1 的 PII 随备份进入私有 R2，保留期须与隐私政策/合规口径一致。
