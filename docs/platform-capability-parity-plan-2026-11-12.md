# 平台能力 / 边界 / 缺陷梳理与 Keitaro 对齐实施方案（2026-11-12）

> 性质：规划文档（需求精炼 + 现状盘点 + 分波实施 + 验收口径）。工作项实时状态以 GitHub Issue/#233 为准，本文不另设状态源。
> 证据基线：`.gstack/campaign-audit-20261111-live/evidence-gallery.html`（内嵌 JSON checkpoint `2026-11-12T08:24:30Z`）；本地侧 = `main@75212cb`（PR #286，生产 Worker `8d1e1276`，`127.0.0.1:8798`）；参考侧 = `demo.keitaro.io`。
> 事实纪律：凡仅凭截图/DOM 文本推断、未在代码或接口上复核的结论，标 `[未验证]`。

---

## 0. 结论先行

1. **平台已经不是“对标骨架”**：路由/对象/报表/设置/维护五条线 UI 已齐，Flow v2（Forced/Regular/Default、61 类过滤器、paired/independent/Direct/Action Schema、Before/After Click、签名 CTA、Monitoring）、Click API、Offer capacity、S2S outbox、ClickContextShard 原点击上下文、十槽 Sub ID 等运行时能力已上生产并有限定验收。
2. **“业务完全走通”尚未成立**：核心链「来源参数→分流→落地/Offer→转化→成本/收益→导出」在生产只有分段样本 PASS；成本模型/回写、Offer 结算策略消费（payout/auto/upsell）、Offer Values 宏、统一时区、多用户权限、Bot 名单数据源、Monitoring 目标矩阵 6 处仍是“配置可存、运行不消费”或“接口可用、UI 未闭环”。
3. **对齐 Keitaro 的主要差距已从“缺功能”转为“缺关系选择器 / 结构化编辑器 / 诊断可解释性 / 偏好设置 / 文案一致性”**：表单大量使用裸 ID 输入和 JSON 文本域，Keitaro 使用可搜索关系下拉与结构化行；Keitaro 的 Traffic log 管线追踪、Conversion types 的追踪代码片段、Users 的 Account/Access 两页、Dashboard Top Blocks 实体选择在我方缺失。
4. **证据边界**：本轮 353 步、351 对配对截图全部为 `PAIRED_CAPTURE_ONLY`，仅 6 对同视口可做像素对比；Keitaro demo 拒绝写入（HTTP 423 / “not available in demo”），**双端保存-回读等价性无法用 demo 证明**。配对截图证明“控件存在/文案差异”，不证明交互、保存、分流、性能通过。
5. **实施建议**：沿用 `docs/module-delivery-plan.md` 的 A–E 波次与 #233 单一归属，不再另起体系；本文在其上补三件事——(a) 把本轮图库新发现并入各模块，(b) 用“10 条标准任务生产走通矩阵”替代“页面数/列数”作为对齐验收单位，(c) 给出每波的退出判据与脚本。

---

## 1. 需求澄清（结合子）

### 1.1 用户为什么现在提？对现有方案哪里不满意？

- 2026-11-11 起连续三轮审计（全仓审计 R01–R18、全站 live 对标 r2、本图库）产出了大量零散证据与 37 个开放 Issue，但缺一份把“能做什么 / 做不了什么 / 哪里坏了”收口到一页的现状图。
- 既有计划文档（90-PLAN、module-delivery-plan、platform-improvement-plan）都是“执行契约”视角，没有以**业务是否走通**为第一判据。
- 用户点名四个对齐维度：技术栈、功能、页面布局、交互逻辑；图库恰好只覆盖后三者的“控件/文案”层，需要把它与代码事实、Issue 状态三方对账。

### 1.2 真正要达成的最终目的（显性 6 成 + 隐含 4 成）

| 层 | 显性诉求 | 隐含/默会诉求（推断，待确认） |
|---|---|---|
| 业务 | 一个运营者能从建 Campaign 到看报表、导出全程不卡 | 数据口径可信（窗口/时区/归因/金额一致），错误可解释，“无数据/未采集/不支持/真 0”可区分 |
| 功能 | 与 Keitaro 同一任务能完成 | 不是复制每个字段，而是每个展示字段有生产者和消费者，不留“存而不用”的死配置 |
| 布局/交互 | 页面结构、弹层、tab、表格行为一致 | 关系选择器可搜索、结构化行编辑、保存状态可见、键盘/窄屏可用；文案语言统一（当前中英混排） |
| 技术栈 | 保持 Cloudflare 单栈 | 不为对齐引入新存储/新采购；AE 采样与 3 月保留、KV 最终一致等边界需在产品层显式表达而非掩盖 |

