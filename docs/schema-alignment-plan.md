# Schema/API 一次性批量对齐 epic（#139 面 / #143 存储面 / #144 面 / #147 面一）

> 用户裁决（carried）：「数据库和 API 接口端点这种共用型部分，一次性把缺失的地方处理好并对齐……基础部分修完之后必须'要打死'——前端发起请求，后端 read-back 断言写真/更新真。验证完再按 issue 逐个修细节功能阻塞点。」
> 分支 feat-schema-api-alignment，基线 main@282f368。一次迁移（0029）+ 一次 PR 覆盖 4 实体的全部缺失 schema 字段与编辑器字段。

## 0. 需求澄清（§11 结合子）

**为什么现在提**：#135–#148 每条都是「功能模块去处理一次数据库和 API」的重复模式；用户要先把共用层（D1 列 + zod schema + 端点白名单 + 编辑器字段）批量补齐，后续修细节时直接读写已对齐的数据。

**最终目的（含默会需求）**：① 后续 issue 修复不再迁移动手（省轮次）；② 前端提交新字段不再被 zod/白名单静默剥离（用户曾遇「存而不用」表象，一半根因是字段根本没入库通道）；③ 「打死」= 有真实 read-back 证据，不是 schema 声明了就当过了。

**结合子命中表**：
| 职能面 | 命中 | 派单 |
|---|---|---|
| 技术轴-后端 | 迁移 0029 / zod / ENTITIES.fields / read-back 测试 | 本 PR 直接落 |
| 技术轴-前端 | 编辑器 FieldConfig / entity-ui 过滤器 / e2e | 本 PR 直接落 |
| 技术轴-平台基建 | expand-only 守卫 / bundle 预算 / preflight | 本 PR 闸门 |
| 业务轴-Offer 归因投流 | payout_type/upsell/auto 结算口径对齐 | 字段面本 PR；结算联动 P3 |
| 业务轴-内容·LP | landings state（维护期临时下线） | 字段面本 PR；点击链消费 #144 |

**逐条澄清**：
1. **能否连运行时消费一起批量？** 否。#135/#137/#143/#144/#147 的验收标准都含点击链/扣减/接线语义，属细节功能阻塞点——用户明示「验证完再按 issue 单个修」。本 epic 只做共用层：D1 列 + zod + 白名单 + 编辑器 + read-back。
2. **openapi.json 要不要入库？** 不入库文件。抓取仅作**字段/类型参考**（本仓决策 api-plan.md:263「不复刻其私有 Swagger 路径——自建 RESTful 更可控」+ §5.3「/openapi.json 不直接复刻」）。字段名/语义以 captured OfferRequest/CampaignRequest/LandingRequest/DomainRequest 对照，端点仍走既有 `/api/admin/<entity>`。
3. **landings.state 枚举对齐谁？** #144 验收标准明示「对齐 offers 的 active/paused/archived 枚举」（Keitaro 是 active|disabled|deleted——按 Issue 裁决，各实体状态能力统一）。
4. **#143 capacity 怎么承接？** captured OfferRequest 给出 `conversion_cap_enabled` / `daily_cap` / `conversion_timezone` / `alternative_offer_id` —— storage 面四字段并入 0029（承接 #143「offer 增加 capacity 字段」的存储半边）；「转化入库扣减/回补 + 容量耗尽行为」运行时半边留在 #143。
5. **ssl_redirect / register / ip？** 撤（2026-11-07 裁决：CF Always Use HTTPS / DNS 指向语义平台原生覆盖，不进本 epic）。
6. **#136 需产品决策、#137 出站闭环、#145/#146 设置与 bot 名单**：不入本 epic（#136 挂用户；#137 运行时；#146 需名单表设计决策，草表并入其 issue）。#138/#140/#141/#142 报表线不涉实体 schema。

## 1. 对标参考（captured 字段 → ours 映射）

来源：`admin-api.docs.keitaro.io/openapi.json`（2026-11-07 抓取，263KB；仅字段面参考）。

