# #135-PR-A 实施计划 — Campaign 配置闭环 runtime（cost 群 + uniqueness 群）

> 队列第一项（P1）。存储半边（0029 四列 + read-back）已随 epic #166 上 main；本 PR 做点击热路径**运行时消费**。
> 拆分：PR-B = update_costs 按时间段回写 API + tracking 三开关出站接线 + parameters 出站替换（后续递归项）。

## 需求澄清（§11）

- **结合子**：epic 挂账后第一项 runtime；用户战略「基础修完按 issue 逐个修」。职能面 = 技术后端（点击链/AE 槽位）+ 业务投流归因（cost/uniques 报表口径）。
- **拆分判据**：五组验收全做一次 PR 过大；update_costs 独立语义（写路径）。PR-A 收同一热路径上 cost+uniqueness（CampaignConfig 快照扩展一次服务两组）。
- **CPM 折算口径**：per-click cost = cost/1000（行业惯例，Keitaro 官方文档未明示 per-click 折算 `[未验证]`，plan 标注妥协）。
- **cost 优先级**（对齐 SourceParameters.cost placeholder 语义）：cost_auto=1 且出站参数里 cost 别名命中 → 用参数值；否则 campaign.cost 静态值。cost_model 决定折算：cpc/cpa/fixed = 原值 per-click；cpm = 原值/1000。
- **豁免**：tracking 三开关（send_se_referrer/use_title_as_keyword/send_query_params）出站接线属 PR-B，本轮书面豁免（列保留，不删）。

## 改动文件

| 文件 | 改动 |
|---|---|
| `src/lib/campaign-config.ts` | CampaignConfig + costModel/cost/costAuto/cookiesTtl/bindVisitors；syncCampaignConfig 从 row 读（0029 列）；tombstone 补默认 |
| `src/durable/UniqueShard.ts` | isUnique(ip, ua, opts?: { ttlMs?, bindKey? })——TTL 可配默认回退 30min；bindKey（s/sl/slo → ip_ua / ip_ua+landing / ip_ua+landing+offer）进判重键 |
| `src/routes/click.ts` | ①三处 `cost: 0` 硬编码 → resolveClickCost(campaignCfg, runtime, requestUrl)；②isUnique 调用传 cookiesTtl/bindVisitors（landing/offer 维度在决策后不回填——绑定维度取签发时 payload 的 landingId/offerId，与 Keitaro「visitor 绑定」一致） |
| `src/lib/runtime-settings.ts` | 无改（resolveAliasParam("cost") 已存在） |
| `src/routes/click.test.ts` | 新 describe #135：cost 四折算 + cost_auto 参数优先 + TTL 可配 + bind 维度 |
| `src/durable/UniqueShard.test.ts` | 新建：TTL 界内/过期/bind 键隔离 |
| `ops/scripts/ci/issue-checks.mjs` | entry 135（unit ×2） |

## 风险

- 中：点击热路径改动——旧 KV 快照无新字段 → 全部回退默认（weighted 回退同款判据：undefined → 30min/s/cost 静态 0），回归不破。
- AE d2 槽位契约（doubles [isUnique,cost,revenue,1]）不变，只改 cost 来源。

## 验收与度量（§12）

- KPI：vitest #135 describe 全绿；click.test.ts 全 spec 绿（回归）；UniqueShard.test 绿；tsc clean；check:bundle exit 0。
- 测试脚本：`npx vitest run src/routes/click.test.ts src/durable/UniqueShard.test.ts -t "#135"`；全量 `npx vitest run src/routes/click.test.ts src/durable/UniqueShard.test.ts`。
- issue-checks entry 135：cost 折算+快照（unit）、TTL/bind 维度（unit）。
