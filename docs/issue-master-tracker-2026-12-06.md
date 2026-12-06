# 开放 Issue 主台账（自动生成）

<!-- generated:issue-tracker-sync -->

> 本文件由 `node ops/scripts/dev/issue-tracker-sync.mjs` 生成，**请勿手工编辑**；要改分类就改 issue 标签或脚本规则。
> 仓库：`isuyee88/keitaro-benchmark-cf`；生成时间：2026-12-06T22:52:22.505Z；开放 issue：**45**。

## 阅读约定

- 优先级以标签 `p0/p1/p2` 为准；无优先级标签的归入「权威基线 / 长期跟踪」。
- 关闭/合并必须带证据链接；`status/needs-verification`、`known-issue` 表示尚未验收。
- 每项的验收口径写在 issue 正文；本台账只做索引，不复制正文。

## P0（当前最高优先，WIP ≤3）（8）

| # | 标题 | 标签 | 更新 |
|---|---|---|---|
| 1037 | [p0] main 分支保护与 required checks（auto-merge 安全） | p0, ops, area/ci, source:review | 2026-12-06 |
| 1033 | [p0] 点击状态分档与零 I/O 契约（edge / tracked / exact） | p0, debt, area/click-path, source:review | 2026-12-06 |
| 980 | 交互下拉化 P0: 选项注册表骨架 + 报表时区/Flow filter values | p0, source:review | 2026-12-06 |
| 974 | [p0][S1] 管理端读放大：消灭全表 COUNT（D1 行读 -5x / 管理端 p95 -5x） | enhancement, p0, area/reports, area/objects, source:review | 2026-12-06 |
| 951 | [p0] Q2.2 成本只读适配器：ActiveRevenue（XmlClickReports + token 生命周期） | enhancement, p0, area/reports, area/objects, source:review | 2026-12-05 |
| 950 | [p0] Q2.1 成本只读适配器：Trillion（campaign / traffic-source 维度日花费） | enhancement, p0, area/reports, area/objects, source:review | 2026-12-05 |
| 949 | [p0] Q2.0 外部数据源只读探活：Trillion / ActiveRevenue / Impact / MyLead / PartnerBoost / MaxConv / Zeropark / Google Ads | enhancement, p0, area/objects, source:review | 2026-12-05 |
| 928 | [p0][Q2] 流量源成本自动同步：TrafficSourceConnector + Trillion / ActiveRevenue | enhancement, p0, area/reports, area/objects, source:review | 2026-12-06 |

## P1（24）

| # | 标题 | 标签 | 更新 |
|---|---|---|---|
| 1036 | [p1] 运营效率任务预算与本地埋点（点击 / 滚动 / 耗时） | enhancement, p1, area/objects, source:review | 2026-12-06 |
| 1035 | [p1] 成本/性能驾驶舱：每 Campaign 状态成本、命中率、302 P95、预算告警 | enhancement, p1, area/reports, source:review | 2026-12-06 |
| 1034 | [p1] Rollup 新鲜度 SLO：水位线、>3h 回填、页面新鲜度 | p1, ops, area/reports, source:review | 2026-12-06 |
| 989 | AR 外部执行器（ActiveRevenue 不进 Worker） | p1, source:review | 2026-12-06 |
| 987 | 优化引擎 P0（只提案不执行：止损/扩量建议） | p1, source:review | 2026-12-06 |
| 986 | zone×conv 归因物化（优化引擎硬前置，需批准立项） | p1, source:review | 2026-12-06 |
| 985 | 提案表 + 飞书交互审批通道 | p1, source:review | 2026-12-06 |
| 984 | sync_jobs 注册表 + 登记现有 ASN 源（同步/定时整合骨架） | p1, source:review | 2026-12-06 |
| 983 | bot-evidence 接 ASN 索引（去硬编码数据中心 ASN） | p1, source:review | 2026-12-06 |
| 981 | 交互下拉化 P1: source.s2s_status_mapping UI + campaign 名单 country | p1, source:review | 2026-12-06 |
| 978 | [p1][S7] DO 双写改单写（行写 -2x）+ alarm 合并 + 陈旧 DO namespace 盘点（删除需授权） | p1, debt, ops, source:review, known-issue | 2026-12-06 |
| 977 | [p1][S4] 报表查询 5x：rollup 优先 + 缓存键稳定化 + SWR（AE SQL -5x） | enhancement, p1, area/reports, source:review | 2026-12-06 |
| 976 | [p1][S3] 点击热路径零同步 KV/D1 I/O（承接 #664 H1/H2，KV 读 -5x） | enhancement, p1, area/click-path, source:review | 2026-12-06 |
| 975 | [p1][S2] Cron 降频 5x：多触发器 + 逐任务 SLA（Worker 请求 1440→288/天） | enhancement, p1, ops, source:review | 2026-12-06 |
| 955 | [p1] Q6.0 最小切片：统一确认弹窗（ConfirmDialog / ModalsProvider）替换全仓 window.confirm / window.alert | enhancement, p1, area/objects, source:review | 2026-12-06 |
| 954 | [p1] Q3.2 飞书通知通道 + 通知中心已读 / 跳转 / 静默 | enhancement, p1, area/settings, source:review | 2026-12-06 |
| 952 | [p1] Q2.3 成本口径落到点击维度 + 报表来源标注 + 与平台后台误差验收 | enhancement, p1, area/reports, source:review | 2026-12-05 |
| 941 | epic: Keitaro 基线 + 自动化/AI 差异化（2026-12-06 战略转向） | p1, source:review, epic | 2026-12-06 |
| 935 | [p1][Q6] 报表「发现→动作」闭环：异常信号 + 行内动作 | enhancement, p1, area/reports, source:review | 2026-12-06 |
| 929 | [p1][Q3] 指标告警与通知通道（飞书优先）：规则表 + cron 评估 + 通道抽象 | enhancement, p1, area/settings, source:review | 2026-12-06 |
| 927 | [p1][Q8] MaxConv 迁移导入器：源 / campaign / offer / 域名 / postback 只读导入 | enhancement, p1, area/objects, source:review | 2026-12-05 |
| 926 | [p1][Q7] 联盟 Connector 产品化：UI + apply 直落 + 凭据加密 + 定时同步 + 首批真实适配器 | enhancement, p1, area/objects, source:review | 2026-12-06 |
| 720 | 性能验收门禁: 302 P95<200ms / 缓存命中率>95% / Lighthouse 各项>90（补全 #684/#718/#719 缺口） | p1, debt, area/click-path | 2026-12-06 |
| 670 | 流程: 发布与验证工具链精简（恢复 strict 路径/门禁最小集/#453 机制退役，需批准） | p1, debt, ops, source:review | 2026-12-06 |