| 实体 | Keitaro captured 字段 | ours 新增（0029 + zod + 编辑器） | 承接 |
|---|---|---|---|
| offers | country array\<string\>（官方文档：note-only 备注，国家定向走 flow filter） | `country` TEXT（JSON string[]，≤100 项，2 字母码） | #139 |
| offers | payout_type enum(CPA\|CPC) | `payout_type` TEXT enum CPA/CPC 可空 | #139 |
| offers | payout_upsell / payout_auto boolean | `payout_upsell` / `payout_auto` INTEGER 0/1 | #139 |
| offers | conversion_cap_enabled / daily_cap / conversion_timezone / alternative_offer_id | 同名四列（cap 存储半边） | #139 + #143 存储面 |
| campaigns | cookies_ttl integer | `cookies_ttl` INTEGER 1–31536000 可空 | #135 存储面 |
| campaigns | token string | `token` TEXT 可空（{campaign} 占位 token；消费在代码设置页已读此列则接线） | #135 存储面 |
| campaigns | bind_visitors enum(s\|sl\|slo) | `bind_visitors` TEXT enum s/sl/slo 可空 | #135 存储面 |
| campaigns | cost_auto boolean | `cost_auto` INTEGER 0/1 | #135 存储面 |
| landings | state enum（Issue 裁决对齐 offers） | `state` TEXT NOT NULL DEFAULT 'active' CHECK(active,paused,archived) | #144 |
| domains | catch_not_found / default_campaign_id / allow_indexing | 同名三列（boolean/ID/boolean） | #147 面一 |

**已存在不重复**：campaigns cost_type≡cost_model、cost_value≡cost、parameters、postbacks≡s2s_postbacks、notes；landings landing_type≡type；domains admin_dashboard（存储已有，接线留 #147）。

## 2. 实施清单（文件/风险/验证）

1. `migrations/0029_schema_alignment.sql` — expand-only ALTER（13 列）+ app_meta → 1.27.0。守卫：expand-only-guard + d1-drift-check（preflight 自动跑）。
2. `src/lib/testing/sqlite-d1.ts` — MIGRATIONS += 0029。
3. `src/lib/entities.ts` — offerSchema/campaignSchema/landingSchema/domainSchema 增字段 + superRefine（country 码/alternative_offer_id）；ENTITIES.fields 同步（列白名单 = 端点写入通道）。
4. `src/lib/indexes.test.ts` + `src/routes/system-status.test.ts` — 锚点 1.26.0 → 1.27.0。
5. `web/src/lib/entities.ts` — offers/campaigns/landings/domains FieldConfig 增控件（select/checkbox/number/textarea JSON）。
6. `web/src/lib/entity-ui.ts` — landings state 过滤器启用（STATE_OPTIONS）。
7. `src/routes/admin.test.ts` — 新 describe「#schema-alignment」：**打死 read-back**——POST 新字段 → GET 断言写真；PUT 更新 → GET 断言更新真；非法值 400 不写。
8. `e2e/object-fields.spec.ts` — 编辑器含新控件；前端 POST body 断言新字段；mock 探针义务沿既有桩。

**风险**：expand-only 守卫红（新列须无 DROP/RENAME）→ 守卫自动拦；bundle 预算越界（#81 家族）→ preflight 拦；编辑器提交值被 zod 剥离 → read-back 测试直接证伪。

## 3. 验收与度量（§12）

**KPI**（三者齐）：
- 后端 read-back：`npx vitest run src/routes/admin.test.ts -t "#schema-alignment"` 全绿（POST→GET 真写、PUT→GET 更新真、非法 400）；退出码 0。
- 迁移链：`npx vitest run src/lib/indexes.test.ts src/routes/system-status.test.ts`（1.27.0 锚点）。
- e2e：`npx playwright test e2e/object-fields.spec.ts --grep "schema-alignment"` 全绿。
- 测量方法：verify-issue runner 结构；PR 描述贴命令+退出码；preflight 5 项全绿后推送。

**判据**：read-back 任一断言红 = 未打死，不进 PR。运行时半边（扣减/接线/点击链消费）不列本 PR 验收，挂 #135/#137/#143/#144/#147。

## 4. 不做 / 挂账

- #136（需产品决策）、#137（出站运行时）、#145/#146（设置消费/名单表设计）、#138/#140–#142（报表线）。
- offer 结算联动（payout_auto 与 postback 参数）、#144 点击链 paused skip、#147 robots/404 兜底接线、#143 扣减回补——各自 issue 承接。
