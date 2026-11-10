# M1 里程碑实施方案（骨架 + 本地可跑，阶段1）

> 2026-11-11 Sub ID 范围更新：目标仅 10 个独立值、至少 5 个单独筛选；旧单值实现与物理布局边界以 `docs/db-plan.md` §2.2 / Issue #276 为准。本次不实施。

> 依据：`docs/90-PLAN.md` M1 里程碑 + /expert-plan 双体系规划（架构侧 architect-planner + 业务侧 offer-scout 两专员会签）。
> 范围：**只建可信装配套 + 本地闭环**，零业务副作用、零生产部署、single 资源（本地 D1 SQLite）。真正业务（click/postback/CRUD）在 M2-M4。
> 前置（本次已确）：Workers Paid 已购置；生产域名 `p.isuyee.com`；Cloudflare API MCP 已修通。

## A. 两专员会签结论

### 架构侧裁决（architect-planner）
- **配置格式**：用 `wrangler.jsonc`（M1 硬选），不用 beta `cf` 生态的 `cloudflare.config.ts`。
  官方依据：Wrangler config `developers.cloudflare.com/workers/wrangler/configuration/`；Static Assets `[assets]` 段 `developers.cloudflare.com/workers/static-assets/`；cloudflare.config.ts 属 beta `<cf>`，Node≥22.18，M4 再评估。
- **分层**：`index.ts`(装配) / `app.ts`(new Hono，可测) / `routes/*` / `handlers/*`(占位) / `services/*`(占位) / `types.ts`(Env 冻结) / `assets/`(SPA 壳)。
- **`/api/health`**：200 + `{status, version, ts}`；DB 连通用只读探测，失败降级 `degraded` **仍返回 200**（不破坏 M1 判据「dev 起 200」）；M1 不做 AE/DO 探测。
- **migration 空表**：`migrations/0000_init.sql` 建极简 `app_meta`（key/value），让 apply 非空可验证、health probe 有目标。
- **本地跑通**：`npm install` → `wrangler typegen` → `wrangler d1 migrations apply --local DB` → `tsc --noEmit && vitest run` → `wrangler dev` → curl health + 壳页 → **不 `wrangler deploy`**。

### 业务侧裁决（offer-scout）
1. **offer URL 规则**：登记「固定模板 + 白名单位」——`offers.url` 存静态前缀 + 预定义占位（{click_id}/{subid}），点击时**只追加白名单参数槽位，绝不原样透传 query**。ct3 token 只带 `offerId` 不携带 destination（destination 由点击时 `alias→offerId` KV 解析→拼白名单参数→302）。→ 落实开放重定向红线（§7）。
2. **M3 首表最小字段**：offers(id,name,url,status,payout_type,payout_amount,currency) / campaigns(id,name,offer_id,flow_id,status,postback_url,postback_key) / flows(id,name,campaign_id,offers[],landings[],split_logic) / landings(id,name,url,type) / traffic_sources(id,name,affiliate_network_id,param_mapping,postback_url) / affiliate_networks(id,name,postback_signature_key,default_currency)。
3. **M2 保留键**：ct3 token = `clickId,campaignId,offerId,flowId,landingId,variant,issuedAt`(7键)。AE datapoint：index=campaignId；double=isUnique/cost/revenue/_sample_interval；blob=clickId/offerId/flowId/landingId/sourceId/country/device/os/browser/is_bot/referrer/ts(以 CF 边缘收到时间为准)。
4. **转化 key**：唯一标识=`conversion_id`(网络方 txid)，缺失 fallback `clickId`；`ON CONFLICT(conversion_id)` 幂等。字段：event_id/revenue/payout/currency。M2 只保证同 conversion_id 幂等，不保证同 click 次数限制(cap 策略 M3 定)。
   > `[未验证]`：Keitaro referrer/device 是否全入 AE 单 event、同 click 二次转化的 cap 规则——M2/M3 用 AE 40 列合约实测 / 回 demo 走查确认。

