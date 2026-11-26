# 共享 Flow 迁移对账与回滚（migration 0063）

适用范围：`migrations/0063_campaign_flows.sql`（B2a 共享 Flow 模型）在生产 D1 的落地、对账与回滚。
相关代码：`src/lib/campaign-flows.ts`、`src/lib/flow-config.ts`、`src/lib/live-config-cache.ts`、`src/lib/flow-drafts.ts`、`src/routes/flow-favourites.ts`。

## 1. 这个迁移改了什么

| 对象 | 变更 | 可逆性 |
|---|---|---|
| 新表 `campaign_flows` | Campaign ↔ Flow 关联表；路由字段（weight / position / is_default / state / collect_clicks）落在关联上 | 需**先** `DROP TRIGGER`（`campaign_flows_publication_*` / `flow_shared_*` 仍引用本表）再 `DROP TABLE`；无外部 FK，顺序见第 5 节 |
| 回填 | 每条 `flows.campaign_id` 非空的 legacy Flow 插一条关联；先全部 Regular，再把每个 Campaign 最新的一条提升为 Default/Forced | 幂等（`ON CONFLICT DO NOTHING`） |
| 部分唯一索引 | `idx_campaign_flows_default`、`idx_campaign_flows_forced`（`WHERE is_default = 1` / `= 2`） | `DROP INDEX` |
| 发布扇出触发器 | `campaign_flows_publication_*`（关联写失效该 Campaign 快照）、`flow_shared_*`（Flow 主表/rows/landing_pool/offer_pool 写入扇出到所有引用 Campaign） | 逐个 `DROP TRIGGER` |
| `flows.campaign_id` | **保留并继续维护**，但已降级为**派生镜像**：每次 attach/detach 后由 `refreshFlowCampaignMirror` 重算（有剩余关联取最小的那个，无则 `NULL`），不再是权威归属 | 回滚依赖它 |

回滚前提已核实：`src/lib/flow-drafts.ts` 仍把 `campaign_id` 写在 `flows` 的 INSERT/UPDATE 字段里（`fields` 数组 + `replacementCampaignId` 分支），移动 Flow 时同步 `detachFlow` + `attachFlows`。

**注意镜像列与迁移前的差异**：一旦某个 Flow 被多个 Campaign 关联过，`flows.campaign_id` 的取值由 `refreshFlowCampaignMirror` 决定（剩余关联中最小的 campaign id），不再等于迁移前的原归属。因此回退到旧版本代码后，旧代码对该 Flow 的归属判断是「多归属压缩成一个」，而不是「迁移前原值」；这正是第 6 节所述模型回退固有限制的具体表现，回滚评估时必须按此口径判断影响面，不能假设归属与迁移前逐条一致。

## 2. 部署前检查

```bash
# ① 迁移文件未命中 expand-only 禁改语句（DROP TABLE / DROP COLUMN / RENAME / ALTER ... DROP）
node ops/scripts/dev/expand-only-guard.mjs

# ② 远程已应用迁移是本地迁移链的子集（无库外改动）
node ops/scripts/dev/d1-drift-check.mjs
```

两条都必须 exit 0 才能继续。需要 `CLOUDFLARE_API_TOKEN`（D1 读）；大陆出口另设 `HTTPS_PROXY`。

## 3. 部署后对账（硬门槛）

```bash
node ops/scripts/dev/campaign-flows-migration-report.mjs
```

判据：

| 退出码 | 含义 | 处置 |
|---|---|---|
| `0` | 每条 legacy Flow 都有关联，且每个 Campaign 至多 1 个 Default / 1 个 Forced | 放行 |
| `1` | 有未关联的 legacy Flow，或出现重复 Default/Forced | 按 §4 人工处置，**不得放行** |
| `2` | wrangler 调用/解析失败 | 基础设施问题，修好后重跑；不得当作通过 |