### 1.3 命中的职能面

- 技术轴：后端（运行时消费闭环、时区、权限）、前端（关系选择器/结构化编辑器/详情抽屉/偏好）、平台基建（DO 容量、AE 预算、发布门禁 #280）。
- 业务轴：投流/归因（成本模型、Sub ID、UC 口径、Bot）、Offer 选品（payout/capacity/Values 宏）、内容/LP（Landing ZIP/Folder/预览、CTA 宏）、合规（隐私开关继承、PII 遮罩）。

### 1.4 自问自答（两轮）

**轮 1**
- Q：图库里 Keitaro 有而我方没有的文案，是否都算缺陷？A：否。分四类：① 架构撤销项（Geo DB 14 家 provider、DNS/SSL 面板、服务器 IP 注册——CF 原生覆盖，已裁决不做 #147）；② 已裁决 NOT_PLANNED（第三方账户连接 #8/#27、#28/#29）；③ 命名/语义决策（Click UUID 替代 Subid #283、“Click filtering lists”替代“Black and White Lists”）；④ 真差距。本文只把 ④ 列为缺陷。
- Q：我方有而 Keitaro 没有的能力要不要列？A：按既定口径“我们占优不列”，只在能力清单中标注，不计入差距。
- Q：图库 `_audit_summary.md` 与 HTML 内嵌 JSON 数字不一致（140 步 vs 353 步）？A：`_audit_summary.md` 生成于 2026-11-11T00:46，HTML 为 2026-11-12T08:24 的终版；以 HTML 为准，summary 已过时。

**轮 2**
- Q：当前分支 `fix/161-163-object-edge` 落后 main 73 提交（迁移 0032 vs 0046），本文基于哪个？A：所有代码事实按 `origin/main@75212cb`（与图库基线一致）；本分支仅承载审计快照与本文，后续实施必须从最新 main 开分支（审计 R01 结论）。
- Q：“完全走通”的判定单位？A：采用 platform-improvement-plan §4 的 10 条固定任务，每条要求生产真实入口点击 → 真实回传 → 报表/导出对账，fixture 通过不计。
- Q：像素级对齐是否纳入本轮？A：不纳入硬门禁。图库仅 6 对同视口，且视觉基线（e2e/parity/visual）已由 M6.5 建立；本轮以控件清单、交互步骤、数据口径三项为验收，像素 diff 作趋势观测。

### 1.5 待用户确认问题清单

1. 关系字段改为可搜索下拉（Domain/Group/Source/Network/Alternative offer/Default campaign）是否接受 **200 条以上走服务端搜索分页**（R15 已指出当前前 200 截断）？
2. Campaign 编辑器是否补 **Integrations tab**（Keitaro 有；我方对应能力为 Click API + S2S，#8/#27 账户连接已 NOT_PLANNED），还是明确不做并在卡片记录？
3. Conversion types 的 **Tracking 代码片段 tab（Postback URL/Pixel/Script/KClient PHP）**：PHP 片段对 Workers 架构无意义，是否只做 Postback URL + Pixel + JS Script 三种？
4. Geo DB / Proxy / Mobile operator provider：是否批准 PX7 LITE 等外部数据源采购（traffic-intelligence-plan §10），否则 Filters 中“provider required”项永久标不可用。
5. 多用户与权限矩阵（#70）排在 E 波是否可接受，还是前移？（影响 Users 页全部对齐项和 #232 用户级时区）
6. UI 语言：统一英文（对齐参考）还是统一中文？当前“Campaign 编辑器 / Saving… / 跟随系统”混排。

---

## 2. 证据底座

