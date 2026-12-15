# 移动端响应式审查清单

> 补充 E2E 自动化测试的手动验证项。基线：WCAG 2.2 AA（目标尺寸 2.5.8 最小 24×24 CSS px，含间距例外）；
> 44×44 为 WCAG 2.2 AAA 2.5.5 / Apple HIG 44pt 建议，Material 建议 48dp；本项目门禁口径为 36px，移动目标向 44px 收口。

## 自动化已覆盖

### e2e/mobile.spec.ts

- [x] 移动端侧栏初始隐藏 / 切换按钮 `aria-expanded` 与 `inert` 状态（2026-12-15 #1550 恢复）
- [x] 全局搜索入口可打开并聚焦 Spotlight 搜索框（移动端/平板）
- [x] 移动端实体列表默认渲染且页面无横向溢出（#1541 起断言页面零横滚 + 表格在自身容器内横滚）
- [x] 弹窗宽度 ≤ 375px（ConversionTypes 弹窗）
- [x] 375×812 / 390×844 / 320×720 三档视口下：实体列表、Clicks 日志、导出报表、Dashboard 的页面零横向溢出（#1541）
- [x] 三档视口下：工具栏按钮/输入/日期/刷新/列设置、行内操作图标、批量栏按钮、分页控件、行选择整格命中盒均 ≥44px；原生复选框可见尺寸 ≥24px（#1541）
- [x] 三档视口下：实体列表操作列 `data-pinned="right"` 固定右侧，行导出按钮始终位于视口内（#1541）
- [x] 长自定义日期范围：标签截断且 `title` 保留全文，按钮不撑出视口（#1541）
- [x] 三档视口下：Clicks 日志列选择器面板在视口内，列表行 ≥44px 且无 `touch-action:none`；行内复选框 ≥24px；重排按钮 ≥44px（#1541）
- [x] 200% 缩放等效视口（640×400）：Dashboard / Campaigns / Clicks / Exported reports 可重排、无横向溢出、关键控件不丢；日志页头保持单行且快捷筛选折叠进 Filters（#1541）
- [x] 粗指针（`(pointer: coarse)` + touch）：表头拖拽不抢滚动；表头拖拽握柄与列宽握柄隐藏；列选择面板内左右移按钮 ≥44px 完成重排（#1541）
- [x] light / soft / dark / dark-hc 四主题下 390px 实体列表工具栏触控尺寸与零溢出一致（#1541）
- [x] AppShell 顶栏按钮与侧栏导航行移动端命中高度 44px（桌面导航行保持 40px；#1541）

### e2e/design-system-audit.spec.ts

- [x] 320×720 / 375×812 / 390×844 / 640×400（200% zoom）/ 1280×800 下 `/`、`/campaigns`、`/offers`、`/reports/clicks`、`/trends` 零横向溢出与流式标题字号（#1541 扩充视口矩阵）

### e2e/click-log.spec.ts · campaigns-page.spec.ts · overlay-contract.spec.ts · column-order.spec.ts

- [x] 1280×800 且侧栏展开时 Clicks 日志页头保持单行，快捷筛选 Select 高度 ≥36px（#1541）
- [x] 768×1024 下 Clicks 日志页头折叠快捷筛选为两行、无横向溢出（#1541）
- [x] 390px 实体列表操作列固定右侧且无 `data-pinned=left`（#1541；原断言保留）
- [x] 列序拖拽（桌面鼠标）与列选择器 Alt+方向键 / 左右移按钮回归（#1541 后列选择器新增按钮，原拖拽与键盘路径不变）
- [x] 嵌套 DateRange 浮层焦点/Escape 契约（#1544/#1545，保持）

## 手动审查项（需真机或 Chrome DevTools）

### 1. 弹窗全屏化
- [ ] Modal 组件在移动端宽度 ≤ 视口（375px）
- [ ] 弹窗内容可滚动（长表单/列表）
- [ ] 关闭按钮位置固定且易点击

