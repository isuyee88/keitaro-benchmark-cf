# Keitaro Demo 后台 recon — Settings 体系

> 来源：`https://demo.keitaro.io/admin/?login=admin&password=demo` 逐步 CDP 浏览器实测
> 截图：`keitaro-shots/`（settings-main-aliases.png、maintenance-status.png、dashboard.png、trends.png、domains.png、users.png、offers-list.png、traffic-sources-list.png、traffic-source-editor.png、affiliate-networks-list.png、landings-list.png、reports-clicks-log.png）

## 一、Settings 主菜单（Settings 按钮下的子树）

```
Settings
 ├─ Main（主设置）
 ├─ Bot lists
 ├─ System
 ├─ Privacy
 ├─ Branding
 ├─ Postback URL
 ├─ Custom metrics
 ├─ Conversion types
 └─ Geo DBs
Maintenance（维护，独立子树）
 ├─ Geo profiles
 ├─ Status
 ├─ Logs
 ├─ Archive
 ├─ Import conversions
 ├─ Simulate traffic
 └─ Delete statistics
Integrations（集成）
```

### 1. Main（主设置）字段
| 字段 | 值/说明 |
|------|---------|
| URL path for landings | `lander`（落地页 URL 前缀路径） |
| Currency | `USD` |
| S2S postback timeout | `5`（秒） |
| Enable campaign autosave | checkbox，未勾 |
| Admin Dashboard accessible by IP | checkbox **checked** |
| Enable tracking cookies | checkbox **checked** |
| Allow PHP in local landing pages | checkbox **checked** |
| Ignore prefetch requests | checkbox **checked**（提示：prefetch 是"非真实访问"的特殊请求类型） |
| Global aliases for parameters | 展开面板（见下） |

### 2. Global aliases 参数别名面板（默认值）
| 别名 | 默认值 |
|------|--------|
| keyword | `keyword, utm_term, utm_kwd` |
| cost | （空） |
| currency | （空） |
| external_id | （空） |
| creative_id | （空） |
| ad_campaign_id | （空） |
| source | `source, utm_source` |
| sub_id_1 … sub_id_30 | 30 个子 ID 位（空） |

说明：全局别名把下游参数名映射到 30 个 sub_id 槽位 + keyword/cost/currency/external_id/creative_id/ad_campaign_id/source。这是归因字段统一的枢纽。

### 3. System（系统设置）
- Audit log retention（天，0=无限）
- Expiration time for LP tokens（分钟）
- Archive retention（天，0=存所有归档实体）
- Report display：`Tree` / `Table`
- Report display conversion date：`Conversion`（转化日期口径）
- Enable statistics（统计开关）
- Statistics data retention（天，0=无限）
- **Keitaro version: 11.1-beta.5**｜Build **11.2.0-beta.76-2026-03-20-00:41:03**｜Update 按钮 + 上传文件
- Status 页 = 可看组件级监控（见下）

### 4. Maintenance Status（运维状态页）
运行时实况（实测）：
- Clicks 21,286,579｜Conversions 3,192,839
- Data processing queue size 0｜Maintenance queue size 0
- Free disk 51.33 Gb / 74.96 Gb
- MySQL size 4.55 Mb｜Clickhouse size 2.95 Gb
- Cache storage：**redis**
- Uptime 417 天
- CPU load 4.58%｜Free RAM 5.41 Gb｜Cache size 27.93 Mb
- **组件级矩阵**（组件/CPU/内存）：guest-redis、system-redis、nats、redis、clickhouse、mariadb、nginx、tracker-sandbox、tracker-admin、tracker-traffic、tracker-cli-cron-worker-channel-1..6

架构启示：Keitaro 生产 = nginx + mariadb + clickhouse + redis + nats + 独立的 tracker-traffic / tracker-admin / cron workers（channel 并行）。**clickhouse 存原始事件、mariadb 存元数据、redis 缓存、nats 异步队列** —— 我们的 Cloudflare 栈要类比映射（见架构研究 doc）。