脚本查询三条互不依赖的计数（一次往返）：`unlinked`（legacy 有归属但零关联）、`dupDefault`、`dupForced`，外加 `total` / `legacyTotal` 用于区分「迁移没跑」与「本来就没有 legacy Flow」。

自测（不碰远程）：

```bash
node ops/scripts/dev/campaign-flows-migration-report.test.mjs
```

**迁移前后点击决策 parity（本地已实测，2026-11-26）**

结论：在**合法的迁移前数据**（每个 Campaign 至多 1 个 Default、至多 1 个 Forced）上，迁移前后每个 Campaign 的「可见 Flow 集合 + 路由属性（kind/weight/position/state/mode/offerId）」逐项一致：

```text
PARITY=0
campaign "1": beforeFlows 3, afterFlows 3
campaign "2": beforeFlows 2, afterFlows 2
failures: []
```

实测方式：`node:sqlite` 内存库只应用 `0001..0062`，按迁移前形状播种（`flows.campaign_id` 单归属，覆盖 Default / Weighted Regular / Forced / Independent 四种路由形态），记录每个 Campaign 的决策行；再应用 `0063` 用关联语义重新记录并逐行比对。

**唯一会改变的合法输入：同一 Campaign 存在重复 Default/Forced。** 这种数据在迁移前是无效状态，迁移的 `ROW_NUMBER` 步骤会确定性地**保留最新一条**（`ORDER BY updated_at DESC, rowid DESC`）并把其余降级为 Regular：

```text
campaign 1: before kinds 10:1 11:0 12:2 13:1
            after  kinds 10:0 11:0 12:2 13:1     # 13 保留 Default，10 降为 Regular
```

若该 Campaign 的重复 Default 是**无意的**（历史手工写入），降级后默认路径仍由最新一条承担，无需处置；若**有意**（例如两个 Default 各自承担不同 Offer），迁移后需按 §4-C 为被降级的那条重新指派目标。这条差异必须在发布对账时按 §3 的 `dupDefault` 计数确认，不能默认「本库没有重复 Default」。

## 4. 失败处置

**A. `unlinked > 0`（legacy Flow 没有关联）**

回填漏行或关联被手工删除。重跑回填（幂等）：

```bash
npx wrangler d1 execute keitaro-benchmark-db --remote --command "INSERT INTO campaign_flows (campaign_id, flow_id, weight, position, is_default, state, collect_clicks, created_at, updated_at) SELECT campaign_id, id, weight, position, 0, state, collect_clicks, created_at, updated_at FROM flows WHERE campaign_id IS NOT NULL AND campaign_id <> '' ON CONFLICT(campaign_id, flow_id) DO NOTHING"
```

`is_default` 一律先写 0，再由 §4-C 的步骤提升——一次 INSERT SELECT 看不到自己新插的行，同批提升会漏。

**B. `dupDefault` / `dupForced` > 0**

部分唯一索引本应阻止，出现即说明索引缺失或被绕过。先查是否缺索引：

```bash
npx wrangler d1 execute keitaro-benchmark-db --remote --command "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='campaign_flows'"
```

缺则重建（建之前必须先降级重复行，否则索引创建失败）：

```sql
UPDATE campaign_flows SET is_default = 0
WHERE is_default IN (1,2) AND rowid NOT IN (
  SELECT kept.rowid FROM (
    SELECT rowid, ROW_NUMBER() OVER (PARTITION BY campaign_id, is_default ORDER BY updated_at DESC, rowid DESC) AS rank
    FROM campaign_flows WHERE is_default IN (1,2)
  ) AS kept WHERE kept.rank = 1);
```

**C. 提升 Default/Forced**：只在目标 Campaign 尚无同类时提升，避免再次制造重复。

```sql
UPDATE campaign_flows SET is_default = 1
WHERE is_default = 0
  AND flow_id = (SELECT f.id FROM flows f WHERE f.campaign_id = campaign_flows.campaign_id AND f.is_default = 1
                 ORDER BY f.updated_at DESC, f.id DESC LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM campaign_flows e WHERE e.campaign_id = campaign_flows.campaign_id AND e.is_default = 1);
```