**验证方式**：
```bash
npm run dev:remote
# Chrome DevTools → Toggle device toolbar → iPhone SE
# 打开任意弹窗（PostbackModal / StatusModal / BlackWhiteListsModal）
```

### 2. 表格响应式
- [ ] ObjectList / ReportGrid 在移动端可横滚
- [ ] 固定列（如操作列）在滚动时保持可见
- [ ] 表头不溢出视口

**验证方式**：
访问 `/campaigns` / `/reports/clicks`，左右滑动表格

### 3. 字体缩放
- [ ] 浏览器字体缩放到 200% 时布局不破坏
- [ ] 文本不被截断
- [ ] 按钮/输入框仍可点击

**验证方式**：
```
Chrome → Settings → Appearance → Font size → Very large (200%)
```

### 4. 横屏模式（iPad / 手机横屏）
- [ ] 侧栏在横屏时显示（768px 断点生效）
- [ ] 内容不被侧栏遮挡
- [ ] Dashboard 图表适应横屏宽度

**验证方式**：
Chrome DevTools → iPad / iPhone 12 Pro Max 横屏

### 5. 触摸交互
- [ ] 下拉菜单（Dropdown）可点击打开/关闭
- [ ] 日期范围选择器（DateRange）在移动端可用
- [ ] 拖拽列（ColumnPicker）在移动端禁用或改为点选

**验证方式**：
真机测试或 Chrome DevTools 触摸模拟

### 6. 输入框聚焦
- [ ] 输入框聚焦时页面不跳动
- [ ] 虚拟键盘弹出时表单仍可见
- [ ] Tab 键顺序合理

**验证方式**：
真机测试（iOS Safari / Android Chrome）

### 7. 图片/图标
- [ ] 品牌 logo 在移动端缩放合适
- [ ] 图标（Icon 组件）大小 ≥24px
- [ ] SVG 图标不模糊

**验证方式**：
检查 `AppShell.tsx:344` logo / `Icon` 组件使用处

### 8. 性能
- [ ] 首屏渲染 < 3s（移动 4G 网络模拟）
- [ ] 滚动流畅（60fps）
- [ ] 无内存泄漏（长时间使用）

**验证方式**：
Chrome DevTools → Performance → 录制移动端操作

---

## 已知问题（待修复）

| 项 | 现状 | 优先级 |
|---|---|---|
| Modal 宽度 | max-w-2xl（672px）可能超出小屏 | P1 |
| ColumnPicker 拖拽 | 触摸端已降级为列选择面板内 44px 左右移按钮（#1541）；桌面鼠标拖拽/Alt+方向键保留 | 已收口（真机手感待人工复核） |
| 长表单滚动 | 弹窗内表单可能被键盘遮挡 | P2 |
| 日志表头拖拽 | 移动端隐藏表头拖拽握柄与列宽握柄（列重排走列选择器按钮）；桌面保留整表头拖拽与 24px 列宽命中区 | 已收口（#1541） |
| FilterDialog 内日期按钮 | 原 32px 内联 `minHeight:32` 已由全局移动端 `.tc-select { min-height: 44px !important }` 兜底（#1541）；多行自定义范围仍按内容自然增高 | 已收口（真机手感待人工复核） |

---

## 修复示例

### Modal 移动端全屏化

```tsx
// Modal.tsx（假设路径）
<div
  role="dialog"
  className={[
    "fixed inset-x-4 top-20 z-50 rounded-md bg-[var(--tc-surface)]",
    "max-w-2xl mx-auto", // 桌面
    "max-md:inset-4 max-md:max-w-none", // 移动端全屏
  ].join(" ")}
>
```

### ColumnPicker 移动端改点选

```tsx
// ColumnPicker.tsx
const isMobile = window.innerWidth < 768;

{isMobile ? (
  <button onClick={() => toggleColumn(col.key)}>
    {col.visible ? "✓" : ""} {col.label}
  </button>
) : (
  <DragHandle {...draggableProps} />
)}
```

---

**审查人**：待填（手动测试后签名）  
**完成时间**：待填  
**通过标准**：手动审查项全部勾选 + 已知问题全部修复或豁免
