# Campaign 编辑器 UX 评审（以 /campaigns/41 为样本）

- 日期：2026-11-23
- 范围：`web/src/pages/EntityEditor.tsx`（campaign 分栏编辑器 + 通用 formBody）、`web/src/lib/entities.ts`（字段 helpText）、`CampaignLists` / `CampaignClickApi` / `InboundParametersEditor`
- 证据层级：本版为**代码静态评审**。线上 `p.isuyee.com/campaigns/41` 的 CDP 标签页处于 `/login?next=/`（会话失效），视觉/间距类条目标 `[未验证]`，待登录后截图补证。
- 交付形式：先审后改（用户 2026-11-23 选定）；本文不改代码。

## 0. 结论摘要

| 维度 | 评分 | 主要问题 |
|---|---|---|
| 文案呈现 | 4/10 | 长说明常驻输入框下沿；最长一条 ~430 字符；中英混排；开发者语言外泄到 UI |
| 字段命名 | 5/10 | `Domain ID`、`Parameters rows (JSON)`、`S2S postbacks rows (JSON)` 暴露实现细节 |
| 交互逻辑 | 6/10 | Tab 分组合理；但 label 包裹输入，后续加 `?` 触发器有点击穿透风险 |
| 一致性 | 5/10 | 同类帮助文字用 `<p>` / `<span>` 两套写法共 26+ 处；无统一 HelpTip 组件 |
| 可达性 | 6/10 | 有 aria-label/sr-only 基础；帮助文字未用 `aria-describedby` 关联输入 |

整体 **5.5/10**：功能完整度高（对齐 Keitaro 字段），但"说明文字=常驻段落"是主要视觉噪声源。

## 1. 文案呈现（用户提出的示例，及举一反三）

### 1.1 现状证据

| 字段 | 文案长度 | 位置 |
|---|---|---|
| `bind_visitors` | ~430 字符 | entities.ts campaigns 段，渲染于 EntityEditor.tsx:2036 |
| `cost_model` | ~280 字符 | 同上 |
| campaign fallback offer | ~110 字（中文） | EntityEditor.tsx:2038 硬编码 |
| `cost_auto` / `cookies_ttl` / `token` | 90–110 字符 | entities.ts |
| `state` | 中文一句 | entities.ts |

渲染方式统一为 `<label>` 内：标签 → 输入框 → `text-xs muted` 段落（EntityEditor.tsx:2033-2042）。

### 1.2 行业共识（采纳的判据）

1. **常驻 helper text 只保留"填写所必需、且一行内"的信息**：格式/单位/默认值（例：`Leave blank for 24 hours`）。Material Design、Atlassian、GOV.UK 均如此。
2. **解释性/背景性说明 → `?` 图标触发的 toggletip**（hover 与 click/focus 均可打开，Esc 关闭）。注意：纯 hover tooltip 在触屏不可用，且 WAI-ARIA 规定 tooltip 不应承载必要信息；"?" 帮助应按 *toggletip* 模式实现。
3. **超长说明（> ~200 字符或含多段逻辑）不进气泡**：气泡只放 1–2 句摘要 + "Learn more" 打开文档/侧栏帮助。项目已有 `useHelp()` 帮助面板（EntityEditor.tsx:1194），可直接复用。
4. **错误/校验信息仍放输入框下沿**，不得折叠进 `?`（与帮助文字分轨）。

### 1.3 分级处置建议

| 级别 | 规则 | 适用字段 |
|---|---|---|
| A 常驻下沿 | ≤ 1 行、关乎如何填写 | `cookies_ttl` 缩为 "Seconds. Blank = 24h" |
| B `?` toggletip | 1–3 句解释 | `cost_auto`、`state`、`token`、fallback offer、`send_se_referrer` 等勾选项 |
| C toggletip 摘要 + Learn more → 帮助面板 | 长逻辑说明 | `bind_visitors`、`cost_model` |
| D 删除 | 开发者/工单语言 | 见 1.4 |

### 1.4 开发者语言外泄（应删除或改写）

- EntityEditor.tsx:1846 "Runtime delivery … is tracked by #104 S3; the current build routes it through HTML until then." —— Issue 号不应出现在产品 UI。
- EntityEditor.tsx:1756 "Stored as JSON rows {name,value} (max 50) … matching Keitaro." —— 存储格式与对标对象不是用户关心的。
- `token` "Retained for existing API records" —— 可保留含义，但移入 toggletip。

### 1.5 语言一致性

