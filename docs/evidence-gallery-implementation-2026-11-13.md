# 证据图库实施方案（2026-11-13）

本方案把 `.gstack/campaign-audit-20261111-live/evidence-gallery.html` 转成有依赖、代码归属和验收条件的实施批次，沿用 [模块交付契约](module-delivery-plan.md) 与 #233。Issue 是工作项状态的唯一事实源；本文记录本次判断和执行范围，不维护另一份实时看板。

用户于 2026-11-13 授权继续核实并修复。首批收敛到 #301 联盟方向与 Offer 参数、#297 图表 tooltip 原始值；本文不是完成声明。历史证据保持原样，新验证另存，不能用新结果覆盖旧失败。

## 1. 如何解释原文档

HTML 内嵌 `evidence-data` 的 checkpoint 为 `2026-11-12T08:24:30.234Z`，源码基线为 `75212cb4a15715ef188ae0126f533a4e1d6258c6`，本地侧地址为 `127.0.0.1:8798`。它是截图、输入、DOM 输出的浏览索引，不是验收报告。

| 指标 | 直接解析 HTML 的结果 | 实施含义 |
| --- | --- | --- |
| 原始记录 / 独立步骤 | 707 / 353 | 一步可能有多条或旧版记录，不能把记录数当用例通过数 |
| 双端配对 | 351，均为 `PAIRED_CAPTURE_ONLY` | 仅证明双方截图存在 |
| 同视口图示 | 6 | 仍要对齐草稿、滚动、数据和状态；不能据此计算功能通过率 |
| 缺少配对 | 1：`S23-source-demo-dismiss` | Demo 特有弹窗，已有书面豁免，不制造本地假弹窗补数 |
| 仅旧基线 | 1：`020-cancel` | 已由当前基线 `056-cancel` 覆盖，保留历史，不安排重复开发 |
| 排除旧记录 / 缺失图片文件 | 3 / 0 | 排除记录数与排除步骤数不同 |
| 模块分布 | M1 39 / M2 78 / M3 160 / M4 56 / M6 20 | M0 和 M5 没有截图覆盖，必须用各自运行证据验收 |

`module-coverage.md` 的索引冻结时间较早（2026-11-11），`_audit_summary.md` 也不是终版计数来源。保留其字段清单、问题线索，统计以 HTML checkpoint 为准。Demo 拒绝保存的步骤只能记为参考端阻断；本地保存成功不证明两端保存与运行等价。

## 2. 当前代码复核与旧规划修正

本次开始时工作目录 HEAD 为 `d6d5afe`，本地 `origin/main` 为 `724eeab`，与图库基线不同。HEAD 多出的域名凭据说明属于既有 PR #308；首批代码的 PR 整理必须隔离该既有文档提交，或等待它经正常流程合并，不能悄悄把无关提交当成修复内容。

| 旧材料中的表述 | 2026-11-13 读取当前仓库后的处理 |
| --- | --- |
| 人工发布绕过门禁 | `ops/runbook/deploy.md` 已描述统一 GHA 派发与确切提交检查；#280 是否关闭仍需其验收证据，不能按旧描述再造发布通道 |
| 域名管理全部不做 | 区分旧服务器 IP 管理与 [Cloudflare 原生域名编排](cloudflare-native-advantage-plan.md)；后者已有 #303 及后续决策 |
| Bot 数据源一直等待采购 | #304 的影子评估及 PX7 LITE 路线已进入后续方案；先验证缺失状态、费用和延迟，不把未命中解释为安全 |
| Offer Settings/Values 全是 JSON、Landing ZIP 完全缺失 | 当前 `EntityEditor.tsx` 已有 `RowsEditor` 字段映射与 ZIP 上传路径；分别核对现有组件和真实运行缺口，不重新实现同一 UI |
| 开放 Issue 等于没有代码 | #281、#228 等需要分别检查实现、测试和生产验收；状态为 open 不能单独作为缺失证据 |

## 3. 首批并行修复的明确契约

### A. 联盟参数与回传方向（#301，M2/M3）

