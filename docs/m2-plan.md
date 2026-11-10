# M2 里程碑实施方案 —— 点击热路径 + 去重 + 回传

> 2026-11-11 契约补充：当前 b13 已用于旧单值 subId，并非 cookie 证据；原 cookie 落预留 blob 的设想未实现。Sub ID 目标为十槽、至少五槽可筛选，见 `docs/db-plan.md` §2.2 / Issue #276；下文为 M2 历史阶段规划。d4 常量 1 不等于平台采样控制。

- 关联：`docs/90-PLAN.md` M2 → §4.3 AE 列合约、§5 ct3、T02/T03/T04 验收；`docs/m1-plan.md` M1 冻结的 token 字段名 / KV binding 名 / AE 槽位预分配。
- 范围：**自动化验收以本地可重复验证为主**。`--local` 仍是 M2 历史验收路径；人工联调可通过 `npm run dev:remote` 访问已授权的模拟生产 D1/AE 数据，不要求切换 Preview。部署与生产资源变更仍按发布门禁执行。
- 验收挂钩：T02 点击 TTFB < 300ms（硬门槛）、T03 去重 1 真 1 假、T04 回传幂等（第 2 次 `meta.changes = 0`）。
- 状态：**待 review-gate 评审**（未 APPROVED 前不进入执行）。

> 事实纪律：本文所有「官方文档出处」已附 URL；本地行为（如 AE 本地丢弃 datapoint）以 `[未验证]` 标注，执行时用 vitest mock 实测钉死。

---

## 0. 需求澄清（§11）

- 起因：M1 骨架已通，需把「点击→去重→入库→302」这条最热的芯跑通并立住 TTFB<300ms 硬门槛；Keitaro 对表的核心差异在「CF 全局网络 + 本地去重」。
- 最终目的：不是把 Keitaro 的每个字段搬过来，而是验证「Wayback Machine 诉求——CF Workers 能否承接 300ms 量级点击链路」这个可证伪命题；所以 M2 只做最小可测闭环（点击 + 唯一性 + 回传），不做 Offer/报表。
- 职能面命中：技术轴（后端点击链路 / 平台基建 CF 约束）、业务轴（归因去重方法论，非 Offer 选品）。
- 隐含假设（需评审核对）：KV 单次读可命中（TTL 30-300s 由 M4 写入侧保证）、DO 单写者天然串行化并发双击、AE 本地写入不入库故测试用 mock。

---

## 1. wrangler.jsonc 增量设计（全部 `--local` 先验证）

在 M1 现有配置（`name / main / compatibility_date / nodejs_compat / assets / d1_databases DB / vars ENVIRONMENT`）基础上追加，**不新增生产资源 ID**（本地未配置 = `wrangler deploy` 会被 hook 硬拦，正是我们要的）：

```jsonc
{
  "analytics_engine_datasets": [
    { "binding": "CLICK_AE", "dataset": "keitaro_click_events" }
  ],
  "durable_objects": {
    "bindings": [{ "name": "UNIQUE_DO", "class_name": "UniqueShard" }]
  },
  "migrations": [
    { "tag": "v2-do", "new_sqlite_classes": ["UniqueShard"] }
  ],
  "kv_namespaces": [
    { "binding": "DOMAIN_CONFIG_CACHE", "id": "KV_LOCAL_DOMAIN_CONFIG_ID_PLACEHOLDER" },
    { "binding": "LANDING_PAGE_CACHE", "id": "KV_LOCAL_LANDING_PAGE_ID_PLACEHOLDER" }
  ],
  "assets": {
    "directory": "./assets",
    "run_worker_first": ["/c/*", "/api/*"]
  }
}
```

要点与 `--local` 行为：