同一页面中文（`state`、fallback offer）与英文（其余）混排。建议：界面主语言统一英文（与 Keitaro 对标口径一致），或引入 i18n 字典后整体切换；不应逐条混用。**需用户决定**。

## 2. 字段命名

| 现标签 | 问题 | 建议 |
|---|---|---|
| `Domain ID` | 实际是下拉选择域名 | `Domain` |
| `Default offer ID` | 同上 | `Default offer` |
| `Parameters rows (JSON)` | 用户编辑的是表格行 | `Parameters` |
| `S2S postbacks rows (JSON)` | 同上 | `S2S postbacks` |
| `Cookies TTL (seconds)` | 单位放标签 OK | 保留，或输入框加后缀 `sec` |

## 3. 交互逻辑

1. **label 包裹输入（2033 行）**：若把 `?` 按钮放进 `<label>`，点击 `?` 会把焦点转给输入框、checkbox 会被切换。HelpTip 触发器必须放在 label 元素**之外**（label 行改为 `<div>` 标题行 + `htmlFor` 关联），或在触发器上 `preventDefault`。前者更干净。
2. **Tab 分组**（General / Lists / Tracking / Parameters / S2S postbacks / Notes）与 Keitaro 一致，保留。建议在 Tab 上显示校验错误红点（目前错误只在保存时顶部提示）`[未验证]`。
3. **左表单 400px + 右 Flows 面板**：符合 Keitaro 布局；窄屏下的折叠行为 `[未验证]`。
4. **未保存离开提示**：未检出 `beforeunload`/路由阻断 —— 编辑器长表单的行业标配，建议补 `[待查证]`。
5. **Delete 用 `window.confirm`**（footer）：可用，但与站内 Modal 风格不一致，P3。

## 4. 视觉布局 `[未验证，待截图]`

- `space-y-5` 字段间距 + 每字段下方 2–4 行 muted 文案 → General 页纵向过长、扫读困难（推断）。改造后预计 General 页高度下降 30% 以上，可作为验收观测项。
- `?` 图标规格建议：14–16px，`--tc-muted` 色，hover 变 `--tc-text`；紧随标签文字右侧 4px；可点击热区 ≥ 24×24（WCAG 2.2 SC 2.5.8）。

## 5. 可达性

- 帮助文字应通过 `aria-describedby` 关联到输入（toggletip 关闭时也能被读屏读到摘要）。
- toggletip：`<button aria-label="Help: {字段名}" aria-expanded>`，内容 `role="status"` 或 popover；Esc 关闭；焦点不陷入。

## 6. 实现选型（需用户确认）

**事实更正**：`package.json` 中**没有** `@radix-ui/*` 依赖，此前"Radix 已有依赖"的选项描述不成立。

| 方案 | 优点 | 代价 |
|---|---|---|
| A. 自研 `HelpTip` 组件（原生 Popover API + CSS anchor 定位/回退绝对定位） | 零新依赖；完全控制 toggletip 行为 | 需自写定位/边界翻转，~120 行 + 测试 |
| B. 新增 `@radix-ui/react-popover`（不是 Tooltip） | 定位/焦点管理成熟 | 新依赖（须计划注明、pin 版本、bundle 预算 #81 已紧张） |

说明：Radix **Tooltip** 官方定位为 hover/focus 提示，触屏不开、不适合 `?` 帮助；若走 Radix，应选 **Popover**。推荐 **A**（bundle 预算紧 + 无新依赖原则），B 为备选。

## 7. 改造计划（3 条核心建议，按优先级）

1. **P1 — 统一 `HelpTip` + 文案分级**：新增 `web/src/components/HelpTip.tsx`；`FieldConfig` 增 `hint`（A 级常驻短句）与 `help`（B/C 级 toggletip）、可选 `helpTopic`（C 级 Learn more）；改 formBody 渲染（2033、1802 两处）与 campaign 硬编码 fallback 文案；删除 1.4 所列开发者语言。
2. **P2 — 字段命名清理**（第 2 节表格），注意 e2e 选择器按 label 文本定位的用例需同步。
3. **P2 — 交互补齐**：Tab 错误红点、未保存离开提示。

### 验收与度量

