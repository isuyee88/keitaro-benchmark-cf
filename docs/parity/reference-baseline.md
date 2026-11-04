# M6.0 参考基线（live Keitaro demo，2026-11-04）

> 目的：把「100% 对齐」从截图目测升级为可复核的几何/样式/交互基线。
> 来源：`https://demo.keitaro.io/admin/` 公共 demo，Playwright + CDP 实测（代理 `127.0.0.1:7897`）。
> 版本：Keitaro `11.1-beta.5` / build `11.2.0-beta.76-2026-03-20-00:41:03`。
> 采集脚本：`ops/scripts/dev/parity/capture-keitaro.mjs`、`capture-keitaro-forms.mjs`。
> 原始产物：`tmp/parity-baseline/`（gitignored：`shots/`、`dom/`、`har/`）；HAR 含登录参数，**禁止入库**。

---

## 1. 采集覆盖

| 类别 | 已采集 |
|---|---|
| 全局壳层 | 顶栏、侧栏、13 个一级导航、3 个折叠组（Reports/Settings/Maintenance）、搜索/帮助/铃铛/账户 |
| 一级页面 | Dashboard、Campaigns、Landing Pages、Affiliate Networks、Offers、Traffic Sources、Create report、Clicks log、Conversions log、Exported reports、Trends、Domains、Users、Integrations |
| Settings | Main、Bot lists、System、Privacy、Custom metrics、Conversion types、Geo DBs |
| Maintenance | Geo profiles、Status（弹层）、Logs、Archive |
| 弹层/表单 | Offer/Landing/Source/Network/Domain/User 创建弹层、Flow 创建弹层、Postback URL、Black and White Lists、Clicks log Filters、Status |
| Campaign 编辑器 | `#!/campaigns/create` 的 General / Tracking / Parameters / S2S postbacks / Notes（demo 无存量 campaign，编辑态不可达） |
| 登录页 | `/admin/` 未登录态（Welcome!） |
| 状态 | 列表空态、表单校验错误（Source 必填）、加载中、Modal 遮罩；toast/未保存/删除确认未捕获 `[未验证]` |

### 1.1 与旧 `keitaro-shots/` 的差异

- 旧 `offers-list.png` / `landings-list.png` 内容区空白 → 本次重新采集列表结构（仍可能为空态）。
- 旧 `traffic-source-editor.png` 与列表图相同 → 本次 `source-editor.png` 为真实 Create Source 弹层。
- 旧 `campaign-postback-modal.png` 名称误导 → 本次确认 campaign 的 S2S postbacks 是**左栏内联 tab**；Flow 才是弹层。
- 旧 `maintenance-status.png` 的路由疑点 → 本次确认 **Status 是 800px 居中弹层**，不是独立路由；`#!/settings/main` 只是打开弹层前的页面。

---

## 2. 全局壳层（1280×720，默认折叠）

| 元素 | 实测 |
|---|---|
| 顶栏 | `1280×44`，`rgb(44,44,46)`；相对定位，内容区从 y=44 开始 |
| 品牌 | 左侧汉堡 44×44 + 绿色字标（品牌位保留，不复制字标） |
| 搜索 | `384×32`，x=463.5，`rgb(66,66,66)`，圆角 6，占位色 `rgb(158,158,158)` |
| 顶栏右侧 | Help / Bell / Account 三个 24px 线性图标，间距约 16 |
| 侧栏 | `240×676`（y=44），白底，右边框 `1px solid rgb(224,224,224)`，padding `16px 8px` |
| 导航项 | `223×40`，padding 8，圆角 6，字号 14；图标 24 + 文本；激活底 `rgb(245,245,245)`，文字 `rgb(33,33,33)` |
| 折叠组 | Reports / Settings / Maintenance 为 `button.accordion-button`，40px 高，带 chevron；展开后子项在同一侧栏缩进 |
| 内容起点 | x=240；标题 x=256 → 左侧留白 16px |
| 页面标题 | 28px / 500 / `rgb(33,33,33)` / line-height 30.8 / margin `0 16px 8px 0` |
| 正文 | Roboto 优先，16px / 400 / `rgb(33,33,33)`；页面白底 |