### 对 M1 骨架的预留要求（业务侧，可被直接吸收）
1. `Env` 预留 KV binding 名 `DOMAIN_CONFIG_CACHE` / `LANDING_PAGE_CACHE`（本地 mock 空实现）。
2. `types.ts` 冻结 token payload 字段名 `clickId,campaignId,offerId,flowId,landingId,variant,issuedAt`。
3. `handlers/` 目录定骨架时用固定对象名（offers/campaigns/flows/landings/traffic_sources/affiliate_networks），M3 表名对齐。（migrations/0001 起即可建 aliases 白名单表，M1 只建 app_meta。）
4. 安全约定：`postback_key` 走 `wrangler secret put`，不进 vars / 不入库（M1 不实现代码，但落约定）。
5. 报表维度口径预锚：date_hour/campaign/source/geo/device/conversion-type，现在分配 AE blob 槽占位，避免 M3 回头重排 AE 列布局（append-only 红线）。

## B. M1 实现步骤（执行序列）

1. `npm init` + 装 `hono wrangler vitest typescript @cloudflare/workers-types`
2. 建 `wrangler.jsonc`（配置骨架，database_id 留待 `wrangler d1 create`；本地用 `--local`）
3. 建 `src/` 结构：`index.ts` / `app.ts` / `routes/health.ts` / `types.ts` / `assets/index.html`（壳）
4. `migrations/0000_init.sql` 建 `app_meta`
5. `npx wrangler typegen` 生成 `worker-configuration.d.ts`（入库一份、**禁手改**——@generated 产物）
6. 测试：`tsc --noEmit`（0 error）→ `vitest run`（health 断言）
7. `wrangler d1 migrations apply --local DB`（空 run）
8. `wrangler dev` → curl `/api/health`(200) + `/`(壳页)
9. git hook（.husky/pre-commit：tsc + vitest）
10. 记录 M1 验收证据（命令+退出码）

## C. 验收映射（M1 判据 × 蓝图）

| 蓝图交付 | M1 判据 | 验证 | 对应 |
|---|---|---|---|
| src/index.ts + assets 壳 | dev 起 200 | curl 127.0.0.1:8787/ → 200 + index.html | 判据① |
| /api/health | — | curl /api/health → 200 + {status:ok} | T01 前置冒烟(M2 挂点击) |
| tsconfig + vitest | typecheck 0 error | `tsc --noEmit` exit0 + `vitest run` pass | 判据② |
| wrangler.jsonc + migrations | migration 空 run通过 | `migrations apply --local DB` success；app_meta 存在 | 判据③ |
| git hook | CI 本地门禁 | commit 自动跑 tsc+vitest | M1「CI(git hook)」 |

## D. 已知坑与规避（M1 执行期）

| # | 坑 | 规避 | 官方出处 |
|---|---|---|---|
| 1 | compatibility_date 太旧新 API 不可用 | 锁定近期 date + 按需 flags | workers/configuration/compatibility-dates/ |
| 2 | assets 兜底吞 API 404 | 先挂 /api/* 路由，assets 只回退非 api | workers/static-assets/ `[未验证]路径号` |
| 3 | dev 与真实远程 binding 混用报错 | 一律 --local | workers/local-development/ |
| 4 | Hono 裸 node 类型编译错 | tsconfig types=@cloudflare/workers-types 或 typegen | hono.dev/docs/getting-started/cloudflare-workers |
| 5 | 配置非 ESM | package.json type=module | workers/get-started/guide/ |
| 6 | assets 目录不存在 | 先建 src/assets/index.html | workers/static-assets/ |
| 7 | migrations 目录/绑定名不匹配 | migrations_dir 显式指向 | d1/worker-api/command-reference/ `[未验证]路径` |
| 8 | Windows wrangler dev EPERM | 用 --local 子进程于临时目录 | 本机经验(非官方) |

> `[未验证]`：2/7 的 exact URL path 以 M1 执行期 `wrangler typegen` + 实测核对。

## E. M1 范围红线
- 不 `wrangler deploy`（资源 ID 未填禁部署，§3.3）
- 这是 M1 离线验收口径：无业务副作用、health 纯只读、使用本地模拟 D1/AE/DO。当前人工联调可通过 `npm run dev:remote` 访问已授权的模拟生产数据；该 remote-binding 路径不改变 M1 的历史验收结果。
- 不带 secret / 不写本地绝对路径入库
