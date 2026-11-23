# 国际化实施方案（i18n Implementation Plan）

> 目标：补充中文/英文可切换，顶栏语言切换器 + Settings 语言配置 + localStorage 持久化。

## 1. 技术选型

**方案 A（推荐）：i18next + react-i18next**

优势：
- 行业标准（React 生态最成熟）
- 插件丰富（语言检测 / 命名空间 / 延迟加载）
- TypeScript 支持完善
- 60+ 文件 × 10 处文本 = 600+ 条目，成熟框架维护成本低

劣势：
- 增加 3 个依赖（~50 kB gzip）

**方案 B（轻量）：自实现字典 + Context**

优势：
- 零依赖
- 完全控制

劣势：
- 大型项目维护成本高（600+ 条目手动管理）
- 需自实现复数/插值/命名空间

**结论**：选方案 A（i18next），性价比最优。

---

## 2. 依赖安装

```bash
npm install i18next react-i18next i18next-browser-languagedetector
```

**包大小**（gzip）：
- i18next: ~7 kB
- react-i18next: ~6 kB
- i18next-browser-languagedetector: ~2 kB
- **总计**: ~15 kB（Entry chunk 当前 120 kB，仍有预算）

---

## 3. 目录结构

```
web/src/
├── lib/
│   └── i18n.ts          # 初始化配置
├── locales/
│   ├── zh-CN.json       # 简体中文词条
│   └── en-US.json       # 美国英语词条
├── components/
│   └── LanguageToggle.tsx  # 语言切换器（顶栏）
└── pages/settings/
    └── LanguageSettings.tsx  # Settings → Language 配置页
```

---

## 4. 核心配置（`web/src/lib/i18n.ts`）

```typescript
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import zhCN from "../locales/zh-CN.json";
import enUS from "../locales/en-US.json";

i18n
  .use(LanguageDetector) // 自动检测浏览器语言
  .use(initReactI18next) // React 绑定
  .init({
    resources: {
      "zh-CN": { translation: zhCN },
      "en-US": { translation: enUS },
    },
    fallbackLng: "zh-CN", // 默认中文
    detection: {
      // 检测顺序：localStorage → navigator
      order: ["localStorage", "navigator"],
      caches: ["localStorage"],
      lookupLocalStorage: "tc-locale", // 与主题 tc-theme 同约定
    },
    interpolation: {
      escapeValue: false, // React 已转义
    },
  });

export default i18n;
```

**入口引入**（`web/src/main.tsx`）：

```typescript
import "./lib/i18n"; // 在 ReactDOM.createRoot 之前
```

---

## 5. 组件改造示例

### Before（硬编码）

```typescript
// AppearanceSettings.tsx:19
{ value: "auto", label: "跟随系统", hint: "自动匹配操作系统的浅色/深色偏好，系统切换时实时联动。" }
```

### After（i18n）

```typescript
import { useTranslation } from "react-i18next";

export default function AppearanceSettings() {
  const { t } = useTranslation();

  const PRESETS = [
    { value: "auto", label: t("theme.auto.label"), hint: t("theme.auto.hint") },
    { value: "light", label: t("theme.light.label"), hint: t("theme.light.hint") },
    // ...
  ];
```

**词条文件**（`web/src/locales/zh-CN.json`）：

```json
{
  "theme": {
    "auto": {
      "label": "跟随系统",
      "hint": "自动匹配操作系统的浅色/深色偏好，系统切换时实时联动。"
    },
    "light": {
      "label": "浅色",
      "hint": "标准浅色（默认配色基线）。"
    }
  }
}
```

**英文词条**（`web/src/locales/en-US.json`）：

```json
{
  "theme": {
    "auto": {
      "label": "Follow system",
      "hint": "Automatically match your OS light/dark preference, with real-time updates."
    },
    "light": {
      "label": "Light",
      "hint": "Standard light mode (default color baseline)."
    }
  }
}
```

---

## 6. 语言切换器（顶栏）