- 问题：Network `postback_url` 被当成出站回传兜底，`offer_parameters` 也被追加到该地址；实际 Offer 跳转没有消费这些参数。
- 方案：保留 `postback_url` 作为联盟向跟踪器回调的配置备注；复制、保存该字段不创建出站任务。出站回传继续由 Campaign / Traffic Source 显式配置。Network 参数追加到最终交付的 Offer URL。
- 路径：legacy/paired、独立池、capacity fallback 必须使用实际 Offer 的 Network；不能把原 Offer 参数带到替代 Offer。
- URL 契约：宏展开与编码只做一次；保留已有 query/fragment，签名归因参数继续由现有签名链控制；畸形参数、未知宏和重复键要有明确测试。
- 存储契约：复用 Offer 配置投影及既有发布/修复机制；复用 capacity 已有查询读取关联 Network，不增加逐点击 Network 查询。Network 编辑、归档、恢复和旧快照升级必须纳入测试。
- 文件范围：`postback-outbound`、`import-conversions`、`postback`、`offer-config`、`offer-capacity`、`independent-runtime`、`click`、`admin`、`archive`、`runtime-snapshot-repair` 的必要局部及相关测试；表单说明只修改 Network 回调语义。
- 验收：真实 SQLite 或隔离集成数据；合法点击到回传；仅 Network 字段存在时 postback/import 均不外发；Campaign/Source 显式出站仍正常；配置变更与 fallback 不串用参数。

### B. 图表 tooltip 原始值（#297，M4）

- 问题：`DashboardChart` 将每个指标除以本窗口最大绝对值后绘图，默认 `<Tooltip />` 直接展示这个比例；`Clicks: 0.666666…` 是指标语义错误，仅四舍五入不能修正。
- 契约：保留归一化曲线，tooltip 从对应原始桶取数。主区间、比较区间分别取原值；计数、金额、ROI、CR 使用相应格式，零值/负值/缺桶不串用。
- 文件范围：`web/src/components/DashboardChart.tsx`、必要的图表数据 helper 和相关测试。
- 验收：原始点击 2/3 的曲线可为 2/3，但 tooltip 必须为 2；比较窗口独立取值；负利润、零分母 CR、无比较窗口均覆盖。浏览器 hover 验证与单测分开记录。
- 边界：#297 的 Top Blocks、实体/列偏好及 Apply/Cancel 持久化留后续，不因 tooltip 修复关闭整个工作项。

本轮两条线均需独立审查和环境验收。#288 日期一致性与 #291 自动金额移入后续队列；本方案不宣称它们已修复。#291 的 O15a 参考图是列表报错，不能用于证明自动金额交互，需重新采集有效参考状态。

## 4. 后续实施次序

| 批次 | 范围与依赖 | 可独立交付的结果 | 出口 |
| --- | --- | --- | --- |
| 1 正确性 | 首批 A/B：#301、#297 tooltip | 联盟方向/实际 Offer 参数、tooltip 展示原始指标 | 失败测试 → 修复 → 独立评审；各环境证据分开 |
| 2 关系与结算 | #292；#289/#290/#295；Campaign 成本 #135 | 服务端搜索分页的关系选择器；实际消费 Offer 值、金额和 Source 状态过滤 | 超过 200 个对象仍可选择；真实参数 → 跳转 → 回传 → 统计对账 |
| 3 报表与诊断 | #287/#288/#141/#192/#193/#194/#232/#297 余项/#298 | 明细、时间一致性、查询状态、窗口、分页导出及失败原因贯通 | 双 Campaign / 双窗口差分，超过 100 条历史，展示与导出范围一致 |
| 4 对象补全 | #293/#294/#296/#300/#52；先复用现有 RowsEditor / ZIP | 修剩余结构化编辑、Tracking 片段和预览交互 | 保存/重开/实际消费者；不能只比较字段名 |
| 5 原生能力与权限 | #303/#304、M5 明细与风险；#70/#67 | 域名编排、Bot 影子证据、多用户资源权限与维护 | 官方约束、最小权限、成本/延迟、403 矩阵、故障恢复 |

关系选择器与诊断可并行设计；结算修改先冻结金额来源和币种契约。用户时区在全局报表口径确定后实现，用户级覆盖随权限模型推进。Bot 先影子观察，正式自动阻断不能由本次 UI 修复推导。

## 5. 验证、评审与发布