| 指标 | 阈值 | 测量 |
|---|---|---|
| campaign 编辑器常驻 muted 帮助段落数 | General tab ≤ 1 | 单测/e2e 计数 `[data-testid=campaign-editor] .text-xs` |
| HelpTip 交互 | hover、click、键盘 Enter 均打开；Esc 关闭 | vitest + Playwright 用例 |
| 可达性 | axe 无新增 violation | 现有 `@axe-core/playwright` |
| 控制台 | error 0 | e2e 采集 |
| 回归 | lint / typecheck / unit / 相关 e2e 全绿 | `npm run lint && npm run typecheck && npm test` |

回滚：单 PR，纯前端改动，revert 即回滚，无迁移。

## 8. 用户决策（2026-11-23）

1. HelpTip：**自绘 SVG 图标 + 自研 toggletip**（方案 A，无新依赖）。
2. 界面语言：**中英切换**。事实：仓库已有 react-i18next 框架（commit 4da8d2a，`web/src/lib/i18n.ts`，zh-CN/en-US，默认 zh-CN），迁移进度 1/234 文件；本次 campaign 编辑器文案（label/hint/help）直接走 `t()` 键，不另起字典。
3. 预览域 `keitaro.isuyee.com`：见第 9 节。

## 9. 预览环境取证（2026-11-23）

- `https://keitaro.isuyee.com/campaigns/41` 编辑器渲染错误：`["entity","campaigns","41"] data is undefined` + Retry，左侧表单不出现。
- 同源请求 `/api/admin/campaigns/41`、`/api/admin/campaigns?limit=3`、`/api/me` **全部**返回同一体 `{"ok":true,"rows":[],"items":[],"total":0,...}`（HTTP 200，未带 Bearer token 也 200）→ 该域绑定的 Worker 对 `/api/*` 是通配桩，不是本仓 API。
- 本仓 `wrangler.jsonc` 只声明 `p.isuyee.com`；`keitaro.isuyee.com` 不在仓库配置中 `[来源未知]`。
- 结论：该预览域无法承载视觉评审（无真实 campaign 数据）；视觉条目仍 `[未验证]`。
- 附带缺陷（P3）：`getEntity` 直接 `return data.row`，响应缺 `row` 时 react-query 抛内部报错文案 `data is undefined`，应在客户端校验响应形状并给用户可读错误。

## 10. 本地实测基线（改造前，2026-11-23）

- `npm run dev:remote` 本机实测：`/api/health` 每次约 21s 返回 `degraded / db=unreachable`，未能连远端 D1（与 local-remote-development.md 同日记录一致）。改用本地模式。
- 环境：`vite dev --mode offline`（本地 D1，schema 1.59.0）；本地种子 offer#1 / source#1 / campaign#1（含 cost_auto、bind_visitors=sl、parameters、s2s_postbacks）；Edge 1440×900 截图存 `tmp/ux-review-41/before/`（不入库），脚本 `tmp/ux-review-41/cap2.mjs`。

| Tab | 表单高度 px | 常驻说明段落（>15 字符） | 说明总字符 |
|---|---|---|---|
| General | 1715 | 6 | 1000 |
| Tracking | 1441 | 4 | 387 |
| Lists | 639 | 4 | 225 |
| Parameters | 496 | 1 | 165 |
| S2S postbacks | 461 | 0 | 0 |
| Notes | 237 | 0 | 0 |

控制台：2 条 error（一次 502、一次 404 资源加载），待定位。

### 截图确认（原 `[未验证]` 转已验证，并新增）

1. 已验证：General 页 `Bind visitors` 说明占 7 行、`Cost model` 占 5 行。
2. 已验证：中英混排——侧栏菜单中文，表单标签英文；`Status` 说明、默认 Offer 兜底说明、Tracking 链接说明、"生成跟踪链接"按钮为中文。
3. 已验证：`Domain ID` / `Default offer ID` 标签下实际显示域名 / Offer 名称。
4. 新增：400px 左栏放不下 6 个 Tab，`S2S postbacks`、`Notes` 折到第二行；无 Flow 时右侧大面积留白。建议左栏加宽到约 480px，或 Tab 溢出改横向滚动。
5. 新增：勾选框标签单独占一行放在勾选框上方（Send se_referrer、Cost auto 等）；惯例是勾选框在左、文字在右同一行，点文字可切换。
6. 新增：Click API 整块（按钮、端点、curl 示例）嵌在 General 末尾，拉长主表单；建议改为可折叠区或独立 Tab。
7. 新增：Tracking 页 30 个 `{sub_id_N}` 勾选框平铺，建议默认折叠为"Sub IDs（已选 n）"。
8. 新增：Tracking 页常驻 "Loading base tracking link…"，需确认是否加载卡住。