- **`new_sqlite_classes` 而非 `new_classes`**。官方：新 DO namespace 必须用 SQLite 存储后端，KV-backed 已不被支持（Workers Free 也只用 SQLite）。出处：https://developers.cloudflare.com/changelog/post/2026-07-09-restrict-new-kv-backed-namespaces/ ；迁移写法出处：https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/#create-sqlite-backed-durable-object-class
- DO 迁移 tag 全局唯一：M1 无 DO，故从 `v2-do` 起（与 D1 的 `0000_init` 迁移体系独立）。`quebec`/`deleted_classes` 本轮不用。
- `analytics_engine_datasets.dataset` 本地即使写了名字，`wrangler dev` 也不会真正建数据集，datapoint **本地被丢弃** `[未验证]`（官方 AE 本地无独立数据集，「dev 模式下事件被忽略」见 wrangler AE 说明）。
- KV：本地 `wrangler dev` 有本地持久化（`.wrangler/state`），但**没有全局命名空间 id 也行**——本地用占位 id，代码不依赖真实 id；`wrangler kv key get/set` 只对 `--remote` 有意义，本地写 KV 配置用 `.dev.vars` + 应用层 seed 或直接 scripts 内先 `put`。
- 本地密钥：新增 `.dev.vars`（**git 忽略**），内容：
  - `CLICK_TOKEN_SECRET=<本地测试用随机串>`
  - `CLICK_TOKEN_SECRET_PREVIOUS=<本地测试用随机串B>`
  - `POSTBACK_KEY=<本地测试用串>`
  - 生产 `wrangler secret put` 在 M4，本轮不碰。

令 `Env` 冻结型（`src/types.ts` + `wrangler types` 再生成的 `worker-configuration.d.ts`）新增：

```ts
CLICK_AE: AnalyticsEngineDataset;
UNIQUE_DO: DurableObjectNamespace;
DOMAIN_CONFIG_CACHE: KVNamespace;
LANDING_PAGE_CACHE: KVNamespace;
CLICK_TOKEN_SECRET: string;
CLICK_TOKEN_SECRET_PREVIOUS: string;
POSTBACK_KEY: string;
```

---

## 2. AE 40 列布局契约（append-only）

AE `writeDataPoint` 单次 ≤20 blobs / ≤20 doubles / 1 index（≤96B），槽位一旦上线即**冻结、只追加不改写**（§4.3 append-only）。`index` 选 campaignId（宇内查询=按 campaign 切片的主键）。对齐 m1-plan 业务侧预分配的报告维度（date_hour/campaign/source/geo/device/conversion-type）。

本节目前只占用部分槽位（M3 报表补齐，**已占槽位本轮写入**，空槽留白不占位跳号）：

| 类型 | 槽位 | 字段 | 说明 |
|---|---|---|---|
| index | — | campaignId | 单一索引，≤96B |
| blob | b1 | clickId | 事件 UUID |
| blob | b2 | offerId | token 携带 offerId（非目标 URL） |
| blob | b3 | flowId | 流量别名 |
| blob | b4 | landingId | LP 别名 |
| blob | b5 | sourceId | 渠道（M3 由参数映射，本轮可为空串；**语义收窄为「渠道」，子渠道另落预留 blob，勿扩展 b5**） |
| blob | b6 | country | geo 报告维度（本轮空串） |
| blob | b7 | device | UA 粗解析（本轮空串） |
| blob | b8 | os | 设备 OS（本轮空串） |
| blob | b9 | browser | 浏览器（本轮空串） |
| blob | b10 | is_bot | "1"/"0"（本轮由 UA 简单判，可为空） |
| blob | b11 | referrer | 来源页（本轮空串） |
| blob | b12 | ts | 事件发起时间（ISO） |
| double | d1 | isUnique | 1=unique / 0=repeat（DO 判定结果） |
| double | d2 | cost | 本轮恒 0（M4 投流结算填） |
| double | d3 | revenue | 本轮恒 0（回传归属填） |
| double | d4 | _sample_interval | 必须为 1（否则 AE 当采样样本，报表需加权校正） |
| (double d5–d20 / blob b13–b20) | — | 预留 | **本轮不写**，M3 报表维度/回传转换字段 token 冻结留槽 |

`writeDataPoint` 非阻塞、**不得 await**（避免拖慢热路径）；内部 `cloudflare:` 类型绑定即可，不引新依赖。解释：https://developers.cloudflare.com/analytics/analytics-engine/worker-api/

---

## 3. DO 唯一性设计（UniqueShard）