| 来源 | 内容 | 覆盖/局限 |
|---|---|---|
| evidence-gallery.html（内嵌 JSON） | 707 原始记录、353 步、351 对配对、1 缺对、1 旧基线、6 对同视口可视觉比对；模块分布 M1 39 / M2 78 / M3 160 / M4 56 / M6 20（M0、M5 为 0） | 全部 `PAIRED_CAPTURE_ONLY`；Keitaro 写入被 demo 拦截；本地测试数据污染列表（QA135/Codex/R242 对象），数值不可比；“Last 7 days” 参考 UTC、本地 UTC+8 |
| `docs/module-delivery-plan.md` + #233 | 7 模块单一归属、A–E 波、关闭规则 | 2026-11-11 快照，35 工作项 |
| `docs/platform-improvement-plan-2026-11-11.md` | 领先目标矩阵、10 任务基准、31 Issue 处置 | 未含 #287–#291 新项 |
| `docs/repository-audit-2026-11-11.md` + `audit-remediation-results-2026-11-11.md` | F01–F18 已修、R01–R18 处置、门禁数字（2,933 单测 / 324 e2e / 185 ops / 入口 gzip 123.34 KiB） | 覆盖率分母仅 52 个变更 TS 模块 |
| `docs/parity/full-site-audit-2026-11-09.md`（已于本 PR 删除，见 git history @75212cb） | 生产 CRUD 实证、缓存陈旧 #207/#209、chunk 加载失败 #205 | 基线 a4b3705，早于本轮；结论已并入 Issue |
| `docs/parity/business-gap-analysis.md`、`ui-gap-analysis.md`（已于本 PR 删除，见 git history @75212cb） | 2026-11-04 复核的 F1–F7 与 UI 差距 | 多项已被后续 PR 覆盖；本文 §4 为其替代 |
| GitHub | 37 open / 163 closed；里程碑：M6.0b 2/29、M6.5 2/1、Backlog 1/1、CI/CD 0/7、Flow/对标 15/23；open PR #221 | 2026-11-12 检索 |

---

## 3. 技术栈与架构边界（对齐维度一：技术栈）

### 3.1 现状

| 层 | 选型（main） | 说明 |
|---|---|---|
| 运行时 | 单 modular Worker（Hono 4）+ Workers Static Assets SPA，`run_worker_first` `/c/*` `/api/*` | staging/prod 同 Worker 以 `ENVIRONMENT` 区分；生产域 `p.isuyee.com` |
| 前端 | React 19 / React Router 8 / TanStack Query 5 + Table 9 / recharts 3 / react-hook-form 7 / zod 4 / Tailwind 4 / Vite 7 | 入口 gzip 预算 128 KiB，图表分包 |
| 配置事实源 | D1（46 个迁移；expand-only 守卫） | campaigns/flows/offers/landings/sources/networks/domains/groups/settings/conversions/attribution/outbox/monitoring/progression 快照/runtime versions/click api/conversion_click_context |
| 点击统计 | AE `keitaro_click_events`（20 blobs + 8 doubles + 1 index，schema v2）+ `keitaro_progression_events` | 采样加权 `_sample_interval`，3 个月保留；b14–b18 Sub1–5，b19 网络 JSON（5,120 B）、b20 十槽+客户端 JSON（4,096 B），全 blob 软门槛 14 KiB |
| 强一致/状态 | DO `UniqueShard`（campaign 分片 UV）+ `ClickContextShard`（256 分片，原点击上下文，7 天回收） | 只有发生转化的点击才物化到 D1 |
| 缓存 | KV ×3（域名/Campaign 配置、LP HTML、AE 统计缓存）+ runtime_versions 发布快照 | KV 最终一致 30–300 s；R03 指出“持久发布快照 vs 可丢失缓存”语义仍需分清 |
| 异步 | Cron 每分钟（rollup / outbox drain / monitoring / 清理）；S2S outbox 表 | 无 Queues 绑定；Queues→R2→ClickHouse 明细为待批 PoC |
| 鉴权 | 单管理员 JWT；report/stats/attribution 已加 requireAdmin（#230/#235） | 无角色/资源级权限 |
| 发布 | GHA：exact-HEAD preflight → verify → drift → Preview E2E → deploy → smoke → 失败回滚；husky pre-push 镜像 | 人工通道 `ops/run.mjs deploy prod` 未复用同门禁（#280） |

### 3.2 硬边界（产品层必须显式表达，不可被 UI 掩盖）

| 边界 | 后果 | 对齐处置 |
|---|---|---|
| AE 采样 + 3 月保留 | 逐点击精确查询/删除不可行；`clicks/clean`（#148）、全量导出“完整”语义不成立 | 报表标注采样/覆盖率；历史走 D1 rollup；按期删除另立 PoC |
| 点击不写 D1 | Click log 明细来自 AE，排序/筛选受 AE SQL 能力约束 | 已实现服务端排序/游标；详情视图（#287）走已授权报表数据 |
| Geo 仅 `request.cf` | 无 ISP/Proxy/Mobile operator/Connection type provider；Bot Management 需套餐 | Filters 标 “provider required”；Geo DBs 页只列 CF 源（已做）；采购待批 |
| KV 最终一致 | 保存后 30–300 s 内点击可能走旧配置 | 发布快照 + 版本号（runtime_versions 已有）；UI 显示“生效中” |
| CF 原生覆盖 | 域名 DNS/SSL/代理面板、服务器 IP 注册不做（#147 裁决） | Domains 页只保留业务字段 |
| demo 不可写 | Keitaro 侧保存/回读/分流无法实证 | 以 docs.keitaro.io + Admin API openapi 为语义依据 |
| 单 Worker 双环境 | 任何 deploy 同时影响 staging 与 prod | 发布只走 GHA；手动通道补门禁（#280） |

