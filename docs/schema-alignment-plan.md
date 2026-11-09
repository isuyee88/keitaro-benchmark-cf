# Schema/API 契约对齐与模块闭环

> 当前执行口径（2026-11-09，用户最高优先级）：先核对数据库/API 字段契约，再按 Campaign/Flow → Offer → Affiliate Network → Traffic Source 集中修复。同一模块的前端、API、存储、运行时与验收一起处理，避免按 Issue 重复修改共同接口。尚未进入待发布阶段的其他工作暂停让位。
>
> 历史记录（2026-11-07）：分支 feat-schema-api-alignment，基线 main@282f368；迁移 0029 为四个实体补充字段与编辑器。下文 §0、§1、§2–§4 保留当时的存储面交付范围；其中“验证完再按 Issue 逐个修”已被上述当前口径取代。§1.1–§1.2 是本轮复核与执行方法，不代表历史交付已经覆盖运行时。

## 0. 历史需求澄清（2026-11-07）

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
1. **当时是否包含运行时消费？** 0029 交付仅覆盖共用存储层：D1 列 + zod + 白名单 + 编辑器 + read-back。2026-11-09 起不再按 Issue 单独修运行时；以模块为单位覆盖字段到实际业务结果的闭环。
2. **openapi.json 要不要入库？** 不入库文件。抓取仅作**字段/类型参考**（本仓决策 api-plan.md:263「不复刻其私有 Swagger 路径——自建 RESTful 更可控」+ §5.3「/openapi.json 不直接复刻」）。字段名/语义以 captured OfferRequest/CampaignRequest/LandingRequest/DomainRequest 对照，端点仍走既有 `/api/admin/<entity>`。
3. **landings.state 枚举对齐谁？** #144 验收标准明示「对齐 offers 的 active/paused/archived 枚举」（Keitaro 是 active|disabled|deleted——按 Issue 裁决，各实体状态能力统一）。
4. **#143 capacity 怎么承接？** captured OfferRequest 给出 `conversion_cap_enabled` / `daily_cap` / `conversion_timezone` / `alternative_offer_id` —— storage 面四字段并入 0029（承接 #143「offer 增加 capacity 字段」的存储半边）；「转化入库扣减/回补 + 容量耗尽行为」运行时半边留在 #143。
5. **ssl_redirect / register / ip？** 撤（2026-11-07 裁决：CF Always Use HTTPS / DNS 指向语义平台原生覆盖，不进本 epic）。
6. **#136 需产品决策、#137 出站闭环、#145/#146 设置与 bot 名单**：不入本 epic（#136 挂用户；#137 运行时；#146 需名单表设计决策，草表并入其 issue）。#138/#140/#141/#142 报表线不涉实体 schema。

## 1. 历史存储面映射（0029）

来源：`admin-api.docs.keitaro.io/openapi.json`（2026-11-07 抓取，263KB；仅字段面参考）。

| 实体 | Keitaro captured 字段 | ours 新增（0029 + zod + 编辑器） | 承接 |
|---|---|---|---|
| offers | country array\<string\>（官方文档：note-only 备注，国家定向走 flow filter） | `country` TEXT（JSON string[]，≤100 项，2 字母码） | #139 |
| offers | payout_type enum(CPA\|CPC) | `payout_type` TEXT enum CPA/CPC 可空 | #139 |
| offers | payout_upsell / payout_auto boolean | `payout_upsell` / `payout_auto` INTEGER 0/1 | #139 |
| offers | conversion_cap_enabled / daily_cap / conversion_timezone / alternative_offer_id | 同名四列（cap 存储半边） | #139 + #143 存储面 |
| campaigns | cookies_ttl integer | `cookies_ttl` INTEGER 1–31536000 可空；我方内部以秒表示，Keitaro UI 以小时表示，需在边界转换并兼容存量 | #135 存储面；语义由本轮复核纠正 |
| campaigns | token string | `token` TEXT 可空；Keitaro 定义为 Click API 访问令牌，历史将其理解为 `{campaign}` 占位 token 不成立，仍需核实本地消费和访问控制 | #135 存储面；语义由本轮复核纠正 |
| campaigns | bind_visitors enum(s\|sl\|slo) | `bind_visitors` TEXT enum s/sl/slo 可空 | #135 存储面 |
| campaigns | cost_auto boolean | `cost_auto` INTEGER 0/1 | #135 存储面 |
| landings | state enum（Issue 裁决对齐 offers） | `state` TEXT NOT NULL DEFAULT 'active' CHECK(active,paused,archived) | #144 |
| domains | catch_not_found / default_campaign_id / allow_indexing | 同名三列（boolean/ID/boolean） | #147 面一 |