- **分片键 = campaignId**：`UNIQUE_DO.idFromName(campaignId)` → 同 campaign 的点击进同一 DO 实例，单写者模型。
- **去重判据枚举**（`isUnique` 的来源，取互斥其一；本轮实现 `ip` / `ip_ua` 两个并留扩展）：`ip` / `ip_ua` / `cookie` / `fingerprint` / `parameter` / `none`。判据类型存 DO 内（key 前缀区分），M3 可配置化。
- **默认判据 ip_ua + cookie 槽位（业务会签修订 2）**：行业共识（Keitaro/Cake/Tune）默认 `ip + user-agent`（ip_ua）为「唯一性与误伤」间的折衷——单 IP 会被 NAT 出口折叠误杀、纯 UA 被共享设备放大漏判，组合最稳。**本轮判重主走 ip_ua**；同时落 cookie 槽位写入（响应 Set-Cookie + 后续请求读取），**cookie 命中仅作 repeat 佐证、不进 DO 判重内存**——把 cookie 槽位与读取逻辑搭好，避免 M3 再来改已冻结的判据枚举/热路径。
- **cookie 佐证去向（评审问题 C）**：本轮 cookie 命中结果**只写 AE 预留 blob（b13+ 留空槽辅助，仅佐证、不锁槽位语义）**，不进 AE b1–b12 已占槽位，也不作为双精度 c1-cN 主判据；M3 若需 cookie 独立报表维度，在预留区落（append-only 允许）。
- **内存 LRU ~50k**：`Map` 自带插入序，超上限 `Map#keys().next()` 淘汰最旧；命中 O(1)。
- **SQLite 持久化落盘**：因 `new_sqlite_classes`，可用 `this.ctx.storage` 的 key-value API 同步写；既要用 LRU 又要持久化，选择：**入内存 LRU 为主，落 `storage` 记为辅助**。并发下同 key 双击在单写者内天然串行，第 2 次仍判 repeat（实现：`检查(读 LRU)→未命中则查 storage→写回`）。
- **判定后置**：DO 返回 `{ isUnique: boolean, dupe: string }`，热路径据此写 AE + 记为一个完整事件行（归属方式见 §5 测试）。
- 官方出处：单写者/多实例并发一致性 —— https://developers.cloudflare.com/durable-objects/reference/using-durable-objects/#single-writer-multi-instance ；分片 via `idFromName` —— https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/
- **风险红线**：DO 不接受 `await import` 后的类暴露在 worker 外层（Hono 测试在 vitest 下可 mock binding）；本地 `--local` 下 DO 持久化到 `.wrangler/state`，多次 run 保留（用 `--persist` 行为验证）。

---

## 4. ct3 签名服务

无论如何，token 只是**引用**（携 offerId），**不带目标 URL**（防开放重定向）。目标解析在热路径内完成：token→offers 表→alias→URL。

- 类：`src/lib/ct3.ts`，`sign(payload)` / `verify(token)` 两函数，纯函数、无绑定依赖、可单测。
- 载荷（m1-plan 冻结字段名，不可改）：`clickId` / `campaignId` / `offerId` / `flowId` / `landingId` / `variant` / `issuedAt`。
- **clickId 生成时机（评审问题 B）**：`clickId`（= AE b1）**每次命中在热路径动态生成**（每击新 UUID），不与 token 预签复用——否则预签 token 复用会让多点击事件共用一个 clickId，去重/明细失真。token 由谁签发：click 服务在 302 前现场签发。
- 签名：HMAC-SHA256 → 前 16 字节（128-bit）→ base64url；`CLICK_TOKEN_SECRET`（当前）+ `CLICK_TOKEN_SECRET_PREVIOUS`（上轮，仅用于**验证**回退）。
- 有效期：7 天；`issuedAt` 校验，过期即 422。
- 恒定时间比较：逐字节 `crypto.subtle` 或手工不等提前返回前先 full-pump 长度相同串（禁止 `===` 于签名字节）。
- 糖：verification 失败一律 422 返回 JSON `{ ok:false, status:422 }`，不回显原因（不分「过期/签名错」，避免 oracle）。
- **alias→URL 解析失败兜底（业务会签修订 1）**：token 验证通过但 offers 表查不到 offerId，或 alias 无 URL 映射时，热路径**必须返回 404/422 明确失败**，绝不静默放行到不可控目标（防「解析不中空跳」）——本轮就落这个行为分支，白名单本身仍延 M4。
- 官方出处：HMAC 密钥轮换范式 —— https://developers.cloudflare.com/workers/runtime-apis/web-crypto/ ；Web Crypto `crypto.subtle` HMAC。

---

## 5. 测试策略

**单元（vitest，注入 mock binding，无网络/无真实资源）** `src/**/*.test.ts`：