1. 每条行为变更先运行有意义的失败用例，保存命令和退出码，再提交测试检查点。主代理串行管理 Git，子代理不切分支、不提交、不推送。
2. 单测验证纯契约，集成测试验证运行路径和存储，浏览器验证交互；接口 mock 的浏览器结果只证明前端行为。
3. 第一轮浏览器可在本地 offline 服务执行，必须覆盖访问的 API，避免测试请求误触远端。真实点击与回传的联调另记环境和版本。
4. 变更测试通过后运行仓库要求的 lint/typecheck/unit、构建与 bundle 门禁；覆盖率报告明确文件分母，不能把用例数量当百分比，也不能把 Node 覆盖率冒充浏览器覆盖率。
5. 非作者 `reviewer` 审查全部改动；A 另需 Worker/数据与出站请求安全审查。重点检查重复编码、签名覆盖、静默误回传、缓存陈旧和 fallback 参数归属。
6. 推送/PR 沿用 `local/preflight`、verify、drift、Preview E2E；正常合并和生产发布遵循仓库门禁。没有云端/生产验收时 Issue 保持开放，不宣称全面替代完成。
7. 首批计划复用既有配置与快照，不预设新增 schema。最终以实现 diff 为准；若需要迁移，遵循迁移技能与独立门禁。

回滚按独立 PR 恢复代码；A 回滚会恢复旧 Network 出站语义，因此回滚前要评估错误外发风险。不能把代码回退描述成撤回已发送 HTTP 请求。自动验证不删除远端业务或测试数据。

## 6. 完成定义

单项完成必须同时交代“改了什么、为何正确、哪些测试通过、哪些环境未验证”。整个替代目标仍沿用原计划的十条业务任务，不以 351 组截图、已建字段数或本地绿灯宣称 10/10 完成。首批执行证据追加到本方案或独立验收记录；后续批次由现有 Issue 继续承接。

## 7. 去重核实清单

以下 40 项按问题语义去重，不是 40 个新 Issue 或通过用例。代码锚点以开工 HEAD `d6d5afe` 为基准，后续修改可能移动行号，须同时按符号查找。当前工作树出现实现不等于已合并或生产通过。截图步骤用图库 step 前缀定位；代码事实与截图推断分别标记。Issue 编号是既有归属，不表示本轮已重新确认远端状态。

### 7.1 确认缺陷或明确剩余边界