**已有承接字段，不重复加列**：Campaign 的 `cost_model`、`cost`、`parameters`、`s2s_postbacks`、`notes`，Landing 的 `type`，Domain 的 `admin_dashboard` 已存在。字段存在或名称相近不证明契约等价；成本枚举、参数方向、Landing 类型和运行时消费须按 §1.1 继续核实。

## 1.1 附件 OpenAPI 复核（2026-11-09）

复核来源：用户提供的 Keitaro OpenAPI 附件（OpenAPI 3.0.0，263,478 bytes，87 个 paths、69 个 schemas；SHA256 `4d08aaa2377716852cf10abb7497948f875041af6f0edd6d177c5b3cbdbac2f8`）。它是 API 契约证据，不是 D1 表结构；不要求逐列复制。每个映射必须核实 API schema、写入白名单、D1/子表、前端控件及点击/转化消费。

| 模块 | Keitaro 字段 | 本项目当前承接 | 结论 / 后续归属 |
|---|---|---|---|
| Campaign | `cost_type`, `cost_value`, `cost_currency`, `cost_auto` | `cost_model`, `cost`, `cost_auto`；无 Campaign 专属 `cost_currency` | 命名/枚举不等价；核实全局货币默认、支持的成本类型和报表口径后归入 #135，不能仅改列名。 |
| Campaign | `type=position/weight`, `state=active/disabled/deleted`, `traffic_source_id`, `group_id`, `postbacks` | `flow_rotation`, `state=active/inactive`, `default_source_id`, `group_name`, `s2s_postbacks` | 已有业务映射但语义和枚举不同；Campaign 批次验证 API 往返及点击链消费。 |
| Flow | `type`, `schema`, `filter_or`, `filters`, `landings`, `offers`, `triggers`, `comments` | `is_default`, `schema_type`, `filters.__mode`, `flow_schema_rows`, `monitoring_tasks`, `notes` | 多数由本地字段或子表表达；在 Campaign/Flow 同一批次核实三类 Schema、原子写入、克隆、过滤和监控结果，不能以字段存在判定闭环完成。 |
| Offer | `payout_currency`, `group_id`, `affiliate_network_id`, `action_type/payload/options`, `values`, `archive` | `currency`, `group_name`, `network_id`, `offer_type/redirect_type/settings`, `values_json`；文件在 KV | 命名和结构映射；`action_*` 与 redirect/preload 需同 #108/#104 统一，不另造重复动作模型。Capacity 字段已由 #143 存储面承接。 |
| Affiliate Network | `offer_param`, `state`, `template_name`, `pull_api_options`, `offers` | `offer_parameters`, `status`, `template`, `postback_url`；offer count 派生 | `offer_param` 用于 Offer 出站 URL，将 click ID 等值传给联盟；不能当作联盟 postback 出站参数。当前方向须与 Offer 点击链共同核实。`pull_api_options` 未见 D1/Zod/UI 承接；先确认拉取能力及凭据边界，再决定存储设计。 |
| Traffic Source | `accept_parameters`, `postback_statuses`, `parameters`, `state`, `template_name`, `traffic_loss`, `update_in_campaigns` | `status`, `template`, `traffic_loss`, `s2s_postback`, `api_config` | Keitaro `SourceParameters` 是入参名映射；不能混同我方出站模板 `campaign.parameters` 或 `api_config`。`accept_parameters`、`postback_statuses` 未见实体列；`update_in_campaigns` 需判定为动作还是持久状态。入参映射与 Campaign 成本、过滤链共同验收。 |
| Landing | `landing_type`, `action_type/payload/options`, `url`, `state`, `archive` | `type`, `html`, `state`；文件在 KV | `type` 与 Keitaro 枚举不同；URL/action 与本地文件/redirect 的业务映射归 #104/#108/#144 集中核实。 |
| Domain | `catch_not_found`, `default_campaign_id`, `allow_indexing`, `ssl_redirect`, `cloudflare_proxy` | 前三项已存；HTTPS/代理交由 Cloudflare 平台能力 | 缺字段不自动视为缺陷；`ssl_redirect`/`cloudflare_proxy` 需以 Cloudflare 行为核对后保持平台原生实现或记录例外。 |