## 二、Dashboard（#!/dashboard）
分组面板（可拖拽排序 + 列自定义）：Landing page / Offer / Source / Recent Clicks
- 每面板行：Clicks、UC (campaign)、Conv.
- Recent Clicks 列：Event id、Date and time、Campaign、OS Logo、Browser、IP、Destination
- 实测命中：campaign "Meta Ads Food Delivery Promo" → 落地 Little Caesars @ `_subid=34tqp99.2.14gvrd`
- URL state：`?s=~(campaign~null~range~(from~to~interval~today~timezone~UTC)~enabledMetrics~(clicks~campaign_unique_clicks~conversions~cost))` —— **服务器端状态序列化在 hash 里**（retained-state SPA）

## 三、Trends（#!/trends）
- 维度列：datetime/year/month/week/weekday/day/hour/day_hour/landing_clicked_datetime/destination…
- 度量：与 Clicks dumps 一致（68 列级状态 hash `?s=~(columns~(...)...`）
- 行：2026-11-03 | 1 | 1 | 1 | $0.00 … ROI% … ≤ pager + Export

## 四、Domains / Users / 对象列表
- Domains columns：checkbox/id/name/default_campaign_id/default_campaign/campaigns_count/notes/more/group/error_description/error_solution/status/next_…
- Users：列表（权限/角色管理入口）
- Offers / Landing Pages / Affiliate Networks / Traffic Sources：统一列表（state/name/notes/clicks/visitors/unique/… + profitability 计算列 + per-row Export）
- Traffic Sources 实测：id 4 Facebook.com、id 3 GoogleAds、id 1（空名）—（2 of 2 是 3/4，id1 是别名旧表）

## 五、关键交互模式（归一到 ERP 建模）
1. **列表 → 编辑**：所有对象列表行点击进 `#!xxx/{id}` 编辑器；状态下钻统一 `?s=~(...)` 序列化
2. **弹窗**：Settings 的 Update/Choose file 弹窗、postback 编辑弹窗、flow 编辑器弹窗
3. **度量口径**：点击行、列、头排序都是 hash 状态变更（无整页刷新）——纯前端 Grid + 服务端聚合

## 六、Integrations（#!/integrations）

面板 = 预设集成入口列表（每条=一篇"接线指南"文档，点击进其专题页）：
- **Suggest integration**（按钮）
- Receiving costs and sending conversions to **Google Ads**
- Receiving costs and sending conversions to **TikTok**
- Setting up integration to receive ad campaign costs from **Facebook via API**
- Setting up integration to send conversions to **Facebook via the API**
- **Domain proxying** in Keitaro
- Affordable domain registrar

进入 Facebook 专题页（#!/integrations/facebook）：顶部 "How to integrate with Facebook?"（展开文档，若 iframe 内容则需另抓）+ "Add account"（连账户）+ Search account；账户表：Name / Status / Next update。含义：**Keitaro 集成层 = 广告平台归因连接器（拉 costs + 回推 conversions），不是通用 webhook**——对应我们的转化成本同步（cron 拉 FB/Ads 成本）+ postback 回传，Queues 后处理即此面。

截图：`integrations-facebook.png`。

## 七、Reports 报告区（#!/clicks/log、#!/conversions/log）