| ID | 截图 step / 范围 | 核实结果与代码锚点 | 既有 Issue | 验收出口 |
| --- | --- | --- | --- | --- |
| V01 | Network / Offer 参数组 | 旧 `src/lib/postback-outbound.ts:166` 的 `buildPostbackRequests` 用 Network URL 作出站兜底并追加 Offer 参数，方向混淆；本轮 A | #301 | 仅 Network 时真实 postback/import 不建立外发任务，Campaign/Source 显式配置仍生效 |
| V02 | O03 / Network 参数组 | 旧 `src/lib/offer-config.ts:8` 的 Offer 投影没有 Network 参数，`src/routes/click.ts:1056` 与 `src/lib/independent-runtime.ts:256` Offer 跳转未消费；本轮 A | #301 | paired/legacy/independent/capacity fallback 使用实际 Offer 的 Network，宏/编码/query/fragment 与快照失效均覆盖 |
| V03 | M03 / TR08 | `web/src/components/DashboardChart.tsx:55` 归一化数据交给 `:115` 默认 Tooltip；展示比例冒充点击数；本轮 B | #297 | 保留曲线比例，hover 展示主/比较桶原值及相应单位 |
| V04 | 036 / 061 | `web/src/pages/EntityEditor.tsx:2487` 新 Flow 只有 Monitoring 开关，`:2682` 完整 `FlowMonitoringPanel` 仅保存后显示 | #172 | 新建时可配置任务并保存重开；与已有 Flow 运行任务等价 |
| V05 | 004 | Default 仍显示 Filters/Position；字段存在不证明其运行语义错误，须沿 Flow 选择链复核；入口 `EntityEditor.tsx` Flow Main | #104 / #299 | 明确 Default 可编辑项，保存与实际选路一致 |
| V06 | 015 / L16 | Flow Direct 为固定 302（`src/routes/click.ts:883`）；Landing Redirect 缺 URL/子类型字段（`web/src/lib/entities.ts` landings） | #108 / #294 | 按各对象分别验证 redirect URL、HTTP/JS/meta 等已批准类型；不将 Offer 已有类型重做 |
| V07 | 019 / 022 / 029 / 053 | Flow action 原始枚举及 Filters/Monitoring tab 缺计数；`EntityEditor.tsx` action 下拉、Flow tabs | #299 | 人类可读标签与真实任务/过滤器计数一致 |
| V08 | 063 / 065 / O03 / L05 / DM02 | 多对象关系仍为 ID；`web/src/lib/entities.ts:55,107` 的 network/default_offer/source/domain 定义 | #292 | 超过 200 个对象可服务端搜索分页，选中标签不丢失，错误和键盘可用 |
| V09 | O06 / O07 / O11 | Countries 仍为 JSON note-only；`EntityEditor.tsx:149` 的 ROW_FIELDS 已覆盖 Settings/Values，剩余是国家及布局，不是全重建 | #293 | Countries 结构化选择、保存/重开及实际消费契约明确 |
| V10 | O06 / O15a | 本地 `payout_auto` 不禁用静态金额；`EntityEditor.tsx` renderFields；O15a 参考图失效，动态语义待补证 | #291 | 有效参考 Off→On→Off，再验证焦点、保存回读与金额/币种保留 |
| V11 | Offer 结算组 | UI 字段存在不能证明结算消费；`src/routes/postback.ts` 金额解析与 `src/lib/offer-config.ts` 投影需闭环 | #290 | 明确 payout_type/auto/upsell 优先级，用真实回传对账 |
| V12 | O11 | Values 行可编辑，但 `{offer_name}` / `{offer_value:NAME}` 运行宏仍是缺口；`src/lib/offer-config.ts` 与 `src/routes/click.ts` 宏链 | #289 | 值保存→快照→跳转消费，未知宏、转义及编码有测试 |
| V13 | S09 | Source S2S 缺状态范围选择；`EntityEditor.tsx` Source S2S editor | #295 | 保存允许状态并在真实出站调度中消费，其他状态不发送 |
| V14 | ST16–ST25 | Conversion types 已有状态/统计选项；Tracking Postback/Pixel/Script 片段与 sendPostback 消费仍缺；`ConversionTypes.tsx:173,219,237` | #296 / #145 | 片段产生真实可用回传，sendPostback 状态开关影响调度 |
| V15 | M08–M12 | Dashboard 现有 KPI 显隐不足以替代 Top Blocks 实体/列选择；`web/src/pages/Dashboard.tsx` Preferences | #297 余项 | Apply/Cancel、刷新和重开均保持预期，数据范围一致 |
| V16 | TR02a / CV04 | 日期预设及用户时区不完整；`web/src/lib/report.ts` 日期范围工具 | #232 | 各页统一预设/时区，跨日、夏令时和周起始契约一致 |
| V17 | CL21 / CV07 | 参考有详情弹层，本地 ClickLog/ConversionLog `<tr>` 无详情入口；`web/src/pages/ClickLog.tsx`、`ConversionLog.tsx` | #287 | 打开实际行详情，区分无数据/未采集/不可用，返回不丢查询 |
| V18 | Clicks / Conversions 日期组 | `web/src/lib/report.ts` 的 `fmtDateTime` 字符串切片与 `web/src/lib/log-columns.ts` 的 `logDatePart` 浏览器解析不一致 | #288 | UTC/上海/洛杉矶、午夜和偏移输入下完整时间与部件一致 |
| V19 | Dashboard / Trends / Create report | `Dashboard.tsx:120` URL 仅日期/比较；`Trends.tsx:116` 仅日期；`CreateReport.tsx:247` 仅部分预填 | #141 | Campaign、segment、filters 等查询状态刷新/分享/后退恢复 |
| V20 | Trends UC(global) | `Trends.tsx:50` 标签为 global；`click.ts:411` UNIQUE_DO 按 Campaign，`src/lib/report.ts:225` 聚合该值 | #141 | 采用真实跨 Campaign 去重或明确 campaign 口径，双 Campaign 差分证明 |
| V21 | MN09 / MN11 / Exported reports | 维护加载/搜索历史和导出记录超过 100 条可达性有界；`maintenance/Logs.tsx:236` 明示上限，ExportedReports 查询链 | #193 / #194 | >100 条跨页检索、下载范围及 UI 覆盖范围明确 |
| V22 | MN09 / MN11 | 现有日志并非逐步选路 trace；`src/lib/request-log.ts`、`postback-log.ts` 需与实际分支关联；截图 Loading 不单独作证 | #298 | 失败点击及回传展示实际管线原因，不能用虚构步骤填充 |
| V23 | Settings 隐私组 | `click.ts:489,686,796` 已门控 visitor cookie；但 `:753,858,908,945,1034` 的 ct 仍无条件写入 | #145 | 明确 trackingCookies 全响应语义，覆盖 Direct/Action/LP/Offer/CTA Set-Cookie |
| V24 | US02–US04 | Users 单管理员；Account/Access 资源矩阵缺；`web/src/pages/Users.tsx` 与服务端鉴权 | #70 / #232 | 服务端资源授权及角色 403 矩阵，偏好独立持久化 |
| V25 | MN07 / 对象帮助组 | 国家代码显示与帮助占位链接仍是体验余项；Geo profiles 页面与对象 onboarding | #300 / #52 | 显示国家名称且原代码不丢，帮助链接有真实落点 |