**官方文档交叉核实**：浏览器读取 [Flows](https://docs.keitaro.io/en/campaigns-and-streams/streams.html)、[Filters](https://docs.keitaro.io/en/campaigns-and-streams/filtering.html)、[Adding a traffic source](https://docs.keitaro.io/en/traffic-sources/adding-traffic-source.html) 和 [Affiliate networks](https://docs.keitaro.io/en/conversions-and-postback/adding-affiliate-networks.html)。文档说明过滤器结果参与 Forced → Regular → Default 的 Flow 选择；支持 AND/OR、IS/IS NOT、掩码/正则/`@empty`、Campaign 参数别名，以及每小时/滚动 24 小时/累计点击限制。Traffic Source 模板负责接收广告平台 click 参数并配置 S2S conversion postback；Affiliate Network 的 Offer Parameters 将 tracker click ID 等值发给联盟方，联盟方随后通过 postback 回传。故 #190、#135、#137 与 Source/Network 的参数契约及点击到转化验证必须共同核对。

**Codex 内置浏览器实测（2026-11-09）**：已使用用户现有登录会话读取 `https://demo.keitaro.io/admin/#!/campaigns/2` 与 `https://p.isuyee.com/campaigns/2`，并核对 Traffic Source 页面。此前隔离浏览器的 HTTP 403 不再是本轮阻塞；后续继续复用双方登录会话。预览表单变更均取消，未保存或删除测试对象。

| 核对面 | 当前页面证据 | 结论与下一步 |
|---|---|---|
| Flow 标签页 | 我方已有 Main / Schema / Filters / Monitoring / Notes 五个 Tab | “缺四个 Tab”是旧状态；继续核对每个 Tab 的字段、保存与运行时能力。 |
| Flow Schema | Keitaro 三选一：Landing pages & offers、Direct URL、Action；第一类有独立 Landing 与 Offer 列表。我方同时显示 `schema_type=redirect/preload/action`、rotation rows、Direct URL 与 Action 字段 | 需要统一互斥分支、API 校验和存量兼容，不能仅补 UI 标签。 |
| Flow Filters | Keitaro 添加过滤器列出 61 项，我方 7 类；前者有 AND/OR、IS/IS NOT、每小时/24 小时/累计点击限制 | 选项数量仅说明页面差距；各维度的数据来源、窗口与求值顺序仍须逐项验证。 |
| Flow Monitoring | Keitaro 可选 target、condition、action、reverse action 和 interval；我方新建 Flow 页面只有 Monitoring 开关 | 这是新建页面证据，不能据此断言编辑已有 Flow 也没有任务；须继续核对任务读写、Cron 和失败处理。 |
| Campaign General | Keitaro `cookies_ttl` 标注 hours、`token` 标注 API token | 我方 seconds 与 `{campaign}` 标签存在语义差异；单位转换及令牌用途须与现有运行时、存量数据一起处理。 |
| Traffic Source | Keitaro 参数表为 Name / Parameter / Placeholder or value，含 keyword/cost/currency/external_id/creative_id/ad_campaign_id/source/sub_id | 需拆清入站字段、占位值和出站模板；页面相近不证明当前解析行为相同。 |

网络交互已观察到 Keitaro Source 的 `POST /admin/?batch` 与 `trafficSources.withStats` 返回 200。该证据仅证明对应页面加载请求成功，不替代 CRUD 保存、fresh read、点击及转化验证；不在文档保存完整请求头、凭据或响应数据。

**批次执行顺序**：先完成本节映射及字段/API read-back 覆盖；随后按 Campaign/Flow、Offer、Affiliate Network、Traffic Source 模块推进。每批以共享字段/API/前端控件为副轴合并修复，按业务流向覆盖运行时；Issue 保留独立验收，跨模块代码复测只跑受影响契约和端到端链路。所有新 D1 变更仍走 expand-only 迁移及既有发布门禁。

## 1.2 模块执行与验收方法

动态 Issue 归组、优先级和完成状态以 GitHub 总 Epic 及各模块 Epic 为唯一事实源，本文不复制开放 Issue 清单。每个 Issue 只有一个主模块，跨模块依赖以关联表达，共享 CRUD/cache 契约不另复制任务。

| 执行顺序 | 共用边界与回归重点 |
|---|---|
| 字段契约基础 | 逐字段记录存储、API 读写、前端、运行时、验收五个状态；核对 Zod 接受字段与 SQL 白名单、迁移列一致，覆盖 POST/PUT → fresh GET → KV 投影，不把声明存在当作功能完成。 |
| Campaign + Flow | 同一批次核实入参/cost/uniqueness/bind-visitors、Schema、filters、priority/rotation、monitoring；共同覆盖 Campaign 配置 → Flow 选择 → Landing/Offer/Action → 点击记录。 |
| Offer | 集中核实状态、结算、capacity、timezone、alternative offer 与 conversion 消费；覆盖重复回调、退款、时区边界和容量耗尽 fallback。 |
| Affiliate Network | 集中核实 Offer URL 参数出站、联盟 postback 入站和凭据引用；与 Offer 共享 click ID 及 conversion 幂等验收。 |
| Traffic Source | 集中核实广告平台入参映射、成本/creative/campaign ID、S2S 回传；与 Campaign/Flow 共享入参及过滤链验收。运维统计须有真实采样来源。 |

**复测策略**：字段契约改动先跑对应实体的 schema/CRUD read-back 与前端请求体测试；业务层再跑该模块的集成测试；最后只对受影响的主业务链路跑 Preview E2E 和上线后浏览器对标。Campaign/Flow 共享字段或点击决策变化时共同跑一次完整链路；Offer、Network、Source 的触点通过 conversion/postback 和参数映射共享回归，不重复跑无关 Dashboard、设置页全套测试。

## 2. 历史实施清单（0029，文件/风险/验证）

1. `migrations/0029_schema_alignment.sql` — expand-only ALTER（13 列）+ app_meta → 1.27.0。守卫：expand-only-guard + d1-drift-check（preflight 自动跑）。
2. `src/lib/testing/sqlite-d1.ts` — MIGRATIONS += 0029。
3. `src/lib/entities.ts` — offerSchema/campaignSchema/landingSchema/domainSchema 增字段 + superRefine（country 码/alternative_offer_id）；ENTITIES.fields 同步（列白名单 = 端点写入通道）。
4. `src/lib/indexes.test.ts` + `src/routes/system-status.test.ts` — 锚点 1.26.0 → 1.27.0。
5. `web/src/lib/entities.ts` — offers/campaigns/landings/domains FieldConfig 增控件（select/checkbox/number/textarea JSON）。
6. `web/src/lib/entity-ui.ts` — landings state 过滤器启用（STATE_OPTIONS）。
7. `src/routes/admin.test.ts` — 新 describe「#schema-alignment」：**打死 read-back**——POST 新字段 → GET 断言写真；PUT 更新 → GET 断言更新真；非法值 400 不写。
8. `e2e/object-fields.spec.ts` — 编辑器含新控件；前端 POST body 断言新字段；mock 探针义务沿既有桩。

**风险**：expand-only 守卫红（新列须无 DROP/RENAME）→ 守卫自动拦；bundle 预算越界（#81 家族）→ preflight 拦；编辑器提交值被 zod 剥离 → read-back 测试直接证伪。

## 3. 历史验收与度量（0029，§12）

**KPI**（三者齐）：
- 后端 read-back：`npx vitest run src/routes/admin.test.ts -t "#schema-alignment"` 全绿（POST→GET 真写、PUT→GET 更新真、非法 400）；退出码 0。
- 迁移链：`npx vitest run src/lib/indexes.test.ts src/routes/system-status.test.ts`（1.27.0 锚点）。
- e2e：`npx playwright test e2e/object-fields.spec.ts --grep "schema-alignment"` 全绿。
- 测量方法：verify-issue runner 结构；PR 描述贴命令+退出码；preflight 5 项全绿后推送。

**判据**：read-back 任一断言红 = 未打死，不进 PR。运行时半边（扣减/接线/点击链消费）不列本 PR 验收，挂 #135/#137/#143/#144/#147。

## 4. 历史范围外项目（0029）

- #136（需产品决策）、#137（出站运行时）、#145/#146（设置消费/名单表设计）、#138/#140–#142（报表线）。
- offer 结算联动（payout_auto 与 postback 参数）、#144 点击链 paused skip、#147 robots/404 兜底接线、#143 扣减回补——各自 issue 承接。