---

## 4. 能力清单（对齐维度二：功能）

状态口径：**生产 PASS** = 有生产真实样本与 Issue 评论证据；**已上线** = 代码在 main 且 Preview E2E 通过，生产业务链未独立验收；**存而不用** = 字段/开关可保存但运行时零消费；**缺失** = 无实现。

### 4.1 点击与分流（M2）

| 能力 | 状态 | 证据/Issue |
|---|---|---|
| 点击入口 302 / 301 / meta / js 响应类型 | 已上线（#108 保留原 JS 浏览器 FAIL 待复核） | PR #237、#108 |
| Campaign 入站参数映射（alias 优先、显式空优先）、成本摄取 CPC/CPM/CPA/fixed、cookies TTL | 已上线；成本按期回写、币种模型缺 | #135 |
| Flow Forced/Regular/Default + position/weight | 生产 PASS（weighted Regular + bind s） | PR #241 |
| Flow Filters：AND/OR、IS/IS NOT、Geo profile 插入、Limit clicks 三窗口、Sub ID 1–10、provider-required 标记 | 已上线；真实 Geo/UA/时间输入矩阵与计数窗口待验 | #190 |
| Schema：paired 行、independent 池、Before/After Click、Direct URL、Action（show_text/html/404/do_nothing/Send to Campaign） | 独立池 17 组生产 PASS；Send to Campaign 完整链待验 | #104、#135 评论 |
| 签名 CTA、版本化 LP、访客绑定 s/sl/slo | 生产 PASS（s、sl/slo）；paired/全局隐私开关/TTL 过期语义待验 | #135 |
| Monitoring：manual/Cron、not_respond/always → disable/replace/grab、Do nothing | 生产 PASS；AV provider、LP/Offer/Alternative URL 目标、反向动作、Webhook 矩阵缺 | #172 |
| Favourite flows 收藏/跨 Campaign 插入 | 生产 PASS | #173/#259 |
| Offer capacity（日/总、回补、替代 Offer） | 生产 PASS | #143 |
| Campaign Click API（token/执行器/meta/js） | 生产 PASS（API）；内置界面验收待完成 | PR #275、#135 |
| Bot 判定：UA 名单/IP 名单/空 UA/extra signatures | 已上线；`enableSpambotList` 存而不用 | #146 |
| B&W Lists（Campaign 级点击过滤） | 已上线 | #136 关闭 |
| Progression 小时快照（LP/CTA 统计） | 已上线（Preview 固定身份验证） | #246/#250/#253/#255 |

### 4.2 对象与配置（M3）

| 对象 | 列表（统计列/搜索/状态/分页/列设置/CSV/批量 Group） | 编辑器 | 运行时消费缺口 |
|---|---|---|---|
| Campaign | 有 | 整页 400/余宽分栏，tabs General/Lists/Tracking/Parameters/S2S/Notes，右栏 Flows + Create Flow 弹层，Click API 面板 | Domain/Group/Source 为裸 ID 输入；无 Alias 自动生成；缺 Integrations tab；标题中英混排 |
| Flow | Campaign 内 | 弹层 Main/Schema/Filters/Monitoring/Notes | Create 模式 Monitoring 仅开关；tab 无计数徽标 |
| Offer | 有（含 capacity 列） | 800px 弹层 Main/Settings/Values/Notes | payout_type/auto/upsell 结算不消费（#290）；Values/name 宏不消费（#289）；auto 开启不禁用静态金额（#291）；Countries/Settings/Values 为 JSON 文本域；Network/Alternative offer 裸 ID；时区校验（#228）；Group 缺 |
| Landing | 有 | 弹层 Name/Campaign ID/Type/Folder/HTML/Status | state 运行时消费（#144）；无 Group/ZIP 上传/预览；Redirect 类型无 JS/KClient 子类型；列表无 LP clicks/LP CTR |
| Source | 有（MaxConv 191 模板） | 模板下拉 + 参数行 + S2S + cost-pull | `traffic_loss` 存而不用（#148 附带）；缺 “Send only statuses” |
| Network | 有（48 条同步） | 模板 + Offer parameters 行 + Postback URL | 缺模板 Instructions 链接（P3） |
| Domain | 有 | Campaign ID/Status/Primary/index·redirect/Catch not found/Default campaign ID/Health | `admin_dashboard` 存而不用；Default campaign/Catch not found 消费待验（#147）；裸 ID |
| Group | 有 | — | 批量赋组缓存已修（#209 待生产验收） |
| 通用 | Clone（#195/#211 Flow 完整克隆已关）、Archive/Restore/Purge、保留期清理 | — | `streams/search` 跨库搜 flow 缺；对象页 onboarding 链接 href="#"（#52） |