```typescript
// web/src/components/LanguageToggle.tsx
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";

export function LanguageToggle() {
  const { i18n } = useTranslation();
  const currentLang = i18n.language;
  const isZh = currentLang.startsWith("zh");

  const toggle = () => {
    const next = isZh ? "en-US" : "zh-CN";
    i18n.changeLanguage(next);
  };

  return (
    <button
      type="button"
      aria-label={isZh ? "Switch to English" : "切换到中文"}
      title={isZh ? "切换语言" : "Switch language"}
      onClick={toggle}
      className="grid h-10 w-10 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
    >
      <span className="text-sm font-medium">{isZh ? "EN" : "中"}</span>
    </button>
  );
}
```

**集成到 AppShell.tsx**（顶栏右侧，ThemeToggle 旁边）：

```typescript
import { LanguageToggle } from "./LanguageToggle";

// AppShell.tsx:427
<div className="ml-auto flex items-center gap-1 pr-4">
  <LanguageToggle />
  <ThemeToggle />
  <HeaderMenu label="帮助" icon="help">
```

---

## 7. Settings 配置页（可选）

```typescript
// web/src/pages/settings/LanguageSettings.tsx
import { useTranslation } from "react-i18next";
import { RadioLine, SettingsShell, SettingsRow } from "./SettingsShell";

const LANGUAGES = [
  { value: "zh-CN", label: "简体中文", nativeName: "简体中文" },
  { value: "en-US", label: "English", nativeName: "English (US)" },
];

export default function LanguageSettings() {
  const { t, i18n } = useTranslation();

  return (
    <SettingsShell title={t("settings.language.title")} help="Language">
      <SettingsRow label={t("settings.language.label")} hint={t("settings.language.hint")}>
        <div role="radiogroup" aria-label="语言选择">
          {LANGUAGES.map((lang) => (
            <RadioLine
              key={lang.value}
              name="tc-language"
              value={lang.value}
              current={i18n.language}
              onChange={(v) => i18n.changeLanguage(v)}
            >
              {lang.nativeName}
            </RadioLine>
          ))}
        </div>
      </SettingsRow>
    </SettingsShell>
  );
}
```

**路由添加**（`web/src/main.tsx` 或路由配置文件）：

```typescript
{ path: "/settings/language", element: <LanguageSettings /> }
```

**导航菜单添加**（`AppShell.tsx` NAV 数组）：

```typescript
{
  kind: "group",
  label: "Settings",
  icon: "settings",
  children: [
    { label: "Main", to: "/settings/main" },
    { label: "Language", to: "/settings/language" }, // 新增
    { label: "Appearance", to: "/settings/appearance" },
    // ...
  ],
}
```

---

## 8. 翻译工作流

### 8.1 提取待翻译文本

**手动提取**（推荐，质量高）：

1. 逐文件遍历 `web/src/components/*.tsx` 和 `web/src/pages/**/*.tsx`
2. 找到所有硬编码中文字符串
3. 归类到命名空间（`theme` / `settings` / `nav` / `validation` / ...）
4. 生成 `zh-CN.json`

**半自动提取**（辅助工具，需人工校对）：

```bash
# 已实现的提取脚本（需改进：过滤注释 / 代码字符串）
node ops/scripts/dev/extract-i18n.mjs > web/src/locales/zh-CN-raw.json
# 人工清理后另存为 zh-CN.json
```

### 8.2 机翻 + 人工校对

```bash
# 机翻工具（示例，使用 OpenAI API / DeepL API）
node ops/scripts/dev/translate-i18n.mjs zh-CN.json en-US.json

# 人工校对关键术语：
# - Campaign → 广告系列（保持一致性）
# - Landing Page → 落地页
# - Affiliate Network → 联盟平台
# - Traffic Source → 流量来源
# - Conversion → 转化
```

### 8.3 组件替换

**批量替换模式**（正则 + 手动验证）：

1. 查找：`"(.*[一-龥].*)"` 或 `'(.*[一-龥].*)'`
2. 替换：`t("namespace.key")`
3. 提取 key 到 `locales/*.json`

**单文件改造清单**（60+ 文件，按优先级）：