- `lib/ct3.test.ts`：sign→verify 真/假/过期/换钥（PREVIOUS 仍验真）/篡改返回 false。
- `routes/click.test.ts` / `routes/postback.test.ts`：mock `DB / UNIQUE_DO / CLICK_AE / 两个 KV`。
  - AE 本地丢弃 datapoint → 用一个可收集的 mock `writeDataPoint`（vitest `vi.fn`）捕获**调用那一刻的 blob/double/index**，断言槽位与 §2 契约严格一致。
  - KV 配置：mock `KVNamespace.get` 返回预埋 offer JSON（含 alias→URL 映射），断言热路径只读配置 1 次即可 302。
  - **回传幂等真路径（业务会签修订 4）**：因本轮无真 conversions 表，`meta.changes` 不能对空操作空转假通过。用 mock D1（vitest）断言 **同名 `conversion_id` 的 insert 语句被调用 2 次**、且第 2 次走 `ON CONFLICT` 命中（`meta.changes = 0`）——不是对空操作返回 0。
- **集成（`ops/scripts/dev/*.mjs` 对 `wrangler dev --local`）**：
  - `hit-click.mjs`：T02，N=1000 次真实请求，采 TTFB，输出 p50/p95/p99 + 是否全部 <300ms。
  - `dup-click.mjs`：T03，同一访客 2 个并发点击 → 1 个 `true` 1 个 `false`（用同 `ip`/`ua` 头）。
  - `postback-twice.mjs`：T04 **集成层只跑校验失败路径**（坏 key / 坏 conversionId → 4xx）。真实 `ON CONFLICT` 幂等与真表一并留 M4 实证——本轮不建 conversions 表（红线 7），故集成脚本不对空操作返回 `changes=1/0`（避免空转假通过）；**同 conversion_id 第 2 次 `changes=0` 的实证落在 vitest mock 层（§5 修订 4），M4 建表后在真实 D1 复核**。
  - 依赖本机已跑 `wrangler dev --local`（脚本内 `curl -s localhost:8787` 探活，读制端口由 env 或默认 8787）。
- 覆盖映射：T02→§6 步骤 4 门槛；T03→步骤 5；T04→步骤 6。全部通过留证据（命令 + 关键行输出 + 退出码）。

---

## 6. 编号执行序列（含验证命令与阈值）

1. **改 `wrangler.jsonc`**（§1 增量）+ `wrangler types` 再生类型；`npx tsc --noEmit` 0 错。
2. **写 `src/lib/ct3.ts` + `src/routes/click.ts`（`GET /c/:token` 显式前缀）+ `src/routes/postback.ts` + `src/lib/ae.ts`（槽位工厂）+ `src/durable/UniqueShard.ts`**；按 §5 mock 写单元测试。
3. `npx vitest run` 全绿；`npx tsc --noEmit` 0 错；`husky` 门禁过（`npm run typecheck && npm test`）。
4. **T02（点击 TTFB）**：`wrangler dev --local` 后 `node ops/scripts/dev/hit-click.mjs`。**硬门槛 p100 < 300ms**；并输出 p50/p95/p99 存档（p95 在 90-PLAN 记为趋势基线，不以阈值判过）。
5. **T03（去重）**：`node ops/scripts/dev/dup-click.mjs` 断言并发 2 击 = `1 true / 1 false`，退出码 0 判过。
6. **T04（回传幂等）**：`node ops/scripts/dev/postback-twice.mjs` 断言**集成层校验失败路径**（坏 key/conversionId → 4xx）退出码 0 判过；**同 conversion_id 第 2 次 `changes=0`** 由步骤 3 vitest mock 层实证（§5 修订 4），真实 ON CONFLICT 幂等 M4 建表后复核。
7. `wrangler d1 execute keitaro-benchmark-db --local --file migrations/0000_init.sql` 复核幂等（M2 不新增 D1 表，仅确认 conversions 相关**尚未加**——见红线）。
8. 汇总三份脚本输出留痕；`git add` 原子提交 `feat(M2): 点击热路径+去重+回传（--local 验证通过）`，**含 co-author 行**。**不 push / 不 deploy**（push 由主会话决定并走代理）。

---

## 7. 已知坑位表（官方出处 / `[未验证]`）