> 旧分析写的“侧栏 239px”是像素取样误差；live DOM 为 **240px**。旧“搜索 390×28”应为 **384×32**。

### 2.1 一级导航信息架构

```
Dashboard
Campaigns
Landing Pages
Affiliate Networks
Offers
Traffic Sources
Reports ▾        Create report / Clicks log / Conversions log / Exported reports / Black and White Lists
Trends
Domains
Users
Settings ▾       Main / Bot lists / System / Privacy / Branding(disabled) / Postback URL /
                 Custom metrics / Conversion types / Geo DBs
Maintenance ▾    Geo profiles / Status / Logs / Archive / Import conversions /
                 Simulate traffic / Delete statistics
Integrations
```

- `Black and White Lists`、`Postback URL`、`Status`、`Import conversions`、`Simulate traffic`、`Delete statistics` 的 `href="#"`，点击打开弹层/执行动作，不是独立路由。
- `Branding` 在 demo 中 disabled。

---

## 3. 页面/弹层基线

### 3.1 Dashboard

- 7 个纯色 KPI 块（顺序）：Clicks `#417DDC`、UC (campaign) `#8B53E5`、Conv. `#E24B71`、Cost `#E5BE00`、Revenue (confirmed) `#DE6100`、Profit/Loss (confirmed) `#0EB0A8`、ROI (confirmed) `#22A4D4`。
- KPI 块约 `136×52`，圆角 6，白字；数值第二行。
- 顶部工具条：Campaigns 下拉 `276×36.8` + 时间下拉 `170×36.8` + 刷新 + 齿轮。
- 24h 双轴图：左轴 Volume or %（0–1），右轴 CR（-1–1），7 条图例与 KPI 同色。
- 下方 4 个面板：Campaign / Landing page / Offer / Source；表头列 Clicks / UC (campaign) / Conv.；空态 “No data”。
- 再下方 Recent Clicks 面板（Event id / Date and time / Campaign / OS Logo / Browser / IP / Destination）。

### 3.2 Campaigns 列表

- 工具条：`Create` 绿按钮 72.6×36.8、`Groups`、搜索框 `208×36.8`、右侧 `How to work with campaigns?`。
- 表格列：ID / Name / Source / Flows / Clicks / Conv. / CR (sales) / Revenue (confirmed) / Cost / Profit/Loss (confirmed) / ROI (confirmed) / Group。
- 底部右下 `Export`；分页 25/100。
- Demo 无 campaign 数据，列表为空态；列结构仍可读。

### 3.3 Campaign 编辑器（Create）

- 顶部：Campaign name 输入 `约 485×36.8`，右侧 Create / Link(?) / Log 按钮。
- 左栏约 `400px`（x=240–640），右栏约 `640px`（x=640–1280），中间 `1px` 分隔线 `#E0E0E0`。
- Tabs：General / Tracking / Parameters / S2S postbacks / Notes（无 Integrations tab；旧分析多写）。
  - 采集产物中的 `campaign-editor-integrations.png` 实际是**一级导航 Integrations 页面**，不是 campaign tab；保留它作为“无此 tab”的反证。
- General 字段：Domain、Alias、Group（+Create）、Source（+Create）、Flow rotation（Position-based / Weight-based）、Cost model（CPC 等）、Cost。
- 右栏：`Create Flow` 绿按钮 + 时间范围 + 刷新；空态 “There are no flows yet.”。
- 编辑态参考图 `keitaro-shots/campaign-general-edit.png`（旧截图，demo 当前无存量 campaign，`[未验证]` 是否与现版本一致）。

### 3.4 对象创建弹层

所有对象创建均为**居中弹层**（不是独立页面），宽度约 800px，圆角 6，遮罩 `rgba(0,0,0,0.4)`；右上 Documentation + X；底部 Cancel + 主按钮（绿）。

