# 证据图库实施方案（2026-11-13）

本方案把 `.gstack/campaign-audit-20261111-live/evidence-gallery.html` 转成有依赖、代码归属和验收条件的实施批次，沿用 [模块交付契约](module-delivery-plan.md) 与 #233。Issue 是工作项状态的唯一事实源；本文记录本次判断和执行范围，不维护另一份实时看板。

用户于 2026-11-13 授权继续核实并修复。首批为 #301 联盟方向与 Offer 参数、#297 图表 tooltip 原始值；续批为 #292 关系选择器、#289 Offer Landing 变量和 #290 的回传金额输入修复。各批本地证据另记，不代表云端完成。历史证据保持原样，新验证另存，不能用新结果覆盖旧失败。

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
| V14 | ST16–ST25 | Conversion types状态/统计已实现；§11补sendPostback的Source消费者；Tracking Postback/Pixel/Script片段仍缺 | #296 / #145 | Source开关已有本地调度证据；片段与远端验收保留 |
| V15 | M08–M12 | Dashboard 现有 KPI 显隐不足以替代 Top Blocks 实体/列选择；`web/src/pages/Dashboard.tsx` Preferences | #297 余项 | Apply/Cancel、刷新和重开均保持预期，数据范围一致 |
| V16 | TR02a / CV04 | 日期预设及用户时区不完整；`web/src/lib/report.ts` 日期范围工具 | #232 | 各页统一预设/时区，跨日、夏令时和周起始契约一致 |
| V17 | CL21 / CV07 | 参考有详情弹层，本地 ClickLog/ConversionLog `<tr>` 无详情入口；`web/src/pages/ClickLog.tsx`、`ConversionLog.tsx` | #287 | 打开实际行详情，区分无数据/未采集/不可用，返回不丢查询 |
| V18 | Clicks / Conversions 日期组 | `web/src/lib/report.ts` 的 `fmtDateTime` 字符串切片与 `web/src/lib/log-columns.ts` 的 `logDatePart` 浏览器解析不一致 | #288 | UTC/上海/洛杉矶、午夜和偏移输入下完整时间与部件一致 |
| V19 | Dashboard / Trends / Create report | `Dashboard.tsx:120` URL 仅日期/比较；`Trends.tsx:116` 仅日期；`CreateReport.tsx:247` 仅部分预填 | #141 | Campaign、segment、filters 等查询状态刷新/分享/后退恢复 |
| V20 | Trends UC(global) | `Trends.tsx:50` 标签为 global；`click.ts:411` UNIQUE_DO 按 Campaign，`src/lib/report.ts:225` 聚合该值 | #141 | 采用真实跨 Campaign 去重或明确 campaign 口径，双 Campaign 差分证明 |
| V21 | MN09 / MN11 / Exported reports | §11补维护日志和导出历史分页、稳定窗口及失败重试，保留当前页搜索/摘要标识 | #193 / #194 | >100条本地跨页及CSV字节一致性已验证；远端验收待执行 |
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

## 8. 首批实现与本地验证记录

实现位于隔离分支 `codex/gallery-fixes-isolated-20261113`，代码检查点为 `59b6d5d`。原工作目录另有日志时间和 Offer 自动金额的未完成修改，本批没有清理或提交那些改动。既有 PR #308 仍开放，后续 PR 整理须按第 2 节隔离无关祖先提交。

### 8.1 已实现行为及剩余边界

- V01/V02：Network 回调参考不再触发外发；历史 Network outbox 被拦截并保留失败记录；实际 Offer URL 消费所属 Network 参数。legacy/paired、独立池、CTA 和容量替代均覆盖。
- 签名兼容支持 `{subid:_}` / `{click_id:_}` 的可逆分隔符传输，保留完整验签、密钥轮换与 TTL；Campaign 自定义签名参数不可被 Network 覆盖，超长展开整行跳过。完整边界见 [Network / Offer 运行契约](parity/network-offer-contract.md)。
- Network 编辑即时尝试发布前 10 个关联 Offer，剩余由既有有界扫描修复。这里是快照最终一致性，不能写成全部关联 Offer 即时同步。未知宏仍保留字面值，真实联盟账户未验收。
- V03：图表曲线继续归一化，tooltip 展示当前和比较窗口的原始指标。Cost 四位小数、Revenue/Profit 两位、ROI/CR 百分比；空桶为零，缺少比较桶为 `—`，保留采样产生的小数计数。修复 CR 文字透明及长 tooltip 被表头遮挡。
- #297 Top Blocks、#288 日志时区、#291 自动金额等不属于本批已完成范围。

### 8.2 RED → GREEN 与独立审查

| 阶段 | 环境与结果 | 解释 |
| --- | --- | --- |
| Network 首轮 RED | 274 项中 9 个目标失败，exit 1；测试检查点 `d83e6a9` / `dcd23cc` | 复现旧回调方向、参数未进入 Offer URL 和历史任务外发 |
| Network 第二轮 RED | 152 项中 7 个目标失败，exit 1；检查点 `8d6cf06` | 复现下划线宏与签名字段冲突；随后另补超长 token 不可截断边界 |
| Network 第二轮 GREEN | 153/153，exit 0 | 宏、归因、实际 Offer、状态及快照修复 |
| 扩展容量回归修正 | 初次 465 项中 4 项缺 `networks` 表；补本地 workerd 测试夹具后 7/7，exit 0 | 夹具需要与已存在的 Network schema 一致；不是新增生产迁移 |
| 最终后端扩展回归 | 25 个测试文件实例、465/465，exit 0，22.40s | Node + SQLite + 本地 workerd/D1；命令见下 |
| 图表/URL 覆盖回归 | 14/14，exit 0；其中图表 7 项 | 原值、金额、比较、空桶、不可用及 URL 保护 |
| 浏览器 | 独立 offline `127.0.0.1:8809`，33/33，exit 0，37.9s，禁重试 | 图表、Dashboard 最近点击、对象表单、Offer 容量；API mock，只证明前端行为 |
| 构建与体积 | `npm run build` / `npm run check:bundle`，均 exit 0 | 主包 gzip 123.48 KiB，小于门禁 128 KiB |
| 生产依赖审计 | `npm audit --omit=dev --audit-level=high`，exit 0，0 vulnerabilities | 本批没有更改 manifest/lock；仅临时安装匹配版本覆盖率工具 |

浏览器最初访问 `8799` 得到 31/33；进程命令行证实该端口属于原工作目录的旧服务，因此不将该次结果作为隔离分支的通过或失败证据。独立服务使用 `--strictPort`，重新跑同一组用例全部通过。保留这一说明，避免混用两个工作目录的截图与测试结果。

非作者 reviewer 独立复跑图表 7/7 并检查代码及清单，未发现阻断；Cloudflare reviewer 检查回调方向、ct3、容量/CTA 调用链、参数合并、快照与 D1 夹具，也未发现阻断。最终文档按审查意见明确签名分隔符为零基索引 22。

### 8.3 覆盖率分母

| 范围 | Statements | Lines | Branches | Functions |
| --- | --- | --- | --- | --- |
| 11 个后端运行文件 | 998/1068，93.44% | 891/930，95.80% | 1077/1208，89.15% | 172/175，98.28% |
| 图表 helper、DashboardChart、URL builder 共 3 文件 | 68/68，100% | 59/59，100% | 77/79，97.46% | 19/19，100% |