- 路由 `#!/clicks/log`：点击日志 = 逐条事件明细表（非聚合报表）。实测标题行 + 1 数据行（id 一列值超长），可读文本极少（表格体为嵌入 grid，「text」抓不到，需截图）。
- 列状态 hash（68 列，全部可开关+可排序）：`profitability/event_id/sub_id/datetime/ip/campaign_id/stream_id/landing/offer/ts/affiliate_network/country_flag/region/city/os_icon/browser_icon/connection_type/device_type/device_model/is_bot/is_unique_campaign`（默认开 20 列）+ 大量默认关列（event_type/campaign 名/group/stream/source/x_requested_with/referrer/search_engine/keyword/visitor_code/30×sub_id/operator/isp/country/language/user_agent/os/browser/cost/domain/revenue/landing_clicked_datetime/destination/…/profit/lead_revenue/sale_revenue/rejected_revenue/trash_revenue…）。**这是 click event 全字段爆炸清单——offer/ts 关联 join + 归因指标计算的输入全集**。
- 数据行实测（2026-11-03）：event_id `01a1a1b2-646b-71c9-8477-b6d5923e17a434`、sub_id `tqp99.2.14gvrd`（= 我们的 ct3 token 位）、datetime `2026-11-03 13:56:15`、ip `61.18.128.162`、campaign `25`、landing `Little Caesars`、offer `Facebook.com`、ts `Unknown`、affiliate_network `Hong Kong`、country_flag `Unknown`、os/browser `Desktop computer`、connection_type `1`… row `1 - 1 of 1` + **Export**。
- 工具栏：Filters / search box / 分页 / **Export** 按钮。`c=~(...)` + `s=~(...)` + `limit~25~offset~0`（服务端分页 + 列裁剪 + 排序 hash）。
- 布局要点：明细 grid 与聚合报表（create report）是**两个不同对象**——前者看单事件，后者做维度聚合。我们的 AE 明细面板 + report-builder 可对应。

截图：`reports-clicks-log.png`。

## 八、Campaign Report 官方文档对照（docs.keitaro.io/en/campaigns-and-streams/campaigns-report.html）

官方对 Campaign Report 页的定义与我们在 demo 实测一致（这是 Campaign 列表/统计页，非聚合报表）：
- 目的：`Page for managing campaigns and viewing statistics`（管理活动 + 查看统计）。
- 主区操作：**Create**（新建 campaign）/ **Groups**（活动分组管理）/ **All Sources**（按 source 过滤）/ **All Groups**（按组过滤）/ **All States**（按状态：with clicks / inactive / active）/ **Time Interval**（时间区间选择）/ **Refresh**/**Metrics**（管理人员 + 选择显示的度量列）/ **Actions**（多选 checkbox 批量操作）/ **Statistics Table**（活动+统计表）。
- **Access Rights**：用户只能看到管理员授权的活动与统计（权限模型）。
- 文档侧栏还列出了完整官方知识库目录（供逐项对齐蓝图用）：Domains(域连接/Cloudflare 连接) / Campaigns&Flows(创建/Flows/过滤器/URL/参数/集成/重定向/Actions/监控/落地页与Offer拆分测试/S2S postbacks/占位符/手动更新成本/清理统计/流量模拟) / Landings&Offers(落地页报表/LP型:Local|Redirect|Preload|Action/JS adapter/编辑器/Offers报表/多Offer/Offer URL/占位符/更新参数/Conversion Cap/LP开发指南) / Sources(添加流量源/报表/S2S/传参/HasOffers) / Conversions(Conversion log/Postback/Affiliate networks/导入转化/Postback排障/API回推/FB Pixel/TikTok Pixel) / Integrations(KClient PHP|JS/Tracking Script/WP插件/Banners) / Team(加用户/权限/Admin API Keys) / Settings(设置/Profile/Geo DBs/Bot lists/Conversion types/Custom metrics/System/Privacy/MCP) / **Reports**(Dashboard/Trends/**Create report**/Click log) / 三方集成(FB Conversions|Costs/Google Ads/TikTok/Dolphin/FBTool/Cloudflare/Namecheap) / Maintenance(升级/迁移/Geo profiles/Status/Logs/Archive/排障/安全/ClickHouse/下钻报表/全局搜索) / Development(**Click API**/Admin API/CLI/自定义重定向|Action|Filter|占位符/PHP接口) / Release notes / Glossary / FAQ。

> 对照要点：这个目录 = 我们蓝图的功能全景索引。其中 **Reports 子节（Dashboard/Trends/Create report/Click log）**、**Development 的 Click API/Admin API** 是与我们报表层/接口层直接对应的官方锚点。

## 待续（下一轮可收尾）