| 优先级 | 文件 | 条目数估算 | 说明 |
|---|---|---|---|
| P0 | AppShell.tsx | ~30 | 导航菜单 / 顶栏 / 退出登录 |
| P0 | AppearanceSettings.tsx | ~15 | 主题档位 / 主色系 |
| P1 | ObjectList.tsx | ~20 | 表格列名 / 操作按钮 |
| P1 | ReportGrid.tsx | ~25 | 报表指标 / 筛选器 |
| P1 | EntityEditor.tsx | ~30 | 表单标签 / 验证错误 |
| P2 | Dashboard.tsx | ~15 | KPI 卡片 / 图表标题 |
| P2 | SettingsPage.tsx | ~20 | 各设置项标签 |
| P3 | 其他 40+ 文件 | ~450 | 长尾页面 / 提示文本 |

---

## 9. 测试策略

### 9.1 单元测试

```typescript
// web/src/lib/i18n.test.ts
import { renderHook } from "@testing-library/react";
import { useTranslation } from "react-i18next";
import "./i18n"; // 确保初始化

test("loads zh-CN by default", () => {
  const { result } = renderHook(() => useTranslation());
  expect(result.current.i18n.language).toBe("zh-CN");
  expect(result.current.t("theme.auto.label")).toBe("跟随系统");
});

test("switches to en-US", () => {
  const { result } = renderHook(() => useTranslation());
  result.current.i18n.changeLanguage("en-US");
  expect(result.current.t("theme.auto.label")).toBe("Follow system");
});
```

### 9.2 E2E 测试

```typescript
// e2e/i18n.spec.ts
import { test, expect } from "@playwright/test";

test("language toggle switches UI text", async ({ page }) => {
  await page.goto("/");
  
  // 默认中文
  await expect(page.locator("text=切换侧栏")).toBeVisible();
  
  // 切换到英文
  await page.click('[aria-label="Switch to English"]');
  await expect(page.locator("text=Toggle sidebar")).toBeVisible();
  
  // 刷新后持久化
  await page.reload();
  await expect(page.locator("text=Toggle sidebar")).toBeVisible();
});
```

---

## 10. 工作量估算

| 阶段 | 工作量 | 负责人 | 依赖 |
|---|---|---|---|
| 依赖安装 + 配置 | 0.5 天 | 开发 | 无 |
| P0 文件改造（AppShell / AppearanceSettings） | 1 天 | 开发 | 上一阶段 |
| P1 文件改造（ObjectList / ReportGrid / EntityEditor） | 1.5 天 | 开发 | 上一阶段 |
| P2-P3 文件改造（长尾 40+ 文件） | 2 天 | 开发 | 上一阶段 |
| 机翻 + 人工校对 | 1 天 | 翻译 | P0 完成后并行 |
| 测试 + 修复 | 0.5 天 | QA | 全部改造完成 |
| **总计** | **6.5 天** | | |

**关键路径**：依赖安装 → P0 改造 → P1 改造 → P2-P3 改造 → 测试

**并行路径**：机翻可在 P0 完成后提前开始

---

## 11. 风险与缓解

| 风险 | 影响 | 概率 | 缓解措施 |
|---|---|---|---|
| 翻译质量低 | 英文用户体验差 | 高 | 关键术语人工校对；内测邀请英文用户 |
| 遗漏未翻译文本 | 中英文混排 | 中 | E2E 截图对比；正则全量检查 |
| i18next bundle 增大 | Entry chunk 超 120 kB | 低 | 代码分割（按需加载翻译文件） |
| 动态文本（API 返回）| 后端返回中文无法翻译 | 中 | 后端国际化（不在前端范围） |

---

## 12. 示例实现（AppearanceSettings 页面）

见下文 `AppearanceSettings.i18n.tsx`（完整改造示例）

---

## 13. 验收标准

- [ ] 顶栏语言切换器可见且功能正常
- [ ] 切换语言后全部 UI 文本更新
- [ ] localStorage `tc-locale` 持久化生效
- [ ] 刷新页面后语言保持
- [ ] E2E 测试覆盖中英文切换
- [ ] 无硬编码中文残留（`grep "[一-龥]" web/src/**/*.tsx` 仅匹配注释）
- [ ] 英文翻译质量人工抽查通过（至少 50 条）

---

**方案作者**：Kiro (Claude Opus 5.5)  
**审核人**：待填  
**批准时间**：待填  
**执行状态**：待用户确认优先级后启动