### 4.3 报表与共享表格（M4）

| 页 | 已有 | 差距 |
|---|---|---|
| Dashboard | 7 KPI、双轴图、四维度面板、Recent Clicks、Campaign 选择、KPI blocks 设置、URL 状态 | KPI/图/明细同范围 `[since,until)` 已修（F12）待生产差分（#192）；Top Blocks 实体/Countries 选择缺；比较期；tooltip 原始浮点 `0.6666666666666666` `[未验证代码]` |
| Trends | Months/Weekdays/Days/Hours、10 列、分页/CSV | UC(global) 口径=campaign 级（#141）；预设缺 This year/Last year/All time/Custom time（#232） |
| Create report | 分组/度量/过滤器组合（AND、操作符）、分页 | URL 状态持久化（#141）；Connection/IP/Params 维度禁用 |
| Clicks log | 服务端排序/游标分页/列拖拽显隐持久化/Click UUID/十槽 Sub/网络列/CSV | 行详情视图（#287）；时间戳与派生日期部件时区不一致（#288） |
| Conversions log | 原点击上下文关联（IPv4 已验）、Visitor context、Payout/Currency/TLS 等列 | IPv6/隔离/历史/缺失状态验收（#281）；行详情（#287）；Sub ID 11–30 列仅 K 有（决策不做） |
| Exported reports | 列表/下载 | >100 条不可达（#194） |
| 共享 | ColumnPicker + 表头拖拽 + CSV 同序（#283 关） | 日期预设统一（#229 关）；统一时区可配置（#232） |

### 4.4 设置 / 维护 / 用户 / 集成（M3/M6）

| 页 | 已有 | 差距 |
|---|---|---|
| Settings Main/System/Privacy/Bots | 持久化 + 37 别名 + 十槽别名 | Main/System 多开关存而不用、trackingCookies 不控 Set-Cookie、注释腐化（#145）；Bot list 无数据源（#146）；Postback URL 别名命名与参考不一致（created_at 等 vs sub_id/trackingCodes/conversion_time）`[语义待核]` |
| Branding / Appearance | 已实现（Keitaro demo 不开放 Branding；Appearance 为我方独有） | — |
| Custom metrics | CRUD + 格式 + 高亮规则 | 对齐 |
| Conversion types | CRUD、statuses、include conv/revenue、capacity increase/release | 缺 Tracking 代码片段 tab、Send postback to traffic source、Next statuses 转移约束（无 Issue） |
| Geo DBs | 仅 CF request.cf + Bot Management “Not subscribed (Enterprise)”（2026-11-12 用户裁决不订阅） | 架构边界（见 §3.2） |
| Maintenance Geo profiles / Logs / S2S logs / Archive / Import | 已实现；S2S delivery tasks + attempt history 比参考丰富 | Logs 搜索/摘要 100 行截断（#193）；Traffic log 缺管线追踪文本（Requested→Searching campaign→No alias…）；Geo profile 显示国家代码非名称（P3） |
| Maintenance Simulate traffic / Delete statistics | 导航占位 | #67 挂账（高风险） |
| Users | 单管理员只读 | Account（Role/Language/Time zone/First day of week/Theme）+ Access 资源矩阵缺（#70、#232） |
| Integrations | 6 卡 + 详情 IA | 账户连接 NOT_PLANNED（#8/#27） |

---

## 5. 缺陷与差距分级（对齐维度三、四：布局与交互）

### 5.1 已在 Issue 跟踪的（37 项按模块归属，见 #233 表）——本文不重复

### 5.2 本轮图库新发现（未检索到对应 Issue，待查重后建项）

