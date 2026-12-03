# Task Report — Batch-4 · W-E E1：#544 Offer CSV 批量导入（后端差距 K4）

## 状态
**DONE** — 新增后端 Offer 批量导入端点（update-or-create / upsert），通过全部本地验证并已提交。

## 范围与边界
- 工作树：`D:\suyee\affiliate\track-we`，分支 `module/w-e-parity`（基于 origin/main `a5e0d698`）。
- 写集仅限后端 Offer/导入相关：
  - `src/lib/offer-import.ts`（新增）
  - `src/lib/offer-import.test.ts`（新增）
  - `src/routes/admin.ts`（修改）
  - `src/routes/admin.test.ts`（修改）
- 禁区遵守：**未触碰** `web/src/`、`migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`；无新增 DB 迁移（复用既有 offers 表）。

## 背景判断（重要）
`a5e0d698` 上已存在一个 create-only 的 `POST /api/admin/offers/import`（逐行新建、同 name+network 键跳过），并伴有既有单测 `admin.test.ts` 的 `#544 Offer CSV 批量导入（K4）`断言**跳过**语义。本 brief 要求**「同名已存在则更新、否则新建」**的 update-or-create 幂等，二者语义冲突。为**不破坏既有测试**（硬约束），新增独立端点 `POST /api/admin/offers/import-upsert` 承接 upsert 需求；既有 `/import` 保持原语义不变、测试保持绿。

## 接口设计
- 端点：`POST /api/admin/offers/import-upsert`
- 鉴权：由 `app.ts` 的 `requireAdmin(/api/admin/*)` 统一覆盖（本路由不重复）。
- 请求体：`{ rows: Row[], dryRun?: boolean }`
  - `rows`：CSV 已由客户端解析为 JSON 行数组（与转化导入同分片契约，客户端负责大文件手动分片）。
  - `dryRun=true`：只校验不写。
- 上限防护：`OFFER_IMPORT_MAX_ROWS = 5000` 行/请求；空数组 400、超上限 400、非 JSON body 400。body-limit 由 Worker 平台层兜底。
- 回执：
  ```json
  { "ok": true, "total": N, "valid": M, "inserted": A, "updated": B,
    "skipped": [{ "index", "reason" }], "failed": [{ "index", "reason" }], "dryRun": false }
  ```
  - `total` = 请求行数；`valid` = 通过行校验+schema 校验的行数；`inserted` = 新建数；`updated` = 更新数。
  - `skipped` = 同批次内重复幂等键被跳过的行（仅首次出现被处理）。
  - `failed` = 非法行/写失败行，含 0 基 `index` 与 `reason`（不整体回滚，逐行隔离）。

## CSV 字段映射与校验（行级）
纯校验在 `src/lib/offer-import.ts` 的 `validateOfferImportRow`，字段均为 JSON 行对象的驼峰/下划线映射：
| CSV/JSON 列 | 语义 | 校验 |
|---|---|---|
| `name` | Offer 名称 | 必填，trim，≤200 |
| `url` | 目标 URL | 必填，trim，≤2048，必须为绝对 `http(s)://` 且带 hostname（复用 `validOfferUrl`） |
| `status` | 状态 | 枚举 `active|paused|archived`；空值缺省 `active` |
| `network_id` | 关联 Affiliate Network | 可选，≤128 |

逐行首条错误即报（减少噪音）；非法行计入 `failed`，不阻断其余行。除上述核心字段外不扩展（payload 仅 `{name,url,status[,network_id]}`），经 `offerSchema.safeParse` 兜底复核后再写。

## 幂等策略（明确实现一种）
选型：**按 `name + network_id` 判重**（network_id 空则匹配 `network_id IS NULL`），与既有 `/import` 判重键完全一致，保证两端点对同一业务 Offer 身份收敛。
- 目标不存在 → 新建（`createEntityObject`）。
- 目标已存在（未归档）→ 更新（`updateEntityObject`，见下）。
- 同批次内重复出现同键 → 后续行记 `skipped`。

该策略写入共识并被测试覆盖。

## 与既有 CRUD 语义对齐
为避免导入更新与「手改 Offer」偏离，将既有 `PUT /api/admin/:name/:id` 的全量更新管线（zod 校验 → 激活/独立目标/生命周期守卫 → D1 写 → 读回 → KV 快照发布 → 版本化主动失效）**原样提取**为模块级 `updateEntityObject(c, name, id, body)`，`PUT` 路由改为调用它；upsert 的更新路径也调用同一函数，因此导入更新与手改走**完全相同**的守卫与发布语义。该提取为纯重构（不改行为），由 admin 83 用例回归验证。
> 说明：create-only 的既有 `/import` 已有持久 DOMAIN_CONFIG_CACHE 同步；upsert 的新建/更新均经 `createEntityObject` / `updateEntityObject`，自动获得同步 + `invalidateConfigForEntity` 主动失效。

## 测试
- `src/lib/offer-import.test.ts`（8 用例）：字段校验（name 必填/超长、url 必填+合法 HTTP(S)、status 枚举、network_id 可选/超长）、上限常量、缺省 status。
- `src/routes/admin.test.ts` 新增 `#544 Offer CSV 批量导入 upsert（W-E E1）`（3 用例）：update-or-create + dry-run + 失败行回执；行内同 key 重复 skip + 非法 status 不阻断 + 幂等重复导入转 update；参数护栏（空/超上限 400、非 offers 404、未鉴权 401）。

