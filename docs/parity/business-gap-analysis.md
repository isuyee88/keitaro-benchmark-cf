# 业务逻辑对标差距分析（P0 事实清单）

> 日期：2026-11-04 · 来源：M6 业务对标子代理（只读）+ 人工代码复核
> 用途：`docs/m6-ui-parity-brief.md` §2.1 / §6.4 的证据底稿。
> 原则：只写能从代码/文档证实的内容；无法证实的 Keitaro 行为标 `[未验证]`。
>
> **状态更新（2026-11-04，M6.4 后复核）**：本文 §2/§3 是 M6 开工前的快照，其中
> F1（clickId 复用）与 F2（sourceId 恒空）已由 `37fbf99` 修复，F4（维度报表
> conversions/revenue/cost）已由 M6.2 `5b60749` 实现。当前开放项与证据见文末 §7。

---

## 1. 模块对照

| Keitaro 模块 | 我们现状 | 证据 | 完成度 |
|---|---|---|---|
| Dashboard | 6 张 KPI + 单维度图/表，无 Cost/Profit/ROI、无 Landing/Offer/Source 面板 | `web/src/pages/Dashboard.tsx` | 半成品 |
| Campaigns | 4 字段元数据表；无统计/分组/来源/状态/批量/Metrics | `web/src/lib/entities.ts:66-80`；`EntityList.tsx` | 半成品 |
| Flows | 5 字段 CRUD；点击链路不读取 | `entities.ts:88-94`；`src/routes/click.ts:52-100` | 空壳 |
| Offers | 6 字段；无 network/cap/国家/类型 | `entities.ts:51-58`；`migrations/0003_objects.sql` | 半成品 |
| Landings | 4 字段；无 LP 服务路由 | `entities.ts:102-112`；`src/lib/cache.ts:29` | 近乎失效 |
| Sources | 3 字段；点击 sourceId 恒空 | `entities.ts:120-131`；`src/routes/click.ts:77` | 无真实数据 |
| Affiliate Networks | 3 字段；postback 用全局 key | `entities.ts:139-143`；`src/routes/postback.ts:40-42` | 半成品 |
| Domains | 3 字段；点击不读 hostname | `entities.ts:151-155` | 半成品 |
| Create report | 单维度 clicks/uniques | `web/src/pages/CreateReport.tsx` | 半成品 |
| Click log | 13 列 / 3 过滤 / 本地排序 | `src/lib/clicks.ts:63-83`；`ClickLog.tsx:62-73` | 半成品 |
| Conversion log | 12 列；无币种/sub_id/network | `web/src/lib/conversions.ts:95-108` | 半成品 |
| Trends | hour/day + clicks/uniques | `web/src/pages/Trends.tsx` | 半成品 |
| Settings | 只读诊断页 | `web/src/pages/Settings.tsx` | 缺失业务面 |
| Maintenance | 仅 rollup API | `src/routes/admin-rollup.ts` | 无 UI |
| Users | 无表/无角色/无 ACL | `src/routes/auth.ts`；`src/lib/auth.ts` | 缺失 |
| Integrations | 无连接器/无成本同步 | — | 缺失 |
| Click filtering lists | campaign 级规则 + 点击前置拦截；与 Keitaro 资源名单导出语义分叉（#136，见下） | `migrations/0013_campaign_lists.sql`；`src/lib/list-rules.ts`；`src/routes/click.ts`；Campaign 编辑器 Lists tab | 已实现（F7 #9） |
| Exported reports | 仅即时 CSV | `ClickLog.tsx:88-97` | 缺失 |

---

## 2. 已核实的 P0 业务缺陷

### F1 点击 clickId 复用

- `src/routes/click.ts:72-73` 直接使用 `payload.clickId`；运行时无 `ct3.sign` 调用（仅测试/脚本）。
- 与 `docs/m2-plan.md:124`「每击动态生成新 UUID」冲突。
- 单测 `src/routes/click.test.ts:87` 反而断言 `b1 === payload.clickId`，固化了错误行为。
- 影响：同一链接多次点击共享 clickId；明细/归因串号；Campaign 无签发链接入口。
- **状态（2026-11-04）**：代码已在 `37fbf99` 修复——每击 `crypto.randomUUID()`；新增 `POST /api/admin/tracking-links` 与 Campaign 签发 UI；单测覆盖同链两击不同 clickId。Issue #1 保留 OPEN，待云端冒烟。

### F2 sourceId 恒空

- `src/routes/click.ts:77` 写 `sourceId: ""`；AE b5 为空。
- 影响：Sources 模块、sourceId 报表、按来源成本/优化全部失效。
- **状态（2026-11-04）**：代码已在 `37fbf99` 修复——`source_id` > `source` > `utm_source` 解析后写 AE b5；单测覆盖优先级与限长。Issue #2 保留 OPEN，待云端冒烟。

---

## 3. 其余 P0/P1 业务差距