| 指纹 | 现象（图库步骤） | 级别 | 建议归属 |
|---|---|---|---|
| objects/relation-select | Campaign Domain·Group·Source、Offer Network·Alternative offer、Landing Campaign、Domain Default campaign 均为裸 ID 输入；参考为可搜索下拉 + 内联 Create（063/065、O03、L05、DM02） | P1（主路径易错） | M3，与 R15 “前 200 截断”同修 |
| objects/structured-editors | Offer Countries（JSON note-only）、Settings rows（JSON）、Values rows（JSON）；参考为结构化 Name=Value 行与国家多选（O06/O07/O11） | P2 | M3；#289 消费闭环前置 |
| campaign/editor-l10n | “Campaign 编辑器”“Saving…”“跟随系统”与英文 UI 混排；status 显示 `active/inactive` 小写枚举，参考 `Active/Disabled`（002、063） | P3 | M3 共享文案字典 |
| flow/action-enum-labels | Action type 下拉显示 `show_text/show_html/show_404/do_nothing` 原始枚举（019/022） | P3 | M2 |
| flow/tab-badges | Filters (n) / Monitoring (n) 计数徽标缺（029、053） | P3 | M2 |
| flow/create-monitoring | Create Flow 模式 Monitoring 仅一个开关，参考为 Add task 表单（036/061） | P2 | #172 追加评论（图库注释已指向 #172） |
| landing/zip-folder-preview | 无 ZIP 上传/Folder/预览；Redirect 类型无 HTTP/JS/KClient 子选项；列表无 LP clicks/LP CTR（L03/L06/L01） | P2 | #144 追加或新建 |
| source/send-only-statuses | S2S postback 缺 “Send only statuses”（S09） | P2 | M2 与 #137 已关闭实现对齐 |
| conversion-types/tracking-tabs | 缺 Postback URL/Pixel/Script 片段 tab、Send postback to traffic source、Next statuses（ST16–ST25） | P2 | M3（待确认问题 3） |
| dashboard/top-blocks-prefs | 设置缺 Top Blocks 实体/Sources/Countries 选择与 Columns（M08–M11） | P2 | #192 完成后 M4 |
| dashboard/tooltip-float | 图表 tooltip 显示 `Clicks : 0.6666666666666666`（M03）`[未验证代码]` | P3 | M4 |
| dashboard/chunk-load | 本地 main 打开 Dashboard 出现 “This page could not be loaded / Reload page”（M00），与 #205 生产 chunk 失败同型，恢复边界已生效但根因未定 | P2 | M0/M4，需保存 network 日志复现 |
| reports/date-presets | 缺 This year / Last year / All time / Previous month / Custom time range（CV04、TR02a） | P2 | #232 追加 |
| maintenance/traffic-log-trace | Traffic log / Received postbacks 缺逐步管线说明（“Click for subid not found”“Payout is auto by offer id”）（MN09/MN11）`[本地内容为 Loading…，未验证实际行]` | P2 | M6 可解释性 |
| maintenance/geo-profile-names | Geo profile 列表显示 `US, CA` 代码，参考为国家名（MN07） | P3 | M3 |
| users/account-prefs | Users 无 Account/Access 两 tab（US02–US04） | P1（权限）/P2（偏好） | #70 + #232 |
| shell/clock-artifact | 所有本地页文本含 “12:00” 独立节点 `[未验证来源]` | P3 | 先定位 DOM |

### 5.3 被图库再次证实、且已有 Issue 的关键缺陷（优先级参考）

- P1：#135 成本模型/回写与 Click API 界面；#290 Offer 结算策略不消费；#289 Values 宏不消费；#281 转化上下文边界；#192 Dashboard 范围差分；#209 替代写路径缓存；#280 人工发布门禁。
- P2：#108 响应类型余项；#141 报表 URL/操作符/UC；#145/#146 死配置与 Bot 名单；#172 Monitoring 矩阵；#190 Filters 真实输入；#193/#194 100 行截断；#228 时区校验；#287/#288 详情与时区；#291 auto payout 联动；#144/#147/#148 对象增量。
- P3：#52 帮助链接；#65 来源质量列；#232 时区偏好（跨 P2 口径）。

---

## 6. 业务走通矩阵（验收单位）

10 条固定任务（platform-improvement-plan §4），当前证据状态：