## 验证结果（全部绿）
1. `npx vitest run src/lib/offer-import.test.ts src/lib/import-conversions.test.ts src/routes/conversions.test.ts src/lib/offer-url.test.ts src/lib/offer-config.test.ts src/lib/offer-landing-metadata.test.ts src/lib/offer-url-targets.test.ts src/lib/independent-offer-targets.test.ts src/routes/offer-redirect.test.ts src/routes/offer-capacity.test.ts src/routes/offer-same-url.test.ts` → **144 passed**（含既有 offer/import/转化导入测试）。
2. `npx vitest run src/routes/admin.test.ts` → **83 passed**（含既有 `#544 Offer CSV 批量导入` 与新增 upsert 用例）。
3. `npx tsc --noEmit` → **exit 0**。
4. `npx prettier --write` 改动文件 → CI `prettier --check` 满足。

## 测试摘要（一行）
新增后端 Offer upsert 导入端点：`src/routes/admin.test.ts` 83 通过 + `src/lib/offer-import.test.ts` 8 通过 + 既有 offer/转化导入 144 通过 + `tsc --noEmit` 0 错误。

## Commit
`696fe4e4`（代码实现提交；本报告修订随后的 docs commit）。分支 `module/w-e-parity`。

## Concerns
1. **双导入端点并存**：为避免破坏既有 `/import`（create-only、skip）测试，新增 `/import-upsert`。功能重叠，lead 可评估后续是否将 `/import` 收敛到 upsert 或保留（/import 无更新、/import-upsert 全量）。
2. **更新不更新非核心字段**：upsert 行字段仅 `name/url/status/network_id`；对已存在 Offer 更新时只覆盖这些字段（经 offerSchema 后其余列取默认值由 `updateEntity` 落库为 NULL/default）。若需 CSV 承载 payout/currency/caps 等扩展字段，属后续迭代，若 opens 需要落列建议交 lead 评估（当前**未新增迁移**）。
3. **上限取 5000**：brief 建议 ≤5000；单请求 5000 行逐行写可能接近 Worker 子请求预算，前端应仍按分片（如 200/片）调用，端点上限只是硬护栏。
4. **更新走完整守卫**：`updateEntityObject` 含 Offer 独立目标/生命周期守卫，与手改一致；导入涉及 status=active 的独立 Offer 若被引用，可能返回 409 行失败（符合既有语义，非错误）。

## Fix-loop（评审阻塞项修复）

> 评审提出 2 个 **Important** 阻塞项，均已修复并提交（commit `60961b32`）。

### FIX A（data-loss）：导入更新改为局部更新（PARTIAL），非核心列不再被重置
- **根因**：原 `/import-upsert` 更新路径把 CSV 载荷 `{name,url,status,network_id}` 直接交给 `updateEntityObject`，后者经 `offerSchema.safeParse` 给**所有缺失列补默认值**（payout→0、currency→"USD"、offer_type→"local"、caps/group/notes→null），再用 `updateEntity` 全量替换落库——更新一个已存在 Offer 会静默清空/重置其非核心字段。
- **修复**：在该路由更新分支中，先用 `SELECT *` 取回既有 DB 行 `existing`，构造合并体 `mergeUpdateBody(existing, provided)`（以既有行 def.fields 各列为基底，`provided` 仅覆盖 CSV 提供的 name/url/status/network_id），再 `safeParse` 后调 `updateEntityObject`。未提供的列取 `existing` 现值 → schema 只保留现值、不触发 `.default()` 重置。新建路径保持原 `provided`（默认值用于新行）。
- **测试**：新增 `PARTIAL 更新：CSV 未提供的非核心列保留现值（payout/currency/offer_type/cap/notes 不被重置）`——手工建 `currency=EUR / payout=12.5 / offer_type=redirect / daily_cap=500 / total_cap=1000 / notes / group_name` 的 Offer，CSV 行只含 name/url/status/network_id 触发更新，断言上述非核心列全部保留现值，且明确提供的 url/status 被更新。

### FIX B（design/duplication）：双导入端点收敛为单一 `/api/admin/offers/import`（upsert）
- **根因**：既有 create-only `POST /api/admin/offers/import`（skip-on-duplicate、≤200 行）与新增 `/import-upsert` 功能重叠、语义分歧。
- **修复**：
  - 删除 `/import-upsert` 路由；`/import` 升级为 update-or-create（upsert）：幂等键 = name+network_id（已存在→更新，否则新建；行内同键→skipped）。
  - 行上限统一 `OFFER_IMPORT_MAX_ROWS = 5000`；回执采用新形状 `{ok,total,valid,inserted,updated,skipped,failed,dryRun}`。
  - 复制 reason 文案统一为 `duplicate within file (skip)`（原 create-only 的 `duplicate (idempotent skip)` 已随该路径删除）。代码库中**已无 `import-upsert` 引用**（grep 确认）。
- **测试**：既有 `#544 Offer CSV 批量导入（K4）` 用例从「skip-on-duplicate」改为断言 **update-or-create**（重复导入同键行 → `inserted:0, updated:1, skipped:[]`）；护栏从 201→`array(5001)` 触发 400（cap 5000）；upsert 用例全部改指 `/import`。

### 变量统一（Minor）
双路径合并后仅剩单一路径，行 cap（单一 `OFFER_IMPORT_MAX_ROWS=5000`）与 duplicate reason（单一 `duplicate within file (skip)`）。

### 验证（全绿）
1. `npx prettier --write src/routes/admin.ts src/routes/admin.test.ts` → 均 unchanged。
2. `npx vitest run src/routes/admin.test.ts src/lib/offer-import.test.ts` → **92 passed**（admin 84，含新增 FIX A 用例与改写的 update-or-create 用例；offer-import 8）。
3. `npx tsc --noEmit` → exit 0（无输出）。

### Fix-loop Commit
`60961b32`（代码修复）；分支 `module/w-e-parity`。（本报告修订随后的 docs commit。）