`is_default = 2`（Forced）同理替换常量。

## 5. 回滚

**触发判据**（任一成立即回滚，不靠"再观察"）：

- 对账脚本持续 exit 1 且 §4 处置后仍不复原；
- 点击链路出现 Flow 选路错误（同一点击在迁移前后选中不同 Flow），且已排除数据本身变化；
- 快照发布持续失败导致 Campaign 运行时停在旧快照。

**步骤**（顺序不可颠倒）：

1. 回滚 Worker 代码到迁移前版本（`ops/run.mjs deploy prod --yes` 走正常发布通道，禁止裸 `wrangler deploy`）。
2. 确认点击与快照恢复正常：`node ops/scripts/dev/cloud-health.mjs`（`/api/health` 200）。
3. 数据层**保持不动**。旧代码只读 `flows.campaign_id`，该列由新代码按剩余关联持续重算（多归属压缩为最小的 campaign id），因此无需删表；`campaign_flows` 留在库里不影响旧代码。回滚前先按第 1 节的镜像列口径核对哪些 Flow 是多归属，避免把「压缩后的归属」误判成数据丢失。
4. 只有在确认要彻底放弃共享 Flow 模型、且已取得用户书面批准后，才执行：

```sql
DROP TRIGGER IF EXISTS flow_shared_offer_delete;   -- 以及 0063 中全部 flow_shared_* / campaign_flows_publication_* 触发器
DROP INDEX IF EXISTS idx_campaign_flows_forced;
DROP INDEX IF EXISTS idx_campaign_flows_default;
DROP INDEX IF EXISTS idx_campaign_flows_flow;
DROP TABLE IF EXISTS campaign_flows;
```

第 4 步是**不可逆删除**，按仓库红线须单独取得用户明确批准；回填数据丢失后只能靠 `flows.campaign_id` 重建单归属，多 Campaign 共享关系不可恢复。

**回滚演练结论（本地 SQL 层，2026-11-27，D1 尚未部署）**

第 3 步「数据层保持不动即可」不是推断，而是把两条读路径跑在同一份发布后数据上得到的结论。演练用 `node:sqlite` 内存库：应用 `0001..0062` 并按迁移前形状播种（C1 有 Default+Weighted，C2 有 Default+Regular），记录迁移前答案；应用 `0063` 后执行一次真实发布形态的操作集——把 C1 的 Weighted Flow 共享给 C2、经 attach API 设 per-Campaign 覆盖、编辑 Flow 自身路由并传播到关联、detach C2 唯一的 Regular Flow，再按 `MIRROR_UPDATE_SQL` 重算镜像；然后分别用**共享读路径**和**回滚后的 legacy 读路径**求值：

```text
DRILL=0
shared    C1: 10 kind=1 w=60 p=1 …. 11 kind=0 w=40 p=2 ….
          C2: 11 kind=0 w=25 p=4 …. 20 kind=1 w=100 p=1 ….
rolledBack C1: 10 kind=1 w=60 p=1 …. 11 kind=0 w=40 p=2 ….
          C2: 20 kind=1 w=100 p=1 ….
documented: C2/11 —— Flow 被 ≥2 个 Campaign 共享，回滚后只归属镜像那个（本演练为 C1）
failures: []
```

判据是四条：① 任何 Campaign 不得在回滚后**失去全部路由**（真实故障）；② 仍可见的 Flow 不得出现「文档未记载」的路由变化；③ 不得出现回滚后才有的、共享模型下不可见的 Flow；④ 任何**零关联** Flow 的镜像列必须是 `NULL`（否则旧代码会通过陈旧镜像继续服务一个已被 detach 的 Flow——正是 `detachFlow` 的 DELETE+重算同批要防的 P0）。演练结果：C1 的路由在回滚前后完全一致；C2 只少了共享扩展的 Flow 11，属于第 1 节与第 6 节已记载的多归属退化；`failures` 为空。