| # | 差距 | 证据 | 等级 |
|---|---|---|---|
| F3 | Flow/Landing 不参与点击决策；无过滤器/轮换/权重/LP 路由 | `click.ts:52-55,100`；`flows` 表不读；`LANDING_PAGE_CACHE` 未用 | P0（Issue #11） |
| F4 | 维度报表无 conversions/revenue/cost；转化/收入仅全局 | `src/lib/report.ts:54-67,102-110,114-126` | P0（M6.2 已补维度指标；残余 cost=0 归 #8/F5） |
| F5 | 转化两状态桶、无 currency/cost、`is_unique` 不写、`$` 硬编码（2026-11-04 已补，见 §7） | `src/lib/conversion.ts:5-12`；`migrations/0002_conversions.sql`；`Dashboard.tsx:60` | P0（Issue #12；币种/cost/isUnique 已补，见 §7） |
| F6 | 单管理员、无 users/角色/Campaign ACL/API key | `src/routes/auth.ts`；`src/lib/auth.ts` | P0 |
| F7 | Click log 字段/过滤/排序不足；Settings/Maintenance/Integrations 无业务页 | `src/lib/clicks.ts:63-83`；`ClickLog.tsx`；`Settings.tsx` | P1 |
| — | 列表无分页/筛选/批量/列配置，固定 100 条 | `EntityList.tsx:8-66` | P1 |
| — | Offer 无 network/cap/国家；Network 无 postback/offer 关联；Domain 无 DNS/SSL/status | `entities.ts:51-58,139-155` | P1 |
| — | 成本同步/Integrations 缺失，AE cost 恒 0 | `click.ts:87`；无集成代码 | P0（成本闭环） |
| — | bot 只打标不排除；unique 判据固定 ip+ua、DO 记录久不清 | `dimensions.ts:17-21`；`UniqueShard.ts:55-71` | P1 |
| — | campaign/offer 状态不参与点击校验，paused 仍 302 | `click.ts:52-55,100` | P1 |

---

## 4. 业务规则差异

| 规则 | Keitaro（有证据部分） | 我们 |
|---|---|---|
| 归因窗口 | S2S timeout 5s（recon:35）；窗口本身 `[未验证]` | token 7 天 TTL |
| unique | UC (campaign)/UC (global)；判据 `[未验证]` | DO 按 campaign，ip+ua；内存 TTL 30 分钟但 storage 记录不过期 |
| revenue/payout/currency | Cost/Revenue/Profit/ROI；Offer currency | 币种按转化行入库（0008）；跨币种汇总/换汇未做 |
| 转化状态 | Lead/Sale/Rejected/Registration/Deposit/Trash/Custom | approved/rejected 两桶 |
| 时区 | Dashboard URL 含 timezone；System 有转化日期口径 | 固定 Asia/Shanghai 日界 |
| 成本 | FB/TikTok/Google Ads 拉取 | 无 |
| postback 重试 | `[未验证]` | 单次同步写，无重试/死信 |
| 权限 | Users/角色/授权 campaign | 单管理员全量 |
| 重复 postback | 同 subid 覆盖旧转化（api-plan） | `ON CONFLICT DO NOTHING`（有意差异，需记录） |

---

## 5. 四问（业务轴，摘要）

1. **顶尖从业者额外做什么**：先定指标字典与口径合同；做点击—转化—回传—对账账本；差分对账；unique/反作弊可配置；流量模拟/影子模式；数据质量看板；权限与审计；链接生命周期管理。
2. **原始材料**：Keitaro Admin API OpenAPI（`admin-api.docs.keitaro.io/openapi.json`，`[待实测可达]`）；demo 的 HAR/网络请求；官方 Click/Postback 文档；Meta/Google/TikTok 回传规范；联盟后台真实报表；release notes/glossary；我们的生产日志。
3. **方法与工具**：CDP/HAR、OpenAPI 字段 diff、差分测试、属性测试（幂等/唯一）、golden dataset 快照、AE↔D1↔API 对账 SQL、k6/故障注入、契约测试。
4. **外部证明**：Keitaro demo 作为 oracle；广告平台后台 cost/conversion；联盟 postback 日志；真实结算；独立 reviewer；CI 对账报告；投放团队验收。

---

## 6. 建议顺序

1. 可运营闭环：F1 token/clickId → F2 source → F3 flow/landing/状态校验。
2. 可赚钱闭环：F4/F5 维度级转化/收入/成本 → 币种 → 成本同步 → ROI/EPC/CR。
3. 可管理闭环：Campaign 统计列表/编辑器 → 各对象真实字段。
4. 可治理闭环：Users/权限 → Settings/Maintenance → Import/Export/审计/归档。

验收统一以「同一批合成流量在 Keitaro demo 与我们的逐指标差分」为准，不以截图相似度代替业务正确性。

---

## 7. 当前状态（2026-11-04 复核，替代 §2/§3 的旧结论）