原始 JSON 在本地 `.gstack/gallery-fixes-20261113/network-coverage-expanded/coverage-summary.json` 与 `chart-and-url-coverage/coverage-summary.json`。这是所列文件的 Node V8 覆盖率，不是全仓覆盖率，也不是浏览器覆盖率。

### 8.4 重放命令与交付门禁

以下从隔离工作树根目录运行。后端覆盖命令的结果为上表 465/465：

```powershell
$backendSuites = @(
  'src/lib/ct3.test.ts', 'src/lib/click-url.test.ts', 'src/lib/network-offer-parameters.test.ts',
  'src/lib/postback-outbound.test.ts', 'src/lib/postback-outbox.test.ts', 'src/lib/import-conversions.test.ts',
  'src/lib/independent-runtime.test.ts', 'src/lib/runtime-snapshot-repair.test.ts',
  'src/lib/runtime-snapshot-reconciliation.test.ts', 'src/routes/admin.test.ts',
  'src/routes/network-offer-runtime.test.ts', 'src/routes/click.test.ts',
  'src/routes/postback.integration.test.ts', 'src/routes/postback.test.ts',
  'src/lib/offer-config.test.ts', 'src/lib/offer-capacity.test.ts', 'src/lib/offer-capacity-d1.test.ts',
  'src/routes/click-execution.test.ts', 'src/routes/click-filters.test.ts', 'src/routes/click-integrated.test.ts',
  'src/routes/click-visitor.test.ts', 'src/routes/click-transfer.test.ts', 'src/routes/click-transfer-accounting.test.ts'
)
$coveredFiles = @(
  'src/lib/ct3.ts', 'src/lib/click-url.ts', 'src/lib/network-offer-parameters.ts',
  'src/lib/offer-config.ts', 'src/lib/offer-capacity.ts', 'src/lib/postback-outbound.ts',
  'src/lib/postback-outbox.ts', 'src/lib/independent-runtime.ts', 'src/routes/click.ts',
  'src/routes/postback.ts', 'src/lib/import-conversions.ts'
)
$coverageFlags = $coveredFiles | ForEach-Object { "--coverage.include=$_" }
npm exec vitest -- run @backendSuites --coverage @coverageFlags --coverage.reporter=text --coverage.reporter=json-summary --coverage.reportsDirectory=.gstack/gallery-fixes-20261113/network-coverage-expanded

npm exec vitest -- run web/src/lib/chart-tooltip.test.ts src/lib/click-url.test.ts --coverage --coverage.include=web/src/lib/chart-tooltip.ts --coverage.include=web/src/components/DashboardChart.tsx --coverage.include=src/lib/click-url.ts --coverage.reporter=text --coverage.reporter=json-summary --coverage.reportsDirectory=.gstack/gallery-fixes-20261113/chart-and-url-coverage

# 先在另一终端启动此隔离工作树的服务。
node node_modules/vite/bin/vite.js dev --mode offline --host 127.0.0.1 --port 8809 --strictPort

$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8809'
npm exec playwright -- test e2e/chart-tooltip.spec.ts e2e/dashboard-recent-fields.spec.ts e2e/object-fields.spec.ts e2e/offer-capacity.spec.ts --reporter=line --retries=0

npm run build
npm run check:bundle

# 在最终提交且工作树干净后生成本地确切 HEAD 收据。
# 该命令包含 lint、typecheck、全量 unit、ops 脚本自检及 Codex 策略检查。
node ops/scripts/dev/preflight-push.mjs
```

最终 HEAD、tree 和上述本地门禁结果读取 `git rev-parse --git-path local-preflight.json` 指向的收据；文档本身不能替代收据。本次记录不包含推送后的 `local/preflight` status、远端 D1 drift、完整 Preview E2E 或生产发布证据，因此不关闭 #301/#297，也不把本批本地通过标为生产上线。

## 9. 续批：关系选择、Offer 变量与金额输入

续批沿用同一隔离工作树和现有 Issue；原工作目录内另一个任务的日志时间与 Offer 自动金额改动保持原状。后端和前端按文件归属并行，所有 Git 检查点均在写入冻结后串行完成。

### 9.1 回传金额输入（#290 前置，V11）

复现结果：GET/表单忽略规范 `payout`、`cost`、`currency`，可能把 `revenue` 别名当 payout、成本写成 0、币种写成 USD；同一转化改用另一传输方式重放会改变金额。这是接口读取缺陷，与 Offer 结算策略尚未消费是两个问题。