| 坑 | 处置 | 出处 |
|---|---|---|
| DO 新 namespace 只能用 SQLite（`new_classes` 被拒） | 用 `new_sqlite_classes`，勿写 `new_classes` | https://developers.cloudflare.com/changelog/post/2026-07-09-restrict-new-kv-backed-namespaces/ |
| `wrangler typegen` 是未知参数（wranger 4.157 改用 `wrangler types`） | 统一用 `wrangler types` | 本机实测 `[未验证]` 官方文档；执行时核对在 90-PLAN §7 已有记录 |
| AE 本地 dev 不落库，`writeDataPoint` 被丢弃 | vitest mock 收集断言槽位契约；不 await | `[未验证]`（wrangler AE dev 行为），执行阶段实测 |
| AE `_sample_interval` 非 1 会被当采样样本 | d4 恒写 1 | https://developers.cloudflare.com/analytics/analytics-engine/sampling-intervals/ |
| DO `ctx.storage` 在 `--local` 持久化到 `.wrangler/state`，重跑残旧状态 | T03 前清 `.wrangler/state` 或多实例测试用不同 campaignId | https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ |
| KV 本地无全局 id 即可跑（占位 id） | 代码不依赖真实 id | `[未验证]`，执行实测 |
| assets 吞 `/` 但 API 前缀已由 Hono `notFound` 兜住 | 保持 M1 的 `/api/*` 前缀约定，新路由全走 `/api/` 或显式占 `/click/` 别跟 assets 撞 | 见 `src/app.test.ts` 的 404 测试 |
| **点击端点根通配 `/:token` 与 assets 抢路由（评审问题 D）** | **点击端点定为显式前缀 `GET /c/:token`**（非根通配），worker-first 由 Hono 兜住 + assets 只服务资源帧；写入 `wrangler.jsonc assets.run_worker_first: ["/c/*", "/api/*"]`（或等价）保证 Worker 不输给 assets。执行域名层再实测 | 见 `wrangler.jsonc` / `src/index.ts` |
| Windows EPERM / wrangler dev 进程残留 | `netstat -ano | grep ":8787"` 找真 PID 后 `taskkill //PID <pid> //F` | 本机实操已知 |
| DO 类在 Hono 测试里不绑真运行时 | vitest 用 mock binding（`env.UNIQUE_DO` 传假 DurableObjectNamespace） | https://developers.cloudflare.com/durable-objects/examples/testing-with-durable-objects/ |
| `crypto.subtle` 在 nodejs_compat 下可用，Hono 测试环境也需 | 统一经 `globalThis.crypto`，vitest 默认提供 | `[未验证]`，执行实测 |

---

## 8. 范围红线（违反即停）

1. **M2 历史验收不 `wrangler deploy`、不建生产资源**（DO/KV/AE dataset/secret/domain 全延后 M4），自动化验证使用 `--local`。人工 remote-binding 联调可读写现有模拟生产数据；删除、purge、清理等不可逆操作仍需单独批准。
2. **不改 `@generated`**（`worker-configuration.d.ts`、`wrangler types` 产物）——手写类型只在 `src/types.ts`。
3. **不手造密钥/真实 secret 入库**：`.dev.vars` 走 gitignore；真实生产密钥由 `wrangler secret put`（M4）。
4. **开放重定向约束**：token 只携 offerId 引用、**绝不带目标 URL**；目标 URL 只从 offers 表 alias→URL 映射出。
5. **AE 槽位 append-only**：已占槽位不动；M3 仍在预留区加，不改本轮 d1–d4 / b1–b12 语义。
6. **最小变更**：只加 M2 所需文件与绑定；不重构 M1 已冻结的 `src/app.ts` / `src/types.ts` 存量字段；不引入新依赖。
7. **M2 不新增 conversions 表**（回传幂等这里只做到「插入去重语义预留」，真实 `conversions` 表在 M4 建表脚本落地），回传端点本轮只做校验 + `meta.changes` 语义验证；remote-binding 联调的普通测试写入已获授权，删除/清理仍需单独批准。

---

## 验收与度量（§12 对应）

- **KPI**：T02 点击 TTFB **p100 < 300ms**（硬门槛）；T03 并发双击 1 真 1 假；T04 回传 2 次 `meta.changes = 1/0`。p95 为趋势基线，不设阈值。
- **脚本与功能一一对应**：`hit-click.mjs`↔T02、`dup-click.mjs`↔T03、`postback-twice.mjs`↔T04；脚本随交付入库 `ops/scripts/dev/`。
- 量化口径：无前端渲染、无 RUM，本里程碑只考核服务端 TTFB，与 benchmark-targets.md 的 300ms 对齐（如文件未列则本计划自建该基线并标注）。