### 7.2 撤回整项缺失判断，保留部分验收

| ID | 截图 step / 范围 | 核实结果与代码锚点 | 既有 Issue | 验收出口 |
| --- | --- | --- | --- | --- |
| V26 | O07 / O11 | 撤回“Settings/Values 全是 JSON”；`EntityEditor.tsx:149,1620,1637` 的 ROW_FIELDS→RowsEditor 已存在 | #293 | 只补国家/布局及已识别边界，行编辑保存重开复用现有组件 |
| V27 | L03 / L06 | 撤回“无 ZIP/Folder/预览”；`EntityEditor.tsx:659` LandingZipPanel，`:2736` 保存后挂载；ZIP 保存在 KV，不解包 | #294 | 新建/保存后入口清楚；明确 ZIP 是否可部署，不能把上传成功当站点运行 |
| V28 | ST16–ST25 | 撤回“Next statuses 未实现”；`ConversionTypes.tsx:219` 已编辑，`src/lib/settings.ts:246` 校验，`conversions.ts:353` 拒绝非法转移 | #296 / #145 | 允许/拒绝转移真实回传测试；不重建状态机 |
| V29 | Settings / Conversion types | 撤回“include flags 仅保存”；`src/lib/report.ts:172` SQL 条件及 `report-metrics.ts` 已消费，`ConversionTypes.tsx:237` 注释过时 | #145 / #296 | 修正文案，用同窗口 flag 差分检验统计；sendPostback 单独追踪 |
| V30 | Create report 筛选组 | 撤回“操作符/搜索全缺”；`FilterDialog.tsx:46,56,230` 已搜索分页和操作符 | #141 | 保留 URL/UC 等真实余项，复用已有筛选器及 e2e/filter-builder 用例 |
| V31 | MN Logs | 撤回“无 System / Level”；`maintenance/Logs.tsx:38,315` 已有 tab 与列 | #193 / #298 | 只验收分页、摘要及 trace，不另加重复页面 |
| V32 | 059 / 061 | 撤回“After Click、Monitoring webhook 全无”；Schema 已有 Before/After；`src/lib/monitoring.ts:140,192` 有 URL/Offer 与 webhook，AV unavailable | #104 / #172 | 补新建模式、目标矩阵和 provider 边界，既有动作回归 |
| V33 | Offer redirect / 时区组 | 撤回“Offer 全 302、UTC 校验不支持”；`click-response.ts:27` 已 301/302/meta/js；`src/lib/entities.ts:184` Intl 时区校验 | #108 / #228 | 聚焦 Landing/Direct 与剩余浏览器、嵌套 IANA/复制验收 |
| V34 | 发布 / 域名 / Bot（图库非运行证据） | #280 已统一 deploy.yml；#303 原生域名与 #304 request.cf 影子/PX7 LITE 已定方向，均不是“永久不做/等待首次批准” | #280 / #303 / #304 | 门禁负向/生产验收与原生能力实现分别留证，不把计划当上线 |

### 7.3 证据不足、历史替代或参考端阻断

| ID | 截图 step / 范围 | 处置与代码/证据锚点 | 既有 Issue | 补证出口 |
| --- | --- | --- | --- | --- |
| V35 | O15a | 参考图为空 Offer 列表及 Internal error，不是 auto payout 表单；不据此确定交互 | #291 | 重新打开有效 Offer 自动结算状态并录制切换 |
| V36 | 017 / 033 / 038 / L16 | 部分 local-main 是错误页/不同 Flow；L16 虽同视口但输入与滚动不同，不算同状态像素基线 | #104 / #294 | 同对象、同草稿、同滚动与同数据后重拍 |
| V37 | M00 / 独立 12:00 文本 | chunk 失败截图有现象无 Network 根因；时钟文本来源未证实；不直接安排时钟删除 | #205 / #299 待核 | 保存请求/console 与真实 DOM，证明可复现来源 |
| V38 | 020-cancel / 056-cancel | OLD_BASELINE_ONLY 已由 056 覆盖；见 `OLD_BASELINE_ONLY-020-cancel-disposition.md` | #233 | 保留历史，不补做重复功能或凑配对 |
| V39 | S23-source-demo-dismiss | MISSING_PAIR 为参考端 demo 特有弹窗；见 `MISSING_PAIR-exemption-S23.md` | #233 | 沿书面豁免，不向本地加入假限制 |
| V40 | 全部 351 对 / M0/M5 | `PAIRED_CAPTURE_ONLY` 不能证明保存/运行；M0/M5 无截图；HTML checkpoint 与旧 module-coverage.json 不同 | #233 / 各模块 | 保存/回读/真实点击回传及平台门禁独立留证，不能以配对率宣称业务完成 |