| # | 任务 | 当前状态 | 阻塞项 |
|---|---|---|---|
| T1 | 创建 Campaign（域名/别名/来源/成本/TTL） | 生产 CRUD PASS；域名/来源为裸 ID | relation-select |
| T2 | 绑定 Source（模板/参数/S2S） | 生产 PASS（Source192） | Send only statuses |
| T3 | 设置 Flow 权重/过滤器 | 生产 PASS（#241、Flow #24） | #190 真实输入矩阵 |
| T4 | 绑定 Offer/Landing（池/Before-After/CTA） | 生产 PASS（17 组） | #289/#290 运行消费 |
| T5 | 生成跟踪 URL / Click API | API 生产 PASS | 内置界面验收（#135） |
| T6 | 点击→转化对账（含原点击上下文、capacity、幂等） | 真实 clickId 11 项复验 PASS | #281 IPv6/历史；#288 时区 |
| T7 | 组合 Filters 并刷新恢复 | Clicks 五槽筛选 PASS | #141 URL 持久化 |
| T8 | 比较两个期间（Dashboard/Trends） | 代码已修 F12 | #192 生产差分；#232 时区 |
| T9 | 导出并声明范围 | 当前页导出 PASS | R10 完整导出语义；#194 |
| T10 | 诊断/重试失败 postback | S2S tasks + attempts PASS（#272） | Traffic log 可解释性 |

**判定规则**：任一任务含 fixture-only 步骤即记“部分”；10/10 生产 PASS 方可宣称“业务完全走通”。

---

## 7. 实施方案（沿 module-delivery-plan A–E 波，补充本轮增量）

每波 = 可验证交付物 + 继续/调整/终止判据 + 假设清单（§9 里程碑三要素）。单 PR 可回滚；迁移 expand-only；发布只走 GHA。

### 波 A′ · 基线收口与裸 ID 消除（1 周）

- 交付：① 从最新 main 开分支，把本审计分支的 F01–F18 中未入 main 的修复按 R01 整合（先核对 main 是否已含，避免重做）；② 共享 `RelationSelect` 组件（服务端搜索 + 分页 + 内联 Create）替换 Campaign/Offer/Landing/Domain 的 7 处裸 ID 输入；③ 共享文案字典统一枚举标签与语言（待确认问题 6）；④ #280 人工通道复用 GHA 门禁。
- 判据：T1/T4 在生产用下拉完成创建并回读；e2e `object-fields` 断言下拉可搜索 >200 条；`check:bundle` 不越界；#280 负向测试通过。
- 假设：用户接受服务端搜索分页；文案语言已定。
- 终止：若 bundle 预算需增加 >8 KiB，先申请再做。

### 波 B′ · 运行时消费闭环（2 周）

- 交付：#290 Offer 结算策略（payout_type/auto/upsell 与 postback 金额优先级）+ #291 UI 联动；#289 `{offer_name}`/`{offer_value:NAME}` 宏（转义规则 + 未知宏行为）；#135 成本回写 API 与币种模型；#108 响应类型余项 + Landing Redirect 子类型（JS/Script）；#172 Monitoring 目标/反向动作/Webhook；#190 真实输入矩阵；Source “Send only statuses”。
- 判据：每项用真实签名点击 + 真实回传产生证据，Issue 评论含版本/Worker ID/响应；T4/T6 全绿；无新增“存而不用”字段（#145 处置表更新）。
- 假设：Keitaro 金额语义以 Admin API `OfferRequest` 为准；不新增外部 provider。
- 终止：若宏替换需要改 LP 版本化契约，先回 #104 评审。

### 波 C′ · 报表口径与偏好（1.5 周）

- 交付：#192 生产差分；#141 URL 状态 + 操作符 + UC(global) 真全局（需 DO 全局分片设计，或改标签为 campaign）；#232 可配置时区/周起始（先全局设置，用户级随 #70）；日期预设补齐 This year/Last year/All time/Custom time；#287 行详情抽屉 + #288 时区一致；#193/#194 分页；Dashboard Top Blocks 偏好；tooltip 数值格式化。
- 判据：双 Campaign 跨窗口差分脚本（`ops/scripts/dev/stats-summary.mjs` 扩展）全部相等；Asia/Shanghai 与 UTC 浏览器下日志时间/小时一致；T7/T8/T9 全绿。
- 假设：UC(global) 若需新 DO 分片，容量按 UniqueShard 现有预算评估。

### 波 D′ · 诊断可解释性与结构化编辑器（1.5 周）

- 交付：Traffic log 管线追踪（请求→域名/别名→Campaign→Flow 选择→过滤器命中→目标→响应）与 Received postbacks 逐步消息，复用 `request-log.ts`/`postback-log.ts`；Offer Countries/Settings/Values 结构化行编辑；Landing ZIP 上传（R2 或 KV 大小上限需评估 `[待选型]`）、Folder、预览；Conversion types Tracking tab（Postback URL/Pixel/Script）+ Send postback to source + Next statuses；Geo profile 国家名显示；对象页帮助链接（#52）。
- 判据：任一失败点击在 Traffic log 可读到拒绝原因；T10 全绿；Landing ZIP 上传走 Preview 真实对象。
- 假设：ZIP 存储选型（KV 25 MiB 单值上限 vs R2）由计划期对标 Workers 官方文档后定。