修复复用已有 `field` 优先级，将三字段接入 JSON/规范 query/配置别名的统一路径。显式零优先；空/null JSON 可回退，非空非法值仍拒绝。现行接口说明已更新到 [API 规划 §1.1](api-plan.md#11-已上线公网端点锁定契约)，并标记被替代的历史占位响应与 `DO NOTHING` 规划。

| 证据 | 本地结果 |
| --- | --- |
| RED `74e174e` | `postback-money-input.test.ts` 19 项：16 个目标失败、3 通过，exit 1 |
| GREEN `41c7e64` | 新增文件 22/22；Postback / integration / import 回归 5 个文件实例、92/92，exit 0 |
| 独立审查 | 非作者 Cloudflare reviewer 复跑新增文件 22/22，exit 0；未发现阻断 |
| `postback.ts` Node V8 覆盖 | Statements 104/109（95.41%）；Lines 98/102（96.07%）；Branches 112/124（90.32%）；Functions 9/10（90%） |

重放命令（隔离工作树）：

```powershell
npm exec vitest -- run src/routes/postback-money-input.test.ts src/routes/postback.test.ts src/routes/postback.integration.test.ts src/lib/import-conversions.test.ts --coverage --coverage.include=src/routes/postback.ts --coverage.reporter=text --coverage.reporter=json-summary --coverage.reportsDirectory=.gstack/gallery-remaining-20261113/postback-coverage
```

当前 `revenue`、`payout` 分开存储，金额非负，currency 只是经格式验证的标签。本次不修改 `payout_type` / `payout_auto` / `payout_upsell`，不增加换汇、不把 payout 自动当 revenue、不用当前 Offer 策略覆盖历史导入。#290 后续仍需明确金额来源优先级、CPA/CPC 触发时机、缺失金额及币种/追加转化政策，并验证报表对账；此项不关闭。

### 9.2 关系选择器（#292，V08）

GREEN 检查点 `54209b5`，RED `e5ed85a`（8 个字段单测失败、12 个浏览器旅程失败）。八个裸 ID 字段与 Flow 既有关系字段已统一使用 `RelationSelect`：

- 每页 50 条、输入防抖后服务端 `q` 搜索、显式 Load more；删去 Offer/Landing/目标 Campaign 的全目录预加载。Campaign 内已有 Flow 管理列表仍沿用其原有加载逻辑，不混称为全部列表都已改造。
- 已选对象通过详情接口取名；不在当前页时保留为选项，详情失败保留 ID 并给出重试。沿用 `entities` / `entity` 缓存失效，保存和 SPA 重开可读取重命名后的名称。
- Group 按既有 name 存储，其余关系保存 ID；可内联创建 Group/Source/Domain，失败、取消和 pending 状态保留父草稿。子窗口复用现有 Modal 焦点管理。
- 轮换行、独立池和 Target Campaign 同步迁移；保留 paired Landing 的 Campaign 范围、独立池全局范围、active transfer 目标和自排除、权重与位置语义。
- 方向键、Enter、Escape、Tab、可见选项滚动、加载/空态/搜索和后续页失败都纳入浏览器验证。

本地浏览器使用独立 offline `127.0.0.1:8809`、`--retries=0`。新关系测试的所有 `/api/**` 请求均被 mock，未匹配请求直接失败，不进入远端。初轮相关 94 项为 91 通过、3 失败；两项旧 parity fixture 缺少新增详情请求、另一项键盘滚动触发鼠标高亮，均已修复。随后新关系 14 项及 parity 用户旅程 10 项共 **24/24** 通过；非作者独立复测关系 **14/14**、exit 0。

此前“父 Modal 会夺取内联创建焦点、Escape 误关父层”的静态假设被实际浏览器复现推翻：EntityEditor 使用自己的容器。该判断撤回，不计为已修缺陷；新增层级机制的验收依据是实际 Tab 焦点限制、关闭子窗口和保留父草稿。

截图为本地 mock UI 证据，可查看 [搜索第 300 项](../.gstack/gallery-remaining-20261113/relation-search-300.png)、[分页](../.gstack/gallery-remaining-20261113/relation-pagination.png)、[内联创建](../.gstack/gallery-remaining-20261113/relation-inline-create.png)。它们不代替真实后端联调或 Keitaro 双端保存验收。

Chromium 原生 V8 覆盖另通过临时 wrapper 重放同一组 14 项测试，依据 Vite inline sourcemap 归回 `RelationSelect.tsx`，并逐字节核对 sourcesContent 与当前源码。未过滤代码：Statements **128/132（96.96%）**、Branches **141/152（92.76%）**、Functions **40/40（100%）**、Lines **117/120（97.50%）**。这是该单组件的浏览器覆盖率，不是全前端覆盖率；报告与源码 SHA 在 `.gstack/gallery-remaining-20261113/relation-browser-coverage/`。

```powershell
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8809'
npm exec playwright -- test e2e/relation-select.spec.ts e2e/campaign-catalog.spec.ts e2e/object-fields.spec.ts e2e/object-line.spec.ts e2e/flow-drafts.spec.ts e2e/parity/user-tasks.spec.ts --retries=0 --workers=4
```

### 9.3 Offer 名称与 Values 渲染（#289，V12）

GREEN 检查点 `108446c`，初始 RED `4af61e0`（95 项中的 12 个目标失败）。Offer CRUD/repair 快照及容量结果现在携带有界名称/Values；Before Click 与旧 paired/KV Landing 使用实际选择、包括容量替代后的 Offer，复用已有读取，不增加逐点击元数据查询。

| 契约 | 当前实现 |
| --- | --- |
| 宏 | `{offer_name}`、`{offer_value:NAME}`；宏拼写不区分大小写，Values key 精确区分大小写并保留存储拼写 |
| 空值/重复/未知 | 合法空字符串可展开为空；同名取最后有效行；未知 key 保持字面宏，不读取对象原型属性 |
| 点击阶段 | Before/paired 使用实际 Offer；After Click 尚未选 Offer 时保持字面宏 |
| HTML 上下文 | 普通正文及 `title` / `alt` / `aria-label`；script/style/rawtext、SVG/MathML 子树、URL/event/CSS 属性不展开 metadata |
| CTA | 独立 handler 保持旧精确 `a[href="{offer}"]` 行为，含 foreignObject 内的已有 CTA；旧 paired Landing 的历史链接保持原行为 |
| 更新 | D1 名称/Values 更新、清空及 KV 发布失败后的有界 repair 均覆盖，旧字段不得残留 |

安全审查在实现阶段抓到并修复两类渲染问题：原文本裸 `<` 与变量拼接成标签、自闭合 SVG/MathML 的 end-tag 异常。随后独立审查发现 namespace 屏蔽误伤旧 CTA，补 RED `3cc865d` 后将 CTA 与 metadata handler 分离。安全回归检查点为 `fb54b32`；测试保留二次解析后的元素/属性检查，不仅比较字符串。

本地聚焦业务回归 **137/137**；最终真实 workerd 渲染和完整 paired click route **19/19**，包括替代 Offer、名称更新/清空、Cookie、Server-Timing 和点击归因。非作者独立复跑元数据/容量/repair **120/120** 和 workerd **19/19**，均 exit 0、无剩余阻断。原 1000 次加权采样曾在并行负载下超时，随后原样单独重跑通过，未减少样本或放宽阈值。

四个后端库的 Node V8 覆盖聚焦测试 **127/127**：Statements **94.82%**、Branches **94%**、Functions **100%**、Lines **97.3%**；新增 metadata helper 四项均 **100%**。HTMLRewriter 和 paired route 是实际 workerd 验证，不将它们混计为 Node 覆盖率或远程生产验收。

```powershell
npm exec vitest -- run --project=unit src/lib/landing-cta.test.ts src/routes/click-offer-values-workerd.test.ts --maxWorkers=1 --testTimeout=20000
npm exec vitest -- run --project=unit src/lib/offer-landing-metadata.test.ts src/lib/offer-config.test.ts src/lib/offer-capacity.test.ts src/lib/independent-runtime.test.ts src/lib/runtime-snapshot-reconciliation.test.ts src/lib/runtime-snapshot-repair.test.ts --maxWorkers=1 --testTimeout=20000
```

### 9.4 构建门禁与交付边界

新增共享 chunk 恰好也名为 `index-*.js`，暴露旧包体脚本用文件名前缀猜入口的缺陷。`99969ad` 改为读取构建 HTML 中唯一真实 module 入口，完整解析属性名与引号内容；缺失、多个、外部、越界路径或不存在的入口失败关闭。RED `a67ebca` 记录 8 个目标失败；审查补充的伪属性误匹配 RED `4a7f9cc` 记录 3 个失败；最终 **12/12**，独立发布门禁审查通过。

门禁仍是 gzip level 9、字节数除以 1024、**≤128 KiB**，没有提高阈值。当前入口实测 **123.50 KiB**；Vite 控制台的十进制 gzip 数值不能直接与 KiB 门禁混用。

最终完整本地门禁仍以干净 HEAD 的 `local-preflight.json` 收据为准。远程真实点击/回读、完整 Preview E2E、合并与生产发布未被上述本地测试替代；#289/#292/#290 不在此文档中关闭。#295 的续批本地实现见第 10 节；#290 完整结算、#287 明细、#288 时区与其它清单余项继续按第 4 节推进。

## 10. 续批：Source、国家契约与同类排查

本批响应“继续修余下差异，并排查类似页面、接口、技术栈”。沿用隔离工作树，不改原 D 盘其他聊天负责的日期/Offer 自动金额代码。修复对照图库 V09/V13/V25，并沿共享缓存、国家数据、普通/批量回传及历史重试路径检查消费者，避免只补表单字段。

### 10.1 已实现的契约

| 范围 | 根因与修复 | 保留的边界 |
| --- | --- | --- |
| Source 状态范围 #295 | 增加 `s2s_statuses`、可选状态 UI、API 白名单和 0047 可空列；普通回传与导入共用入队前过滤 | NULL/空数组继续全部发送；非法显式范围不发送；Campaign 优先；自定义 Conversion Type 政策仍归 #296 |
| Source 生命周期 | 字段已有但未列入 Source 表单，补 `status` 保存回读入口 | 不由这次 UI 补全新增 paused 对回传的运行含义 |
| 历史队列目的地 | 旧 outbox 绕过构建期校验，最终 fetch 前补同一目标安全规则；拒绝任务终态失败，不发请求/自动重试 | 不重写历史 URL，不将旧任务发送到后来编辑的新 Source；redirect 继续 manual |
| 合法长 GET | 独立审查发现 sender 误用 2048 模板长度；拆成模板校验与最终目的地校验 | 保留模板原上限和 IP/协议/主机/端口/凭据规则，允许追加参数后的合法长 URL |
| Geo 国家组 #300 | 共享代码/名称目录，Settings GET/PUT 与 runtime 共用规范化；UI 名称显示、代码保存 | 未知历史值保留并标记，不猜测或删除；Geo schema 原 300 值上限未改 |
| Flow 国家组插入 | Geo 允许 300 值而 Flow 单条件最多 50；未知国家或合并超限时整组拒绝并说明，原条件不变 | 不截断组，不提高现有 Flow 上限 |
| Offer Countries #293 | 用共享搜索多选器替代常规 JSON 输入；提供移除、清空和保存重开 | 仍是 note-only；未编辑的 NULL/原文不变，损坏历史 JSON 显式修复；原 100 值 API 上限不变 |
| 共享筛选缓存 #209 | FilterDialog 使用独立 `filter-options` 前缀，漏掉实体保存失效；迁入 `entities/<type>/table-filter-options` | 与 RelationSelect/ObjectList 键结构不冲突；不再靠等待 30 秒过期或刷新整页 |

接口契约同步到 [API 规划](api-plan.md)，并纠正 Settings parity card 中“无出站发送器”的过时描述。独立发布审查还发现 D1 技能误称本地 preflight 自动连接远端迁移检查，已改为明确的本地收据与独立远端检查边界。

### 10.2 失败、修复和独立验证

| 证据 | 结果与出处 |
| --- | --- |
| 缓存 RED `e9da034` | 4 个浏览器目标失败：Offer/Source/Network 改名及新建 Source 后筛选器目录陈旧 |
| Source RED `764c7e3` | 34 个目标失败；API/普通回传/导入/编辑器覆盖 |
| 国家契约 RED `7b350fc` | 6 个目标失败；Settings/runtime 国家名未转成可匹配国家码 |
| 历史投递 RED `ccf006f` | 13 项中的 12 项失败，私网等历史目标实际到达 fetch |
| Offer RED `026ce11` | 3 个浏览器旅程失败：结构化选择、损坏原文修复、NULL 保留 |
| 长 URL RED `97db088` | 28 项中 1 项失败：合法配置生成 2131 字符 URL，却零 fetch |
| Source/投递 GREEN | 10 个文件实例 **136/136**、exit 0；`long-postback-green.log` |
| 独立 Worker/安全复跑 | 6 文件 **99/99**、exit 0；长 URL P2 关闭，未发现其他阻断 |
| 国家后端/Flow 回归 | **93/93**、exit 0；含真实内存 SQLite Settings HTTP/runtime 和 US/DE/FR 过滤匹配 |
| Source 浏览器 | **4/4**、exit 0、无重试；`source-status-browser-green.log` |
| 缓存/既有筛选器浏览器 | **16/16**、exit 0、无重试；`../gallery-remaining-20261113/filter-cache-green-final.log` |
| Country + Offer 浏览器 | **8/8**、exit 0、无重试；`country-browser-coverage/`；六张截图均实际打开检查 |

以上本批证据默认位于 `.gstack/gallery-analogy-20261113/`。浏览器使用独立 offline `127.0.0.1:8809`，新增旅程拦截全部 `/api/**` 并拒绝未匹配请求；这些结果证明本地 UI，不是生产 API 验收。失败用例保留原日志，未用 GREEN 覆盖 RED。

覆盖率分母分别记录，不汇总为全仓百分比：

- 四个后端文件（Source scope、URL policy、outbound、outbox）Node V8：语句 **188/205（91.70%）**、分支 **249/285（87.36%）**、函数 **29/30（96.66%）**、行 **164/171（95.90%）**；各文件各指标均 ≥80%。
- 国家 helper：语句/函数/行 **100%**，分支 **16/20（80%）**。
- CountrySelect Chromium V8：语句 **22/22**、分支 **12/12**、函数 **10/10**、行 **20/20**；CountryJsonField：**12/12、8/8、4/4、10/10**。均逐 entry 核对 sourcemap 与源码、记录 SHA，无忽略过滤。
- SourcePostbackStatuses Chromium V8：语句/行 **9/10（90%）**、分支/函数 **5/6（83.33%）**。

截图：[Geo 选择](../.gstack/gallery-analogy-20261113/country-selection.png)、[国家名称列表](../.gstack/gallery-analogy-20261113/geo-profile-country-names.png)、[未知历史值](../.gstack/gallery-analogy-20261113/country-unknown-legacy.png)、[Flow 超限保留原条件](../.gstack/gallery-analogy-20261113/country-profile-limit.png)、[Offer 国家备注](../.gstack/gallery-analogy-20261113/offer-country-selection.png)、[原文修复](../.gstack/gallery-analogy-20261113/offer-country-json-repair.png)。

### 10.3 举一反三的剩余边界

| 同类范围 | 代码核实与处置 |
| --- | --- |
| 关系/目录缓存 | RelationSelect、ObjectList.useFilterOptions、FlowFavouriteInsert 已归入 entities 失效族；本批只修漏掉的 FilterDialog |
| 所有出站消费者 | 普通postback、import、Cron drain与手动retry已覆盖；历史任务保持捕获的URL；§11已补ConversionType.sendPostback的Source消费者，Tracking片段仍缺 |
| 结构化编辑 | Settings/Values 已有 RowsEditor；Landing 已有 sandbox preview 与 ZIP 存储，不重复造组件；ZIP 不解包、Redirect subtype 仍属 #294 |
| 历史可达性 | §11续批已接通Maintenance复合cursor、System整点cursor与ExportedReports前后端分页；当前页搜索/摘要明确标识；远端验收未替代 |
| 金额/技术契约 | #290 的 revenue/payout 独立、缺失金额与显式零、upsell 计数、混合币种与报表成本需要一致策略；本批没有自动改金额或改写历史导入。#135 保留当前成本语义；#291 原目录其他聊天的工作不混入本分支 |
| 依赖工具链 | `npm audit --json` **exit 1，10 moderate，0 high/critical**；锁文件每个命中 node 均 `dev:true`，根 advisory 为 minimatch globparts 放大，经 ESLint/typescript-eslint 传播。开发/CI 升级风险仍待解决，本批未安装依赖、未 force 降级，不能称 audit clean |
| AI 接手文档 | API 和 parity 描述纠偏，D1 技能区分本地收据/远端迁移；以代码、实测和发布证据交叉核对，不能将文档字段清单当成运行完成 |

### 10.4 迁移与交付边界

实际只读执行 `node ops/scripts/dev/d1-drift-check.mjs` 与 `node ops/scripts/dev/expand-only-guard.mjs`，两项 **exit 0**：远端已应用 **47 条 ⊆ 本地 48 条**，唯一 pending 为 `0047_source_s2s_statuses.sql`，expand-only 通过。没有 apply 迁移或部署。0047 先增可空列，旧行 NULL 保持原行为；新代码上线必须遵循既有 guard → migrate → Worker upload 的顺序。回滚代码保留新增列，不做删列收缩。

非作者 reviewer 已审查前端/国家/缓存/Worker 最终差异；发布专项 reviewer 确认迁移顺序、PR、Preview、确切提交 status、版本验收与回滚门禁均保留，无新增阻断。

最终在源码提交后串行生成干净 HEAD 收据并运行构建、bundle、关联浏览器组。确切 SHA、tree、命令和实际数字存于忽略目录 `final-verification.md` 及 Git 内部 `local-preflight.json`，避免为了补写摘要再次使收据过期。预期重放命令如下，最终通过以日志和收据为准：

```powershell
node ops/scripts/dev/preflight-push.mjs
npm run build
npm run check:bundle
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8809'
npm exec playwright -- test e2e/source-s2s-statuses.spec.ts e2e/country-contract.spec.ts e2e/offer-countries.spec.ts e2e/filter-cache.spec.ts e2e/filter-builder.spec.ts e2e/settings.spec.ts e2e/object-fields.spec.ts e2e/relation-select.spec.ts --retries=0 --workers=4 --output=.gstack/gallery-analogy-20261113/final-playwright
```

当前本地分支包含前批修复及 TDD 检查点；没有推送、合并或生产部署，不能关闭整个对齐工作项。既有 PR #308 的无关祖先仍须在后续 PR 整理时隔离；不借本轮修复绕过门禁或带入无关变更。

## 11. 续批：历史分页与 Conversion Type 回传开关

继续核实 V14/V21，修复 #193、#194 的历史可达性及 #296 的 Source 开关消费者，并沿 System 日志、CSV 重下载和其他列表排查同类问题。仅在隔离工作树实施，本批没有新迁移、安装依赖、远端数据写入或发布。

### 11.1 已实现行为与边界

| 范围 | 已修复 | 明确保留的范围 |
| --- | --- | --- |
| Maintenance Received / Traffic | 接通 timestamp + ID 复合游标，固定七天 since/until；Received 保留 context snapshot；Previous/Next、失败页 Retry、Reload 回首页并更新窗口 | 搜索与摘要只针对当前页，页面明确标识；没有冒充全历史全文搜索或不可变数据库快照 |
| System 历史 | 原固定48条改为完整整点 hour_utc 游标，API验证 canonical UTC ISO、limit边界；异常返回安全错误码 | 可翻全部保留历史；不限制七天；SSL只读、已有清理操作边界保持，自动测试仅mock清理 |
| 清理范围说明 | Received读取D1 conversions，原UI/API却误称AE；改为准确的“无清理API”，删去SCOPES未用且错误的source元数据 | postbacks/traffic仍返回403、不清理数据；Traffic保留正确的AE说明 |
| Exported reports | 后端 offset/q/snapshot_id + total/has_more；created_at/id稳定排序，count/page同一batch；URL恢复页码/大小/搜索/窗口；失败重试、删除尾页恢复 | MAX(id)只冻结新增成员；删除仍会改变列表。新建导出的缓存失效保持当前窗口，显式Refresh或重新进入才更新；无currency/time-range独立元数据列 |
| CSV 重下载 | Response.text()剥掉BOM；改读字节并显式保留BOM，含中文/CRLF与无BOM文件原文回归 | 原CSV内容由已有生成器负责；不将“历史可达”当成“所有导出都是全量数据” |
| Conversion Type Source 开关 | 普通postback与import按最终写入的conversion_type判定sendPostback，且与Source状态范围取交集；修正UI过时说明 | 既有默认六类型/schema均false，现在开始生效；未配置历史类型继续兼容；Campaign与既有outbox不受影响；全等重放不补发；Tracking片段仍缺 |

### 11.2 先失败、再修复的证据

默认目录：`.gstack/gallery-pagination-20261113/`。

| 证据 | 实际结果 |
| --- | --- |
| `78f1062` + `conversion-type-red.log` | 开关RED：11项中8失败、3通过，exit1 |
| `14ccfd2` + `export-api-red.log` / `export-browser-red.log` | 分页RED：API14失败、浏览器4失败，均exit1 |
| `c8421f3` + `logs-api-red.log` / `logs-browser-red.log` | Logs RED：API9失败、浏览器4失败；此提交同时混入37行Export API初版实现，不能称为纯测试提交；原失败日志早于实现，保留历史不重写 |
| `export-bom-unit-red.log` / `export-bom-browser-red.log` | BOM RED：各1个目标失败；实际下载字节缺239/187/191，中文及CRLF其余字节相同 |
| `export-reentry-red.log` | SPA重新进入RED：期待新增后122条，缓存仍锁回旧窗口121条；不与“刷新保留页码”混为一种操作 |
| `logs-browser-coverage/storage-explanation-red.log` / `storage-explanation-green.log` | 清理说明RED：1失败、3通过；纠正后4/4，403和不动数据的断言保持 |
| `conversion-type-green.log` / `conversion-type-coverage.log` | 聚焦111/111，扩展200/200，exit0；类型归一、默认false、Campaign优先、重放与import |
| `export-bom-unit-green.log` / `export-bom-browser-green.log` | 最终API/helper33/33、浏览器10/10，exit0；含真实内存D1下载字节与真实浏览器下载字节比较 |
| `export-reentry-green.log` | 无snapshot初始查询在闲置后立即回收，已绑定snapshot继续缓存；最终导出浏览器11/11、exit0，包含BOM和SPA侧栏返回 |
| `rollup-coverage.log` / `logs-browser-coverage/browser.log` | API14/14、浏览器7/7，exit0；含失败/空态区分、翻页后重载、清理取消/失败/成功、SSL边界 |
| `conversion-browser-coverage/browser.log` | 浏览器3/3，exit0；开关双向保存重开、独立策略、取消/删除/空目录 |

首次联合浏览器回归63通过、1失败，原因是共享测试桩缺少真实Settings默认返回的nextStatuses，打开旧类型时展开undefined；补齐测试桩后Source新旅程3/3通过，没有修改生产类型默认值或放宽断言。最终完整关联组记录于下述最终验收文件。

浏览器为 `127.0.0.1:8809` 的本地offline环境，新增用例拦截所有 `/api/**`，未知请求返回501；重试0。截图已实际打开检查：[Traffic第2页](../.gstack/gallery-pagination-20261113/traffic-page-2.png)、[System旧失败](../.gstack/gallery-pagination-20261113/system-page-2.png)、[导出第5页](../.gstack/gallery-pagination-20261113/export-page-five.png)、[导出失败页](../.gstack/gallery-pagination-20261113/export-page-error.png)、[Source说明](../.gstack/gallery-pagination-20261113/conversion-type-source-scope.png)。仅证明本地UI与mock契约，不能替代真实Preview和生产验收。

覆盖率按各自分母报告，不汇总为全仓百分比；下列各生产文件各指标均≥80%。Chromium报告逐entry核对sourcemap与源码完全一致、记录源码SHA，无忽略代码：

| 范围 | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| Source后端4文件 Node V8 | 259/273 (94.87%) | 248/278 (89.20%) | 37/39 (94.87%) | 231/236 (97.88%) |
| Export API/helper Node V8 | 99/101 (98.01%) | 78/85 (91.76%) | 14/14 (100%) | 90/91 (98.90%) |
| admin-rollup Node V8 | 40/42 (95.23%) | 41/47 (87.23%) | 7/7 (100%) | 35/37 (94.59%) |
| ExportedReports Chromium | 68/69 (98.55%) | 70/76 (92.10%) | 19/19 (100%) | 63/63 (100%) |
| Logs Chromium | 101/106 (95.28%) | 133/149 (89.26%) | 32/34 (94.11%) | 87/90 (96.66%) |
| ConversionTypes Chromium | 59/60 (98.33%) | 31/35 (88.57%) | 26/26 (100%) | 55/55 (100%) |

独立只读reviewer初轮110/110，追加跨页/CSV验证80/80；Worker/data专项47/47，均exit0且无新增P1/P2。这些测试存在重叠，不相加当成独立覆盖数量。

### 11.3 举一反三核实与剩余工作

- Archive的listArchived没有LIMIT，UI展示全部返回行；archive路由的100是墓碑自愈批次，不是列表截断。FlowMonitoring已有20条offset分页、total与Retry。
- Click/Conversion专页已有复合游标与查询窗口；S2S已有ID keyset和全匹配摘要。当前页CSV复用query rows与visibleColumns，日期/过滤同时进入queryKey和请求；CreateReport使用applied状态，完整分组加载未完成或出错时禁止导出；Trends导出同次响应的全部已加载时间桶。现有 `log-query-lifecycle`、`click-log`、`conversion-log`、`reports` 旅程保留范围验证。
- `settings/audit` 是最近记录API（默认50、最多200），未发现页面消费者；本轮不误报为已存在页面的历史分页缺陷，也不承诺无限历史能力。
- `npm audit --omit=dev --json` 本轮exit0、生产依赖0漏洞；完整audit此前10项moderate均在开发依赖，根因minimatch。当前10.x兼容升级不能消除；跨主版本override需要单独验证文件发现、lint和preflight，本批未安装/替换，不能称全量audit clean。
- #296 Tracking URL/Pixel/JS、#298管线trace、#290完整结算策略、#287明细、#288时区等仍未完成。本地修复不关闭整项或冒称完整替代Keitaro。

### 11.4 最终交付证据

所有作者冻结后检查完整diff和暂存文件，再提交GREEN及文档。代码提交后对干净确切HEAD运行 `node ops/scripts/dev/preflight-push.mjs`、`npm run build`、`npm run check:bundle` 与关联浏览器。实际SHA/tree、命令、退出码与数量写入忽略目录 `final-verification.md`，Git内部收据副本为 `local-preflight.json`，不沿用上一批3179测试/90浏览器的数字。

本批无新迁移；上批0047仍未应用远端。没有push/merge/deploy，PR/Preview/迁移/发布门禁保持。没有清理远端测试数据，也没有改原D盘其他聊天的工作。

## 12. 日志详情与 UTC 一致性续批（#287 / #288）

本批在同一隔离分支 `codex/gallery-fixes-isolated-20261113` 接续 `f9eba5e`，只推进 V17/V18 的本地实现与验证；第 11 节保留为当时状态。原图库 `CL21-row-detail-click-keitaro.jpg`、`CV07-row-detail-click-keitaro.jpg` 只有详情加载状态，不能据此宣称已核实参考端全部字段。入口缺失及时间差异由当前代码和下面的失败测试分别确认。

### 12.1 已实现的行为及边界

| 差异 | 当前实现 | 保留的边界 |
| --- | --- | --- |
| V17 / #287 行详情 | Clicks / Conversions 可点击行或用 Enter/Space 打开实际记录；关闭、Escape 与焦点返回可用。入口放在首个可见列，隐藏 ID 后仍可访问，不增加 CSV 列 | 复用已有日志响应及列 reader；不新增 endpoint，不序列化 raw 对象、Cookie、Authorization 或签名凭据 |
| 缺失与历史上下文 | 区分 `No value`、`Not collected`、`Unavailable`；Missing fields 可键盘展开。保留 0、false、真实字符串 `—` 和自定义转化类型 `—` | 非 `captured` 的原始访客字段及采集时间保持 unavailable；最终归因、金额、状态仍显示，不把旧访客上下文当作新采集 |
| 详情生命周期 | 详情绑定当前行引用与查询范围；请求中、刷新、错误、导航、行移除后失效。文本选择不触发误打开 | 不修改现有筛选、排序、游标或查询窗口；断网重连失败后不能继续打开旧详情，恢复查询后可重开 |
| V18 / #288 时间 | 完整时间和年/月/日/时共用 `logTimestampUtc`；无时区 AE 值按 UTC，带 offset 值转换至 UTC；列表、详情和当前页 CSV 使用同一 reader | 接受完整日期时间及 1–9 位小数秒，拒绝日历滚动、非法时钟/偏移及超出四位 UTC 年。保持原始 API cursor 和查询时间边界，不等同于 #232 用户可配置时区 |

代码主要为 `LogRecordDetails`、`useLogDetails`、`log-details`、`log-timestamp`，及两种日志页面的局部接线。`fmtDateTime` 对无效输入仍返回空串，`logDatePart` 返回占位符；Dashboard、Maintenance Logs 和 CSV 的共享消费者纳入关联回归。`rollup_runs.updated_at` 的实际写入为 ISO 时间，未发现需要保留旧字符串切片的契约。

### 12.2 RED / GREEN 与独立审查

证据保存在 `.gstack/gallery-details-20261113/`，测试检查点 `035e4fe`、`ca12125`、`d1ec364` 和修复检查点 `4ab9f85`、`8a1d931` 均属于当前分支，不借用旧草稿分支的提交。

| 证据 | 结果 |
| --- | --- |
| `timestamp-red.log` / `browser-red.log` | 时间 RED：24 失败 / 5 通过；详情入口 RED：两种日志各失败 1 例 |
| `boundary-unit-red.log` / `boundary-browser-red.log` | 独立初审发现真实 `—` 丢失和 Missing fields 焦点陷阱；分别复现 1 个单测失败、2 个手机键盘旅程失败 |
| `conversion-dash-red.log` | 跨页复审追加自定义转化类型 `—`：1 失败 / 10 通过，确认表格 reader 与详情来源映射不一致 |
| `final-unit-coverage.log` | 四个聚焦测试文件 50/50、exit 0，包含时间、详情、列目录及转化上下文 |
| `coverage-browser-final.log` / `coverage/coverage-evidence.json` | 四套关联浏览器 55/55、exit 0、零重试；逐 entry 核对 sourcemap 与当前源码，记录源码 SHA256 |

历史失败不重写：初次扩展浏览器的 2 例失败源于测试选择了空单元格，改为明确选中 `campaign-a` 后断言实际选中文本；没有据此修改产品代码。首轮联合覆盖为 50 通过 / 5 失败，目标行在 DOM 中实际存在，旧 `cell` 精确名称因新增按钮的 `aria-label` 失配；更新为精确详情按钮并同时断言可见性与完整 ID 文本，游标和查询断言保留。另修正一处旧“记录不存在”断言，避免假通过。完整旧结果保存在 `coverage-attempt-1/`。

独立只读审查覆盖字段白名单、非 captured 上下文、首个可见列、焦点、查询失效及共享 UTC 路径；三个发现均已有失败复现和修复，最终无剩余待修项、无新增 P1/P2。桌面及 390px 手机截图已实际打开检查，属于本地 UI 证据，不能替代真实 API 或 Preview 验收。

覆盖率按环境和文件分别报告，不把 Node 与 Chromium 分母相加，也不冒称全仓覆盖率。纯函数的无效输入、所有上下文状态和特殊值由 Node 测试补足；页面及 hook 的交互覆盖由真实 Chromium 采集，无忽略代码：

| 文件 / 环境 | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| `log-timestamp.ts` / Node V8 | 14/14 (100%) | 12/12 (100%) | 1/1 (100%) | 11/11 (100%) |
| `log-details.ts` / Node V8 | 27/27 (100%) | 37/38 (97.36%) | 11/11 (100%) | 23/23 (100%) |
| `ClickLog.tsx` / Chromium | 70/74 (94.59%) | 67/76 (88.15%) | 25/26 (96.15%) | 59/59 (100%) |
| `ConversionLog.tsx` / Chromium | 59/68 (86.76%) | 53/64 (82.81%) | 20/24 (83.33%) | 48/54 (88.88%) |
| `LogRecordDetails.tsx` / Chromium | 13/13 (100%) | 7/8 (87.50%) | 6/6 (100%) | 10/10 (100%) |
| `use-log-details.ts` / Chromium | 14/14 (100%) | 16/17 (94.11%) | 4/4 (100%) | 12/12 (100%) |

### 12.3 举一反三与下一批边界

- 日期显示的共享路径已统一，仍需将 #232 的 IANA 时区、DST、API 分桶、URL 与导出作为独立完整契约处理；不能把这次 UTC 修复称为可配置报表时区已完成。
- #296 的 Campaign Tracking method 当前只切换说明，Code for landing pages 尚未生成实际代码；已有 `tracking-links` 签发、GET/POST 回传和管理侧 `PostbackModal` 应继续复用。优先交付可复制、可运行的落地页片段与服务端回传模板，再验证实际请求。
- #296 的公开 Pixel/浏览器转化需要独立凭据契约。既有 postback 要求全局 `POSTBACK_KEY` 与签名点击凭据，不能把全局密钥或管理端 Click API 凭据塞进公开脚本；限定 Campaign/事件/有效期、限流与幂等需先定案。
- #298 当前 `request-log` 只记录路由模板、状态和耗时，Traffic/Received 页面只展示已记录的点击与转化，不能解释验签失败、名单拦截或无可选目标等提前退出。下一步应沿真实分支产生有界 stage/reason/outcome，再接受权限保护的诊断读取；不虚构管线步骤、不写入敏感原始请求、不逐点击全量写 D1。
- #290 完整结算等其余工作仍按第 4 节和既有 Issue 推进。此次没有新增依赖或迁移，也没有发现可安全删除的孤立生产模块；保留历史审计材料，不清理其他工作树。

### 12.4 最终验证与环境状态

对代码和文档提交后的干净确切 HEAD 执行 `node ops/scripts/dev/preflight-push.mjs`、`npm run build`、`npm run check:bundle`，随后运行 `log-details`、`click-log`、`conversion-log`、`log-query-lifecycle`、`dashboard-recent-fields`、`maintenance-pagination`、`reports` 七套关联浏览器。实际 HEAD/tree、命令、退出码和数量以本批 `final-verification.md`、`local-preflight.json`、`final-results.json` 为准，不沿用上一批数字。

本地浏览器使用 `127.0.0.1:8809` offline 环境，新增用例拦截全部 `/api/**`，未知请求返回 501，重试为 0。`npm audit --omit=dev --json` exit 0、生产依赖 0 漏洞；此前开发依赖 moderate 不在此次修复范围。没有 push、merge、deploy 或远端数据清理，#287/#288 保留后续 PR/Preview 验收，不能仅凭本地结果关闭。

## 13. 阶段上线与验证复用（2026-11-13 用户授权）

用户要求每个可验收阶段完成后提交并部署线上，避免仅积累本地提交和重复回归。第 8–12 节是当时的本地验收状态，保留不重写；本次将累计已验证图库修复作为一个收尾发布阶段。用户随后明确取消 GitHub Actions，改为本地真实远程联调、正常 PR 和本地受控 Cloudflare 发布；当前操作源为 `ops/runbook/local-release.md`。排除 PR #308 的无关域名文档差异，保留该 PR 自己的处理路径。

执行约定：

1. 开工先冻结本阶段的 Issue、最小行为契约、受影响消费者、验收矩阵和回滚边界；独立子代理分工实现与审查，不能各自再跑全量测试。
2. 开发中只跑本条缺陷的 RED/GREEN 和有影响的关联旅程；已有测试证据按提交、源码和环境复用。新增失败必须先分类为产品、测试设置或环境问题，不盲目反复重跑。
3. 阶段冻结后仅对最终干净 HEAD 认证一次本地 preflight。正常 push 的 hook 复用同一 HEAD/tree 收据，不加 `--full` 或 `--e2e`。改变 HEAD 后必须遵守现有精确提交门禁重新认证；这是证据变化，不以旧 SHA 的结果冒充新结果。
4. 本地 stage 负责一次 build/bundle、构建产物 hash 与当前真实远程业务验收；迁移保留真实 drift 和 expand-only。已冻结图库源码的 89/89 mock 浏览器结果与定向覆盖证据保留，不为发布脚本修改重复跑该矩阵，也不把 mock 当成真实业务验收。
5. reviewer 明确批准、精确 PR head 本地归档和远端 local/preflight 核验后正常合并；合并不会自动部署。唯一 `ops/run.mjs deploy prod --yes` 入口核验当前 main/merged PR/相同 tree 后只上传一次。不重试已被账单阻止、没有执行 steps 的旧 Actions run，也不伪造其成功状态。
6. 生产记录确切 commit、Worker version/tag、deployment ID，并跑一次严格认证/测试点击冒烟及定向真实业务验收。公共 CI 冒烟的 PARTIAL 不算完整业务通过。通过后再进入下一阶段；独立功能和父 Issue 按各自验收范围收口。

本次发布特殊条件：0047 是可空列新增，新本地代码依赖该列；经审查和真实 drift/expand-only 后允许通过受控迁移入口先扩展 schema，再进行本地远程联调。正式发布再次检查 drift/守卫，已应用迁移不会重复执行。发布前只读核实已有 Conversion Type `sendPostback` 和 Source 配置，因为新代码会开始尊重这个既有开关。Network 的旧 KV 投影需要有界修复或真实对象保存后升级，不能仅凭代码上传宣称全部投影更新。

回滚保留 0047 新列；新 `_` 分隔点击票据在旧代码中不可读，影响窗口受当前七天 TTL 约束，不能把旧 Worker 回退称为无损。历史 `network_id` 出站任务保留为失败审计，回退后不可随意重启这些任务。生产故障继续由现有生命周期 reconciliation/回滚流程处置，不绕过 DO 边界。

发布实时结果存于 `.gstack/gallery-release-20261113/`、`.gstack/local-release-20261113/` 和 Git common-dir 的 `local-release-evidence/`、`local-releases/`；GitHub PR 与 Cloudflare 真实版本/线上验收作为事实源。本文记录实现和验收规则，不预先宣称已发布或关闭 Issue。

### 13.1 本地发布替代范围（#310）

- Actions 仓库开关已设置并回读 `enabled=false`；删除五个自动 workflow、旧 dispatch 校验和失效红路径演练。Git 历史保留原实现与旧事故记录，历史证据解析器不在新授权链。
- 本地收据按 PR head 归档；真实业务报告按原始字节 hash 绑定 stage，并绑定验收脚本、HEAD/tree 和完整 dist。开放 PR 校验不能授权上传；必须找到真实已合并 PR，且 head/merge tree 相同。
- 单发布主机及 Git common-dir 排他锁；产物匹配在迁移之前；远端 main 和线上部署在上传前复核。保留 DO 边界、capture、实际 version/tag 和严格 8/0/0 冒烟；上传退出不明也走 reconciliation。
- 当前线上无标签版本来自 secret 更新。本次只接受显式参考版本与现役版本在完整非 secret 资源上完全相同的证明，保留真实无标签 version；不把控制面 metadata 补写成历史标签。未知来源、脚本或运行时差异继续阻断。
- 独立审查已推动补齐本次新锁初始化失败清理、安全失败阶段记录、脚本 hash 和回滚健康验收。精确最终测试数量与发布结果记录在本批证据及 PR，不拿前一阶段数量冒充本阶段。

### 13.2 真实联调发现的 AE 开发适配器缺陷

真实远程阶段最初出现五次跳转、五笔 D1 转化和两次出站投递成功，但 AE 点击均缺失。开启已授权的临时 TUN 后 D1 恢复；重新建立远程会话仍不能修复 AE。该失败记录保留，不补写历史点击、不把部分通过当作阶段成功。

对实际 Vite 嵌套 Miniflare 的 loopback collector 做响应对照：200/302 非空体各收到 3/3，200/302 空体各为 0/3，空体失败时没有建立转发 WebSocket。仅延长调用者生命周期能使独立诊断点击落盘，随后在开发适配器外层 RPC 使用内部 `waitUntil`，四组对照均收到 3/3；真实远程独立点击也在保持原样 302 空体、没有人为延时的情况下确认落盘。

兼容修复限定在 remote development 启动，核验当前 checkout 的实际 Vite/Miniflare 版本、路径和补丁前后 SHA256；依赖漂移时停止并要求重新审核。生产点击源码和响应语义不变。安装恢复原依赖后启动可重复应用，不依赖未记录的手工 node_modules 修改。上游修复可用后应重新验证空响应回归并删除本地兼容层。

AE 查询可见性在本次真实实验中超过 60 秒；验收改为最多 180 秒的有界只读等待，不重放点击。原失败对象与诊断对象保留，新提交用新的阶段 checkpoint 验收。复用未变的页面源码证据，只补缺失的 Click UI 和真实业务结果。诊断矩阵、原生 AE 回读与独立审查记录保存在本批证据目录；诊断通过本身不授权发布。

## 14. Flow 标签与真实数量（V07，#299，2026-11-14）

本阶段将五个 Schema Action 及 Monitoring 条件/动作改为共享可读标签，保留原始枚举和保存载荷；未知历史枚举保留原值并标记 unknown。Filters 按行计数，重复条件和未填完的草稿行均计入；损坏配置显示不可用。Monitoring 与任务面板共享一次查询，暂停任务也计入；加载、接口错误或异常任务列表显示未知并可重试。新建 Flow 的 Monitoring 开关不等于已创建任务，数量保持 0。

三个入口（已保存 Flow、独立新建、Campaign 内新建）共用标签和数量语义。页签保留 Filters/Monitoring 的可访问名称，通过描述提供数量；手机换行增加行间距，避免点击区域重叠。没有后端、数据库、点击分配或缓存变更。

本地行为证据在 `.gstack/flow-label-counts-20261114/`：有效 RED 先复现三个显示缺陷，另复现手机页签重叠和异常任务响应导致编辑器消失。9 项纯函数测试通过，两份标签/计数 helper 的 statements、branches、functions、lines 均为 100%；这不代表页面或全仓覆盖率。受影响浏览器批次 58/59，唯一旧 checkbox 定位歧义修正后与类比内联入口 2/2；最终 Monitoring 套件 12/12，包含四种异常结构和重试恢复。页签几何定向复测 1/1；原失败记录保留。

独立源码审查已批准。正式交付继续按第 13 节：冻结确切 HEAD，一次 preflight，真实远端只读页面验收，正常 PR、受控发布及线上复核。真实验收复用 Flow 24/Campaign 10 及其暂停任务，草稿操作后 Cancel，对完整前后记录做比较，不新增测试配置。版本、发布结果和最终验收以本阶段证据及 PR/Issue 为准。

本阶段仅覆盖 #299 的 Flow 标签和数量部分；全站语言/其他对象枚举、Default Flow 编辑边界及 #172 新建时配置 Monitoring 任务继续独立验收，不能因本批通过关闭整个 #299 或图库总目标。

## 15. 多代理流水线批次：#301/#297/#288/#295/#287/#293/#141（2026-11-15）

用户批准的执行形态：子代理按不相交写作用域并行修复（QA 只读审查），主代理串行管理 Git、集成审查与发布。DSH 会话内子代理全部执行纪律良好：不改 Git、交接产物经集成审查。

### 15.1 议题裁决与两线归并

本会话分支 codex/gallery-verified-fixes-20261113 与已合并的 PR #309 平行线覆盖了同批 Issue。逐议题对比后按「落后即换」裁决：保留 main 的更完整实现（shared/countries、log-timestamp、LogRecordDetails、s2s_statuses 列名等），我方重复实现废弃留档；确认 main 缺失的增量并入 PR #341（jsonRows 重复键拒绝、country 重复码拒绝、CSV CRLF 记录分隔符）。

### 15.2 环境根因（重要经验）

dev:remote 阶段 D1/KV 全部 42 秒超时 + internal error 的根因是 **workerd 原生 fetch 不走 Node 代理环境变量**（docs/local-remote-development.md §36-53 既有记录）：REST/CLI 经 7897 代理验证成功造成链路正常的误判。**TUN 模式接管 workerd 出站后一切恢复**（health 896ms status=ok db=1.30.0）。发布脚本 local-deploy 默认经本机 7897 ProxyAgent 调生产 health，TUN 下设 PROXY_URL="" 改直连更稳（第一次发布 capture-register 因链路瞬时失败安全回滚，第二次直连成功）。

### 15.3 交付与发布证据

- PR #340（波次 1+2 全集）、#341（增量）、#342（#141 Trends/CreateReport URL 状态）均已合并；main@46932ea。
- stage 真实业务验收 7/7 PASS（admin 登录、D1 绑定、重复行名 400、重复国家码 400、合法 Offer 保存读回、导出 CRLF 保真、capacity 投影抽查），归档 local-release-evidence/9dbc21a。
- 生产发布：node ops/run.mjs deploy prod --yes → version 860ed704（tag gh-b1699ec，release 456209ce，deployment-smoke 4/4 passed，health db=1.30.0）。首次发布 capture-register 网络失败自动回滚（recovery=rollback confirmed），链路恢复后二次发布成功——门禁的回滚保护实测有效。
- 生产后验：p.isuyee.com/api/health status=ok version=860ed704；重复行名 POST 实测 400 + duplicate row name CONFIRMED。
- Issue 关闭：#301/#293/#295/#297/#287/#288（各附生产证据）；#141 的 URL 状态部分已交付，组合筛选与 UC 口径余项仍在 Issue 跟踪。

### 15.4 后续

下一波按 §4 次序推进：#232 报表时区统一、#298 管线追踪文本、#287 生产样本回验；全部模块完成后按 §45 做一次全系统线上 HTML 对标（真实边缘/WAF/DO/限流），届时再评估「领先 Keitaro」目标。