本轮文档核实不关闭上述工作项。提交与部署前仍以代码评审、有效测试和对应环境的实际证据决定状态。

## 8. 执行记录与多代理分派（2026-11-15）

用户批准的执行形态：剩余未对齐事项与 GitHub Issue 对齐分类后，子代理按不相交写作用域并行修复，主代理（lead）串行管理 Git 与集成门禁，QA 代理只读验证审查。子代理不切分支、不提交、不推送。

### 8.1 波次 1（已收口 2026-11-15）

| 流 | Issue | 内容 | 代理 | 状态 |
| --- | --- | --- | --- | --- |
| A | #301 | Network 回调方向错位 + Offer 参数拼入 Offer URL | lead | 已提交 07d1eae |
| B | #297 | Dashboard 图表 tooltip 展示原始业务值 | lead | 已提交 f58ecb5 |
| C | #288 | fmtDateTime/logDatePart 统一严格 UTC 解析 + CSV CRLF | sub-288 起草 + lead 收尾 | 已提交 7fed00a；单测 19/19、e2e 3 时区 3/3 绿 |
| D | #295 | Source S2S postback Send only statuses（迁移 0047） | sub-295 | 已提交 6c71797；定向 119/119、全量 3054/3054 绿 |
| E | 批次1 验收 | #301/#297 按 §3/§5.5 七项审查 | qa-batch1 | 完成：无 P1，可推送质量 |

QA findings 处置（无 P1/P2 阻断项）：
- P3 独立池覆盖：QA 检索遗漏，d83e6a9 已含 dual-stage + capacity fallback + 归档清除用例（53/53 绿），已满足。
- P3 重复键 last-wins：lead 补充 network-offer-parameters.test.ts 显式断言（6c71797 内）。
- P3 同名遮蔽未文档化：保留为后续项（管理员双侧配置的优先级语义，签名键不受影响）。
- P2 缓存陈旧窗口（>10 Offer 的网络参数变更收敛 ≈ ⌈N/10⌉×11 分钟，自愈有界）：当前规模放行，sweep 全覆盖列为后续优化。

批次 1 执行证据：
- 修复了 offer-capacity-d1.test.ts 夹具缺 networks 表的问题（07d1eae 内）。
- 提交前验证：typecheck 通过；eslint 0 error（30 条存量警告）；prettier 已格式化；定向测试 5 文件 36 用例全绿（network-offer-parameters 10、chart-tooltip 5、network-offer-runtime 2、offer-capacity-d1 7、postback.integration 其余）。
- 全量单测基线：3041 用例中除 #288 红检查点 17 例外全部通过。
- #288 收尾决策：CSV 记录分隔符统一 CRLF（RFC 4180——单元格内可含转义换行，LF 分隔会产生记录边界歧义；与已提交红测试规格一致），clicks/conversions 两处 join 及旧断言同步更新。子代理交接产物：strict-timestamp.ts（sub-288 起草）、#295 红测试（sub-295 起草，语义论证含非法值=全发）。

### 8.2 后续波次候选（按 §4 次序，待波次 1 集成后放出）

| 波次 | Issue | 触发条件 |
| --- | --- | --- |
| 2a | #287 Click/Conversion 行详情弹层（V17） | 波次 1 集成完成 |
| 2b | #293 Offer Settings 分组与 Values 重复键（V09/V26） | 波次 1 集成完成（与 2a 写域不交） |
| 2c | #289/#290 Offer Values 宏与结算消费 | 需先冻结金额来源与币种契约（§4），未决前不并行 |
| 3 | #141/#193/#194/#232/#298 报表与诊断 | 排队 |
| 4+ | #303/#304/#70/#67 原生能力与权限 | 排队，沿各自方案 |

