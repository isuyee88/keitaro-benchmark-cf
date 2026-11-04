# UI Tokens（live Keitaro demo 实测）

> 来源：`tmp/parity-baseline/dom/tokens.json` 与各页 DOM JSON，Playwright `getComputedStyle` / `getBoundingClientRect`。
> 视口：1280×720（1440×900 另测）。采集日：2026-11-04。参考版本：`11.1-beta.5` / `11.2.0-beta.76-2026-03-20-00:41:03`。
> 规则：标 `[未验证]` 的值不得直接写进实现；实现时优先复用下列 token，不另造近似值。

---

## 1. 布局（Layout）

| Token | 值 | 证据 |
|---|---|---|
| `--topbar-h` | `44px` | `.navbar` box `1280×44` |
| `--topbar-bg` | `#2C2C2E`（`rgb(44,44,46)`） | computed background-color |
| `--sidebar-w` | `240px` | `nav`/sidebar box `240×676`，y=44 |
| `--sidebar-bg` | `#FFFFFF` | computed |
| `--sidebar-border` | `1px solid #E0E0E0`（`rgb(224,224,224)`） | computed border-right |
| `--sidebar-pad` | `16px 8px` | computed padding |
| `--nav-item` | `223×40`，padding `8px`，radius `6px` | 1280 视口测量；223 = 240 − 2×8 − 1 border |
| `--nav-gap` | `0`（列表项紧排） | DOM 几何 |
| `--content-x` | `240px`；标题 x=`256px`（左留白 16） | heading box |
| `--content-pad` | `16px` | 标题/内容区几何 |
| `--content-bg` | `#FFFFFF` | computed |
| `--content-title-margin` | `0 16px 8px 0` | computed |
| `--table-row-h` | `36px` | 列表页行高 |
| `--table-header-h` | `约 37px`（`#FAFAFA`） | 截图/DOM |

断点：仅验证 1280×720、1440×900。≤1024 折叠行为 `[未验证]`。

---

## 2. 色彩（Color）

| Token | 值 | 用途 |
|---|---|---|
| `--text-primary` | `#212121`（`rgb(33,33,33)`） | 正文、标题 |
| `--text-secondary` | `#6D7174`（`rgb(109,113,116)`） | 表头、次要文字 |
| `--text-placeholder` | `#9E9E9E`（`rgb(158,158,158)`） | 搜索占位 |
| `--topbar-search-bg` | `#424242`（`rgb(66,66,66)`） | 顶栏搜索 |
| `--border` | `#E0E0E0`（`rgb(224,224,224)`） | 侧栏、分隔线、输入 |
| `--surface-muted` | `#FAFAFA` | 表头背景（实测）；旧截图取样 `#F5F5F5` 为近似 |
| `--surface-active` | `#F5F5F5`（`rgb(245,245,245)`） | 侧栏激活项、hover |
| `--primary` | `#65C367` | 主按钮、品牌绿 |
| `--link` | `#1E88E5`（旧取样 `#1E93EB`） | 文本链接；以 computed 为准 |
| `--focus-border` | `#64B5F6`（`rgb(100,181,246)`） | 输入聚焦边框 |
| `--danger` | `[未验证]` | 未捕获错误/删除态取色 |
| `--overlay` | `rgba(0,0,0,0.4)` | Modal 遮罩（截图取样，`[未验证]` computed） |

### 2.1 KPI 七色（Dashboard）

| 指标 | 色值 |
|---|---|
| Clicks | `#417DDC` |
| UC (campaign) | `#8B53E5` |
| Conv. | `#E24B71` |
| Cost | `#E5BE00` |
| Revenue (confirmed) | `#DE6100` |
| Profit/Loss (confirmed) | `#0EB0A8` |
| ROI (confirmed) | `#22A4D4` |

KPI 块约 `136×52`，radius `6`，白字，两行（标签/数值）。

---

## 3. 字体（Typography）

| Token | 值 |
|---|---|
| `--font-sans` | `Roboto, Helvetica, Arial, sans-serif`（允许替换为系统栈，字号/字重/行高不变） |
| `--font-size-body` | `16px` |
| `--font-weight-body` | `400` |
| `--line-height-body` | `约 24px` `[未验证]`（DOM 未单独取样） |
| `--font-size-h1` | `28px` |
| `--font-weight-h1` | `500` |
| `--line-height-h1` | `30.8px`（1.1） |
| `--font-size-nav` | `14px` |
| `--font-size-table-header` | `13px` |
| `--font-size-table-cell` | `14px` `[未验证]`（截图估算） |
| `--font-size-label` | `14px` `[未验证]` |

---

## 4. 控件（Controls）

| Token | 值 |
|---|---|
| `--input-h` | `36.8px` |
| `--input-radius` | `6px` |
| `--input-border` | `1px solid #E0E0E0` |
| `--input-padding` | `6px 12px` |
| `--input-bg` | `#FFFFFF` |
| `--input-focus-border` | `1px solid #64B5F6` |
| `--button-primary-bg` | `#65C367` |
| `--button-primary-fg` | `#FFFFFF` |
| `--button-primary-h` | `36.8px`（Create 按钮实测 72.6×36.8） |
| `--button-radius` | `6px` `[未验证]`（与输入一致的截图推断） |
| `--search-w` | `384px`，`--search-h` `32px`，radius `6` |
| `--modal-w-lg` | `800px`（Offer/Flow/Status/Filters/Postback） |
| `--modal-w-sm` | `500px`（Black and White Lists） |
| `--login-card` | `约 443×270`，radius `6`，白底，页面底 `#F5F5F5` |

> Modal 宽度来自截图量取，不是 DOM computed（采集脚本的 dialog 选择器命中了全屏遮罩）；实现前若要像素级，需补一次精确 selector 采集。

---

## 5. 间距与圆角

| Token | 值 |
|---|---|
| 基础刻度 | `4px`（由 8/12/16/24 反推）`[未验证]` |
| 顶栏水平 padding | `16px` |
| 侧栏项内 padding | `8px` |
| 内容左留白 | `16px` |
| 表单行距 | 约 `16px` `[未验证]` |
| 卡片/输入 radius | `6px` |
| 表格 radius | 近直角（`0`） |
| 阴影 | `[未验证]`（Modal 阴影未取 computed） |

---

## 6. 图标与品牌

- 侧栏/顶栏图标为 24px 线性图标；不复用 Keitaro 图标资产，使用开源等价图标。
- 品牌字标不复制；仅保留同尺寸品牌位。
- OS/浏览器/Bot 列使用等价 logo 或文字徽标；不复制受版权素材。

---

## 7. 与旧 token 表的差异（实现时必须用本表）

| 项 | 旧值 | 实测值 |
|---|---|---|
| 侧栏宽 | 239px | **240px** |
| 顶栏搜索 | 390×28 | **384×32** |
| 主色链接 | `#1E93EB` | **`#1E88E5`** |
| 标题字重 | 600 | **500** |
| 表头底色 | `#F5F5F5` | **`#FAFAFA`**（激活块仍是 `#F5F5F5`） |
| 输入高 | 未记 | **36.8px** |
| Campaign tabs | 6 个（含 Integrations） | **5 个**：General/Tracking/Parameters/S2S postbacks/Notes（Integrations 是一级导航，不是 tab） |