判据③单独说明：把「共享读路径」与「回滚后读路径」直接对比**看不出**陈旧镜像——两条路径都会返回该 Flow，只是理由不同。因此判据④直接查关联表与镜像列的一致性，而不是靠两条读路径互相印证。这一点有负载性测试覆盖（把某个零关联 Flow 的镜像改成非 NULL，演练必须报 `mirror names a Campaign but the Flow has no association`）。

复跑入口：`node ops/scripts/dev/campaign-flows-rollback-drill.test.mjs`（3 项：结论成立 / fixture 形状 / 陈旧镜像必须被抓到）。测试从 `migrations/` 目录**现场读取**迁移文件，不复制一份 SQL，因此迁移改动后演练口径自动跟随；本段结论与测试任一改动必须同步另一处。

**这次演练证明与不证明什么**：它证明「数据形状无需变动、旧代码仍能对每个 Campaign 选出非空路由」；它**不**证明生产部署本身可回滚——真实回滚仍是部署后执行 `ops/run.mjs deploy prod --yes` 到迁移前版本 + `cloud-health.mjs` 复核，尚未在本机以外验证。

## 6. 已知边界

- 回滚后共享关系（一个 Flow 被多个 Campaign 引用）会退化为只有 `flows.campaign_id` 那一个归属生效；这是模型回退的固有限制，不是缺陷。
- 归档 Flow 的保护只统计**未归档** Campaign（`listFlowCampaigns` 已过滤 `campaigns.archived_at`）。已归档 Campaign 不再服务流量、也无法通过 attach API 解绑，把它们算进 `referencedBy` 会让 Flow 永久无法归档且指引指向操作员无法处理的 Campaign。`campaign_flows` 里指向已归档 Campaign 的关联行会保留，直到该 Flow 被彻底删除（届时 `DELETE FROM campaign_flows WHERE flow_id = ?` 一并清理）。
- 所有「按 Campaign 枚举 Flow」的读路径必须走 `campaign_flows` 关联（或 `flow-visibility.ts` 的共享规则），**不得用 `flows.campaign_id`**。该列只是派生镜像，SSOT 是关联表；按镜像枚举会让非镜像 Campaign 看到错误的 Flow 集合（激活校验、诊断、发布守卫、目标归档拦截均已按此修正）。
- 拼 SQL 时**禁止 `SELECT f.*, link.campaign_id AS campaign_id`**：这会产生两个同名 `campaign_id` 列，SQLite 对裸列名解析到**第一个**（即 `f.*` 的镜像列），等于静默退回镜像语义。需要关联列时逐列显式列出。
- 同一条规则也适用于**路由字段**：`SELECT f.*, COALESCE(cf.weight,f.weight) AS weight, … AS is_default/state/collect_clicks` 同样产生 5 个重名列。两个热路径读取器（`live-click-config.ts`、`flow-config.ts`）现在统一用 `flow-visibility.ts` 的 `flowRowColumns()` 显式列出全部列，`flow-visibility.test.ts` 用 `columns()` 断言「每个列名恰好出现一次」并校验列集合等于 `pragma_table_info('flows')`。**JS 行对象取最后一个（别名），SQL 层裸名取第一个（镜像）**——所以基于 JS 断言的测试看不出这个缺陷，必须直接断言列名不重复。
- `flows.campaign_id` 的镜像值按 `CAST(campaign_id AS INTEGER), campaign_id` 取最小关联，不按 TEXT 字典序（否则 `'10'` 会排在 `'2'` 前面）。它只服务回滚读与「全局无关联」兜底，两种排序都可用，但必须是确定且与文档一致的那个。
- 对账脚本只读，不做任何写入；所有修复动作均由人工执行并在 Issue 留痕。
