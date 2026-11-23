# 移动端响应式审查清单

> 补充 E2E 自动化测试的手动验证项。按 WCAG 2.1 AA 标准 + 移动端最佳实践。

## 自动化已覆盖（e2e/mobile.spec.ts）

- [x] 侧栏滑出/遮罩关闭
- [x] 搜索框隐藏（移动端）
- [x] 表格横滚
- [x] 触摸目标尺寸 ≥40px（接近 WCAG 48px 推荐）
- [x] 主题切换按钮可访问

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
| ColumnPicker 拖拽 | 移动端拖拽体验差 | P2 |
| 长表单滚动 | 弹窗内表单可能被键盘遮挡 | P2 |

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