| 项 | 状态 | 证据 | 未完成部分 / 归属 |
|---|---|---|---|
| F1 clickId 每击新建 | **代码已修复**（`37fbf99`） | `src/routes/click.ts:67` 每击 `crypto.randomUUID()` 并重签 token；`src/routes/click.test.ts:142` 断言两次点击 clickId 不同；签发入口 `POST /api/admin/tracking-links` + Campaign 编辑器按钮 | 云端冒烟（同一 token 两次点击 → AE b1 不同）待 M6.5 部署后执行 `[未验证]`；issue #1 未关闭 |
| F2 sourceId 解析 | **已实现**（`37fbf99` + `69783bf` + 2026-11-04 `0009`） | 优先级：查询参数（`source_id`/`source`/`utm_source`）> token 绑定 > Campaign 默认 source > 空串（`click.ts`）；`campaigns.default_source_id` + migration 0009；campaign CRUD 写穿 KV `campaign:<id>`（空值删键）；非法值策略：控制字符剥离/trim/截断 128，不做存在性校验（未知 ID 原样入 AE，报表暴露），配置缺失/损坏不阻断点击；`click.test.ts`、`admin.test.ts` 覆盖 | 云端冒烟（一次点击后 `/api/report/range?dim=sourceId` 返回该 source）待部署后执行 `[未验证]`；issue #2 未关闭 |
| F3 Flow/Landing 点击决策 | **已实现**（2026-11-04，migration 0010/0011） | `flows.state/filters/weight/position`；点击按 token flow > 过滤器命中 flow 的加权抽签（FNV-1a(clickId)）> 默认 flow 决策；flow 的 offer/landing 覆盖 token 值并写入 AE/出站 token；inactive campaign/flow 与 paused offer 不跳转；landing HTML 经 `LANDING_PAGE_CACHE` 返回 200，缺失回退 302；flow/landing CRUD 写穿 KV；单测含国家过滤命中/不命中与 25/75 权重 1000 次分配误差 ≤6% | flow 监控、收藏/统计列与 position 的可视化轮换编辑器未做；云端冒烟待 0011 部署后执行 `[未验证]`；issue #11 未关闭 |
| F4 维度级转化/收入/成本 | **已实现**（M6.2 `5b60749`） | `src/lib/report.ts:28-35` 返回 cost/conversions/revenue/profit/cr/epc/roi；`src/routes/stats.ts` 汇总 7 KPI | 无（成本依赖 F7 集成同步，当前 AE cost 恒 0） |
| F5 转化模型 | **已实现**（2026-11-04，migration 0008/0012） | `conversions.currency/cost/conversion_type` + schema 1.10.0；postback 校验 `currency`/`cost`/`isUnique`（非法 400）并按关键词归一出 `status`（计量桶）+ `conversion_type`（sale/lead/registration/deposit/trash/rejected/custom，`status_raw` 留审计）；Conversion log 支持桶/类型筛选与类型列，金额按行币种格式化；`conversion.test.ts`/`postback.test.ts`/`conversions.test.ts` 覆盖 | 跨币种汇总/ROI 换汇（需汇率源）；成本来源（#8 集成同步）；issue #12 未关闭 |
| F6 多用户/ACL | 开放（用户指示鉴权最后做） | `src/routes/auth.ts` 单管理员 JWT；Users 页只读 | issue #5 |
| F7 集成/归档/黑白名单/批量导入/日志字段 | 部分 | M6.4 已建 Settings/Maintenance/Users/Integrations UI；**批量导入已实现**（`POST /api/admin/conversions/import` + `/maintenance/import`，200 行分片、dryRun、幂等、错误 CSV）；**点击过滤名单已实现**（0013 + `click.ts` 前置拦截 + Campaign Lists 编辑器）；**Branding 已实现**（KV `branding:*`、魔数校验 512 KB、公开读取 ETag/304、壳层/登录页即时生效）；**Archive 已实现**（`0014_archive.sql` 软删除、8 个可归档实体恢复/永久删除/清空、保留期自动清理；Groups tab 与后端 API 实体清单一致）；issue #5–#10、#220。第三方账户连接未实现；issue #10 仅剩超大队列化 |

**建议顺序（与 §6 一致）**：F2 补全（Campaign 默认 source + 非法值策略）→ F3 点击决策 → F5 转化模型 → F7 逐项 → F6（鉴权最后）。

## Campaign 点击过滤名单的产品边界（#136，2026-11-08）

本入口保留现有 campaign 级点击过滤能力，并以 **Click filtering lists** 命名：Reports 导航与弹窗使用相同名称，Campaign 编辑器的 Lists tab 复用同一规则编辑器。规则按 IP/CIDR、country、User-Agent、referrer 匹配；非空白名单先作为准入闸门，黑白名单同时命中时按优先级处理，被拦截的点击返回配置的跳转或 404，且不计入 AE 报表。现有 API 字段和存量名单数据保持原契约，无数据迁移。

这是 #136 验收标准中“保留现语义并改名”的明确决策。Keitaro B&W Lists 所指的 creative_id/source/sub_id 等资源收集、聚合和复制/CSV 导出到广告网络，是另一种产品能力；当前入口不提供该能力，也不应以点击过滤已实现作为对标完成的证据。历史参考截图中的 Black and White Lists 名称保留为参考资料，当前功能与差距说明以本节为准。