### 波 E′ · 权限、维护与 Bot 数据源（排期待确认）

- 交付：#70 Users Account/Access 两页 + 服务端资源级权限；#67 Simulate traffic / Delete statistics（双确认 + 审计）；#146 Bot list 实体或官方库同步；#65 来源质量列（依赖 M5 证据）。
- 判据：Member 角色 403 矩阵单测；删除统计有回滚演练记录。
- 假设：多用户开放前完成资源授权（platform-improvement-plan §3 安全行）。

### 与既有波次的关系

A′ 对应 module-delivery-plan 波 A 的尾段 + 本文新增裸 ID 项；B′ = 波 B；C′ = 波 C；D′ 为本文新增（原计划把可解释性放在 E）；E′ = 波 E。不新增第二套 Epic：新发现先在 #233 对应模块 Issue 追加评论，仅无归属者新建（§5.2 指纹列已给查重键）。

---

## 8. 验收与度量

| 维度 | KPI/判据 | 脚本/命令 | 测量方法 |
|---|---|---|---|
| 业务走通 | 10/10 任务生产 PASS | `node ops/scripts/dev/user-tasks.mjs`（fixture）+ 各 Issue 生产脚本（`hit-click-cloud.mjs`、`pb-real-write.mjs`、`attribution-e2e-cloud.mjs`、`prod-verify.mjs`） | 每任务记录版本/Worker/请求响应；fixture 与生产分别计 |
| 控件清单 | §5.2 指纹项关闭率 100%（或书面豁免） | 图库重跑（同脚本、同基线 commit）+ `e2e/object-fields.spec.ts` | Keitaro-only 标签差异集合收敛；豁免写入 parity 卡 |
| 交互步骤 | 10 任务步数 ≤ 参考 +1 | Playwright 步骤计数（`e2e/parity/user-tasks.spec.ts`） | 对照 Keitaro 文档步骤 |
| 数据口径 | KPI/图/明细/导出同窗口；时区一致 | `stats-summary.mjs` 差分；#288 回归用例 | 双 Campaign 跨窗口 fixture |
| 前端质量 | 控制台 error = 0；warning 逐条处置；入口 gzip ≤ 128 KiB | `npm run build && npm run check:bundle`；e2e console 断言 | 每 PR |
| 后端 | 点击 TTFB < 300 ms（T02，云端）；错误率 0 | `hit-click-cloud.mjs` | 生产入口 N=1000 趋势 |
| 门禁 | typecheck/test/lint/e2e/ops 全 exit 0 | `npm run typecheck && npm test && npm run lint && npm run test:e2e && node --test ops/scripts/dev/*.test.mjs` | CI + pre-push |
| 评审 | 每波独立 reviewer `VERDICT: APPROVED` | review-gate | P0/P1 未关闭禁发布 |

未定义基线的指标（像素 diff 阈值、INP）本轮不作验收口径，仅观测。

---

## 9. 风险与前置决策

| 风险 | 处置 |
|---|---|
| 审计分支与 main 分叉 73 提交 | 不在本分支继续开发；仅迁移确认未入 main 的修复 |
| 测试数据污染生产列表（QA135/Codex/R242 对象） | 所有新证据用 `Audit-YYYYMMDD` 命名；清理另批授权 |
| Keitaro demo 不可写 | 语义以 docs.keitaro.io + openapi 为准，截图只做控件/文案 |
| Landing ZIP 存储选型 | 波 D′ 计划期做官方文档对标（KV/R2 上限、Workers 文件上传实践） |
| UC(global) 全局去重 | 可能需新 DO 分片；先评估成本再实现，或改标签为 campaign 级 |
| 多用户权限前移 | 若用户要求前移，C′/D′ 顺延 |

---

## 10. 下一步（本会话后）

1. 用户回答 §1.5 六个问题。
2. 按 §5.2 指纹查重后建 Issue（或追加评论），挂 #233 对应模块与 Milestone。
3. 从最新 main 开 `codex/wave-a-relation-select` 分支启动波 A′。
4. 本文随波 A′ PR 一并合入 main `docs/`，并在 `docs/90-PLAN.md` 文档位置说明中登记。