| 对象 | 字段/tabs |
|---|---|
| Offer | tabs Main / Settings / Values / Notes；Offer name、Group（+Create）、Affiliate network（+Create）、Local/Redirect/Preload/Action 分段、Redirect type、Add more |
| Landing | `[布局未采集]`；旧截图空白，本次 Create 弹层已采集（字段见 DOM JSON） |
| Source | From template、Name、Traffic loss %、S2S postback、Parameters（Name / Parameter / Placeholder or value） |
| Affiliate Network | Template、Name、Offer parameters、Postback URL（textarea） |
| Domain | Domain、Group、Crawlers（Allow indexing / Disallow）、Admin dashboard（Allow/Deny）、HTTPS-only、Index page、Add more |
| User | tabs Account / Access；Username、New password、Repeat password、Role（Member/Administrator）、Language、Time zone |
| Flow | tabs Main / Schema / Filters / Monitoring / Notes；Flow name、Flow type（Regular/Default/Forced）、Position、Collect clicks、Status |

### 3.5 Clicks log

- 工具栏：Filters（打开 800px 弹层）、刷新、齿轮；底部左分页 `25`，右下 `Export`。
- 默认 20 列：Event id、Subid、Date and time、IP、Camp. ID、Flow ID、Landing page、Offer、Source、Affiliate Network、Country flag、State/region、City、OS Logo、Browser、Connection type、Device type、Device model、Bot、UC (campaign)。
- 列可拖拽/排序/开关；URL hash `?s=~(sort~...~columns~...~limit~25~offset~0)`。
- Filters 弹层：`+ Add filter`、Reset filters、Cancel / Apply（800px）。

### 3.6 Trends

- 分段按钮：Months / Weekdays / Days / Hours（当前 Days）。
- 表格度量：Day / Clicks / UC (global) / Conv. / Revenue / Cost / Profit/Loss (all) / CR / EPC (all) / ROI (all)。
- 底部 Export。

### 3.7 Settings / Maintenance

- Settings 主设置：左标签（约 115px）+ 右输入（约 346px），整块宽 588px；右上 Save 绿按钮。
- Main 字段：URL path for landings（`/` + `lander`）、Currency（USD）、S2S postback timeout（5 seconds）、5 个 checkbox、Global aliases for parameters（折叠面板，keyword=`keyword, utm_term, utm_kwd`、cost、currency…）。
- Postback URL 弹层：URL 只读 + 复制按钮、Postback key、Parameters 别名（subid/status/payout/tid，每个别名可多值 tag）。
- Status 弹层：800px；版本/Build、Clicks、Conversions、队列、磁盘、MySQL/ClickHouse 大小、Cache storage=redis、Uptime、CPU/RAM、Components 表（Name / CPU usage / Memory usage）。
- Black and White Lists 弹层：500px，Campaigns 下拉 + Cancel/Save。

### 3.8 登录页

- 背景 `#F5F5F5`；卡片约 `443×270`，白底，圆角 6，略偏上居中。
- 标题 Welcome! 22–24px；Username / Password 输入（带图标，36.8 高，圆角 6）；How to recover password 链接；Sign in 绿色整宽按钮。

---

## 4. 可复现命令

```bash
# 需显式传入 demo 登录 URL（含登录参数，禁止写入仓库）
export KEITARO_DEMO_URL='https://demo.keitaro.io/admin/?login=...&password=...'
# 列表/壳层/Campaign tabs（输出 tmp/parity-baseline）
node ops/scripts/dev/parity/capture-keitaro.mjs
# 登录页/对象创建弹层/Status/Postback/Filters
node ops/scripts/dev/parity/capture-keitaro-forms.mjs
```

> 采集为只读：不点击保存/删除/创建提交；仅打开表单和弹层。HAR 记录在 `tmp/parity-baseline/har/session.har`（含 demo 登录 query，禁止提交）。

---

## 5. 仍缺的证据（不阻塞 M6.1，但阻塞“100%”声明）

1. **存量 Campaign 编辑态**：demo 无 campaign；需用自建 staging 数据或旧截图复核。
2. **Loading / error / toast / 未保存提示 / 删除确认**：未捕获，需在自建数据上补。
3. **Landing/Offer 编辑态**：只捕获 Create；编辑态字段分组未验证。
4. **Create report 的维度/度量选择器展开态**：只捕获默认页。
5. **导出流程**：只捕获按钮，未捕获下拉/异步任务/Exported reports 结果。
6. **Keyboard/ARIA**：未做 axe/键盘路径基线；M6.5 前补。
