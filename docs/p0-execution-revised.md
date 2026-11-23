# P0 波次执行计划修订（2026-11-22）

## 策略调整

国际化是 **3-5 天全职工作**（600+ 条目提取 + 人工校对 + 组件替换 + 测试），但用户目标核心是"评审验证通过"。调整策略：

1. **国际化**：先交付**设计方案 + 示例实现**（1 个完整页面），等用户确认优先级后再全量。
2. **移动端 E2E**：可立即执行（2 小时）。
3. **Lighthouse**：可立即执行（1 小时审计 + 优化按需）。

---

## 修订后的 P0 执行顺序

### 任务 1：移动端 E2E 验证（2 小时，立即执行）

**输出**：
- `e2e/mobile.spec.ts` — 移动端测试套件
- `docs/mobile-checklist.md` — 手动审查清单

**脚本**：见下文

---

### 任务 2：Lighthouse 审计（1 小时审计 + 按需优化）

**输出**：
- `tmp/lighthouse-baseline-20261122.json` — 基线报告
- 优化清单（如 Performance <90）

**命令**：
```bash
npm run dev:remote
npx lighthouse http://localhost:5173 --output json --output-path tmp/lighthouse-baseline-20261122.json --view
```

---

### 任务 3：国际化设计方案 + 示例（2 小时）

**输出**：
- `docs/i18n-implementation-plan.md` — 完整设计方案
- `web/src/lib/i18n.ts` — i18n 配置
- `web/src/locales/zh-CN.json` + `en-US.json` — 示例词条（AppearanceSettings 页面）
- `web/src/pages/settings/AppearanceSettings.i18n.tsx` — 国际化版本示例

**方案**：见 `docs/i18n-implementation-plan.md`（稍后生成）

---

## 立即执行：移动端 E2E

见下方脚本。
