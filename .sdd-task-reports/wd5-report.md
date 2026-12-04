# WD5 任务报告 —— 后端巨型文件拆分首片（@719/#753 子系统 D）

## 范围判断
`src/routes/admin.ts`（基准 1539 行）与 `src/lib/entities.ts`（1319 行）都是**跨实体泛型 CRUD/引擎**，
其余 8 个对象共享单一的 `ENTITY` 注册表与同一条 `entityRoutes(name)` 装配管线；按「对象域」整体分组抽取
会同时把巨型泛型函数（远超 new-file 门禁: ≤80 行 / 复杂度≤15）搬进新文件，直接违反 W-D1 eslint 棘轮，
且在有限会话内无法在不改行为的前提下完成全量分割。

因此按 brief 的降级条款，本次交付**首片**：抽 2 个对象的**域专属子路由**进 `src/modules/<domain>/routes.ts`
（极薄 http 适配），结构上先建立 `src/modules/{networks,landings,shared}` 落点；泛型 CRUD 装配入口
`routes/admin.ts` 保持不变，继续作为/仅作装配 + 跨域共享逻辑所在。

## 抽取的域/文件
| 域 | 新文件 | 迁出内容 |
|---|---|---|
| networks | `src/modules/networks/routes.ts` | `registerNetworkRoutes(r)`：`POST/DELETE /:id/postback-key`（#666 A2 回传密钥生成/吊销） |
| landings | `src/modules/landings/routes.ts` | `registerLandingZipRoutes(r)`：`GET/POST /:id/zip`（F7 #20 ZIP 上传）+ 本地 helper `ZipEnvelope`/`toBase64`/`MAX_ZIP_BYTES`/`zipKey` |
| shared | `src/modules/shared/db-util.ts` | `isUniqueError`（由 admin.ts 迁出，供 admin + networks 共用，避免循环依赖） |

**未抽（后续片）**：offers 的 `/import`（单 handler ≈80 行、复杂度 17，搬入新文件即触发 lint error，需先拆分函数）、
domains 的 Cloudflare attach/detach/reattach/check、flows 的 monitoring-tasks 全套、offers capacity，以及
`entities.ts` 的泛型 schema/DAO（与 `ENTITY` 注册表强耦合）。一并记入 ledger。

## 行为一致性
- 抽取为**纯代码搬运**（handler 主体逐字节保留，仅把 `if (name === "networks")`/`if (name === "landings")`
  闭包体换成 `if (...) registerXxxRoutes(r)` 调用，注册顺序与原位置一一对应）。无任何逻辑改动。
- admin.ts 仍名导出 `entityRoutes`（app.ts 唯一引用方不变），对外符号零破坏。
- 新模块路由路径相对 `/api/admin/<name>`，hono 子路由装配契约不变。

## 存量 eslint 基数 error（已由 main 修复，本分支不含重复改动）
`src/lib/offer-import.ts` 的 `validateOfferImportRow` 原复杂度 17 > 15（未在白名单）。此问题已由
**main 直接修复**（commit `92f7e086`：按 #753/#719 门禁把该函数重构为 per-field validators，0 error）。
本分支 rebase 到 main 后已吸收该修复，未再重复改动 `offer-import.ts`（rebase 时丢弃了早期版本里
对本文件的重构，避免与 main 的规范修复冲突）。

## 白名单 B 收缩
本轮 `admin.ts` 仍 >400 行、`entities.ts` 未动，均未跌破阈值，故白名单 B 无条目可移除（未新增任何条目）。
后续片把 admin.ts/entities.ts 降到对应阈值后再删条目。

## 风险
- 剩余域大块 handler 未搬（如上「未抽」），是本片的明确边界而非遗漏。
- offer-import 的 0-error 由 main 的规范修复保证，本分支不重复。

## commit
`b3cc9fbc`（branch `module/w-d-backend`，rebase 到最新 main 后）