## P2（10）

| # | 标题 | 标签 | 更新 |
|---|---|---|---|
| 1046 | [p2] deploy.yml superseded 自愈会为已上线 sha 再起 run，导致 version 不匹配假失败 | p2, ops, area/ci, source:review | 2026-12-06 |
| 988 | Campaign 创建最小闭环（暂停态+读回+人工放行） | p2, source:review | 2026-12-06 |
| 982 | 交互下拉化 P2: offer currency / conversion_timezone Combobox | p2, source:review | 2026-12-06 |
| 979 | [p2][S5] 管理端首屏：边缘注水消除串行瀑布（4→1 请求） | enhancement, p2, area/objects, source:review | 2026-12-06 |
| 940 | [p2] E2E 选择器契约（data-testid + page object）降低 UI 演进摩擦 | p2, debt, area/ci, source:review | 2026-12-06 |
| 937 | [p2] CAPI 扩展 Google Enhanced Conversions + event_id 去重 | enhancement, p2, area/settings, source:review | 2026-12-05 |
| 936 | [p2][Q10] 成本模型补 CPV（Trillion $CPV）与多币种汇率（USD/CAD） | enhancement, p2, area/reports, source:review | 2026-12-05 |
| 934 | [p2][Q9] 命令面板（Spotlight）+ 自然语言意图 → 报表参数（确定性，不接 LLM） | enhancement, p2, area/reports, source:review | 2026-12-06 |
| 931 | [p2] 报表维度扩展：ISP / 城市 / 连接类型 / 语言 / 关键词 + subId6-10 + 历史段 sub_id | enhancement, p2, area/reports, source:review | 2026-12-05 |
| 719 | 架构与规范规划: 前端统一 Mantine 9 + 后端 Hono/Cloudflare 最佳实践 + 模块化单一入口与代码规范门禁 | p2, debt, source:review | 2026-12-06 |

## 权威基线 / 长期跟踪（无优先级标签）（3）

| # | 标题 | 标签 | 更新 |
|---|---|---|---|
| 881 | design(ui+arch): 十大交互与布局设计理念全仓审查及改进实施计划（Token分层/Mantine资产收敛/AI意图/边缘首屏） | — | 2026-12-05 |
| 874 | ui(mantine): 全站组件 Mantine 9 官方化迁移、工具栏空间优化与堆叠弹层统一规范 | — | 2026-12-05 |
| 753 | 架构评审与极限优化方案（V2）：代码瘦身 40%+、缓存命中 99.5%+、提速 50%+ 与 Cloudflare 额度极限压降 | — | 2026-12-06 |

