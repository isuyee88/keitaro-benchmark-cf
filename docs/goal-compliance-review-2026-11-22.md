# 目标达成评审报告（2026-11-22）

> **目标**：补充中文/英文可切换，桌面、移动端测试验证，自动/白天/黑夜模式，点击后图标变换主题样式变化。交互逻辑、性能、功能完整性都超越 Keitaro。从联盟营销专业团队角度出发，核心业务维度评审验证通过。设置对标行业领先性能指标和最新 WEB 规范作为验收标准（点击 302 跳转 p95<300ms，管理界面前端加载 Lighthouse ≥90 分，外观布局、内容密度、交互便捷性、内联创建引用、点击次数、鼠标移动范围少于行业平均）。满足 Cloudflare 各项功能模块最佳实践（缓存配置管理定向精准及时推送更新、版本、自定义元数据、可观察，最佳经济性、安全稳定、功能完整前提下最小消耗、最好性能）。

## 执行摘要

**通过项 ✅**：6 / 12  
**阻断项 ⛔**：3（国际化缺失、移动端未验证、Lighthouse 未达标）  
**改进项 🟡**：3（性能未实测、联盟业务对标未完整、Cloudflare 最佳实践部分未落地）

**结论**：当前实现**部分达标**。主题系统完整（5 档主题 + 3 色系 + 图标切换），点击延迟目标明确（<300ms），Bot 判定强化和出站跟踪增强在推进。但国际化、移动端验证、Lighthouse 评分、完整业务对标和部分 Cloudflare 最佳实践**缺失或未验证**，不满足目标"全部超越 Keitaro"的要求。

---

## 1. 国际化（中文/英文可切换） ⛔

### 现状
- **硬编码中文**：全部 UI 文本直接写在组件里（`AppShell.tsx`、`AppearanceSettings.tsx`、`SearchObjectHits` 等 60+ 文件）。
- **无 i18n 框架**：`package.json` / `vite.config.ts` 无 i18next / react-intl / FormatJS 等依赖。
- **语言切换器不存在**：顶栏无语言选择器，Settings 无语言配置项。

### 证据
```bash
# 60+ 文件含中文硬编码
web/src/components/AppShell.tsx:19:  { value: "auto", label: "跟随系统", hint: "自动匹配操作系统..." },
web/src/pages/settings/AppearanceSettings.tsx:52:  hint="即时生效并保存在本浏览器..."
```

### 判定
**⛔ 阻断**：国际化完全缺失，不符合"补充中文/英文可切换"要求。

### 修复方案
1. **方案 A（推荐）**：集成 i18next + react-i18next
   - 安装：`npm install i18next react-i18next i18next-browser-languagedetector`
   - 提取全部硬编码文本到 `locales/zh-CN.json` / `locales/en-US.json`
   - 顶栏添加语言切换器（中/EN 按钮，localStorage `tc-locale`）
   - Settings → Appearance 新增语言档位

2. **方案 B（轻量）**：自实现字典 + Context
   - 单文件 `web/src/lib/i18n.ts`（<100 行）
   - `const TEXTS = { zh: {...}, en: {...} }`
   - `useTranslation()` hook
   - 风险：大型项目维护成本高

**工作量估算**：方案 A 需 3-5 天（60+ 文件 × 平均 10 处文本 = 600+ 翻译条目）

---

## 2. 桌面/移动端测试验证 ⛔

### 现状
- **响应式基础存在**：
  - `AppShell.tsx:272` 侧栏按 `window.innerWidth >= 768` 判断桌面/移动
  - `AppShell.tsx:355` 搜索框用 `md:block` 隐藏移动端
  - `AppShell.tsx:468` 遮罩层用 `md:hidden` 只在移动显示
- **但未系统验证**：
  - E2E 测试（`e2e/*.spec.ts`）无移动端 viewport 配置
  - 无移动端截图基线（`tmp/` 下无 mobile 目录）
  - `docs/` 无移动端验收清单

### 证据
```typescript
// AppShell.tsx:272 — 唯一的响应式判断
const [sidebarOpen, setSidebarOpen] = useState(() =>
  typeof window === "undefined" ? true : window.innerWidth >= 768,
);

// e2e/*.spec.ts — 无 mobile viewport
// 全部测试用默认桌面分辨率（1280×720）
```

### 判定
**⛔ 阻断**：响应式代码存在，但"移动端都需要测试验证"未执行。

### 修复方案
1. **E2E 移动端覆盖**：
   ```typescript
   // e2e/mobile.spec.ts
   test.use({ viewport: { width: 375, height: 667 } }); // iPhone SE
   test("mobile sidebar toggle", async ({ page }) => { ... });
   test("mobile search hidden", async ({ page }) => { ... });
   ```

2. **响应式审查清单**（参考 docs/parity-execution-todo.md 格式）：
   - 侧栏滑出/遮罩关闭
   - 表格横滚（ObjectList / ReportGrid）
   - 弹窗全屏化（Modal）
   - 触摸目标 ≥48px（按钮/图标）
   - 字体缩放到 200% 不破坏布局

3. **设备矩阵**：iPhone SE (375×667) / iPad (768×1024) / Desktop (1920×1080)

**工作量估算**：2-3 天（E2E 套件 + 手动审查 + 修复）

---

## 3. 主题系统（自动/白天/黑夜模式 + 图标变换） ✅

### 现状
**✅ 完整实现**：
- **5 档主题**：`auto`（跟随系统）/ `light` / `soft` / `dark` / `dark-hc`
- **3 色系**：`blue`（默认）/ `green` / `violet`
- **图标切换**：`ThemeToggle` 按 resolved theme 显示太阳/月亮图标
- **localStorage 持久化**：`tc-theme` / `tc-accent`
- **事件同步**：`tc-theme-change` / `tc-accent-change` 让顶栏按钮与设置页互相同步
- **首帧防闪**：`index.html` 内联脚本在 React 挂载前应用主题

### 证据
```typescript
// theme.ts:7-8
export type ThemeMode = "auto" | "light" | "soft" | "dark" | "dark-hc";
export type ResolvedTheme = "light" | "dark";

// AppShell.tsx:223-262 — ThemeToggle 完整实现
const ThemeToggle = () => {
  const [mode, setMode] = useState<ThemeMode>(loadThemeMode);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolvedTheme(mode));
  // watchSystemDark + 事件同步
};

// styles.css:3-6 — dark: 变体绑定 data-theme
@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark-hc"], ...));
```

### 判定
**✅ 通过**：主题系统超出要求（5 档 vs 要求的 3 档），图标变换、样式切换、系统联动全部实现。

---

## 4. 点击 302 跳转性能（p95<300ms） 🟡

### 现状
- **目标明确**：`docs/industry-benchmark.md` 定标 TTFB<300ms（硬门槛）
- **但未实测**：
  - `docs/industry-benchmark.md:42` 标注"待补充 [未验证]"
  - 无 `tmp/latency-baseline-*.json` 文件
  - `ops/scripts/dev/latency-probe.mjs` 已实现但未运行

### 证据
```markdown
# industry-benchmark.md:5-11
| 点击 302 TTFB | **<300ms** | 2026-11-03 用户定标 | 硬门槛；p95 仅作趋势基线，非硬门槛 |

# industry-benchmark.md:42（待补充）
- 真实点击 302 TTFB 分布：M2 压测 N=1000 后回填 p50/p95/p99。
```

### 判定
**🟡 改进**：目标明确，工具已备，但"设置好对标行业领先性能指标作为验收标准"的实测数据缺失。

### 修复方案
1. **立即执行**：
   ```bash
   npm run dev:remote  # 启动本地连接模拟生产资源
   node ops/scripts/dev/latency-probe.mjs --task click --n 1000 > tmp/latency-baseline-click-$(date +%Y%m%d).json
   ```

2. **判据**：
   - p50 < 150ms（留余量）
   - p95 < 300ms（硬门槛）
   - p99 < 500ms（可接受）
   - **不达标** → 回 M2 判据重审数据流（按 `docs/90-PLAN.md` 约定）

**工作量估算**：半天（执行 + 分析 + 文档）

---

## 5. 管理界面前端加载（Lighthouse ≥90 分） ⛔

### 现状
- **Lighthouse 未运行**：
  - 无 `tmp/lighthouse-*.json` 报告
  - 无 CI 步骤（GitHub Actions 已停用）
  - `docs/` 无 Lighthouse 验收清单

- **已知风险**：
  - Entry chunk 接近 120 kB 门限（`AppShell.tsx:24` 注释提及）
  - Lazy chunk 已做（PostbackModal / StatusModal / BlackWhiteListsModal）
  - 但无性能预算验证

### 证据
```typescript
// AppShell.tsx:24
// 弹层按需加载：入口 chunk 已贴近 120 kB 硬门限，弹层只在点击 Maintenance/Reports 动作时打开。
const PostbackModal = lazy(() => import("./PostbackModal"));
```

### 判定
**⛔ 阻断**："管理界面前端加载完成时间 Lighthouse 各项评价大于 90 分"未验证。

### 修复方案
1. **本地 Lighthouse 审计**（需 Playwright MCP 或手动 Chrome DevTools）：
   ```bash
   # 方案 A: Chrome DevTools
   npm run dev:remote
   # 打开 Chrome → DevTools → Lighthouse → Generate report
   # 保存 tmp/lighthouse-dashboard-$(date +%Y%m%d).json

   # 方案 B: lighthouse CLI
   npx lighthouse http://localhost:5173 --output json --output-path tmp/lighthouse.json
   ```

2. **目标**：
   - Performance ≥ 90
   - Accessibility ≥ 90
   - Best Practices ≥ 90
   - SEO ≥ 80（管理后台 SEO 不关键）

3. **常见优化**：
   - 图片懒加载（品牌 logo）
   - 字体 preload（如有自定义字体）
   - 代码分割（已部分完成）
   - Tree-shaking 检查（Vite 默认开启）

**工作量估算**：1-2 天（审计 + 优化 + 验证）

---

## 6. 外观布局、内容密度、交互便捷性 🟡

### 现状
- **视觉对标已做**：`docs/audit-remediation-results-2026-11-11.md` 提及 18 次页面视觉审查
- **但交互指标未量化**：
  - 无"同一个业务逻辑点击次数"基线
  - 无"鼠标移动范围"热力图
  - 无与 Keitaro 的对照录屏

### 证据
```markdown
# audit-remediation-results-2026-11-11.md
18次页面均无 pageerror，最大页面 CLS 中位数约0.0032。脚本及原始样本：`benchmark.mjs`、`benchmark-stable.json`。真正的领先比较仍按全平台计划的固定任务和环境执行。
```

### 判定
**🟡 改进**："充分考虑规划好内联创建引用、同一个业务逻辑点击次数、鼠标移动范围需要少于行业平均水平"未量化验证。

### 修复方案
1. **定义关键业务流程**（例）：
   - 创建 Campaign → 完整配置 → 保存：计数点击次数
   - 查看 Campaign 列表 → 编辑 → 返回：计数鼠标移动距离

2. **对标 Keitaro 实测**（需访问 Keitaro demo 实例）：
   - 同步录屏 Keitaro + 我方平台执行相同任务
   - 用 Playwright 脚本记录 `page.mouse.move()` 事件
   - 对比点击次数 / 移动距离 / 完成时间

3. **内联创建增强**（已部分支持，需审查覆盖率）：
   - Campaign 编辑页内联创建 Offer（已支持？待验证）
   - Flow 编辑器内联创建 Landing（已支持？待验证）

**工作量估算**：2-3 天（流程定义 + 录制对比 + 增强开发）

---

## 7. 联盟营销核心业务维度评审

### 7.1 联盟平台（Affiliate Networks） ✅

**现状**：
- 实体管理：`/networks` 列表页（`ObjectList.tsx`）
- MaxConv 同步：191 源 / 48 联盟（`MEMORY.md:maxconv-sync`）
- 出站跟踪：渠道预设（PropellerAds / Facebook / Google）已实现（`outbound-macros.ts`）

**判定**：✅ 通过

### 7.2 流量投放平台（Traffic Sources） ✅

**现状**：
- 实体管理：`/sources` 列表页
- MaxConv 模板：48 联盟模板库（同上）
- 跟踪参数：`{clickid}` / `{subid}` 宏支持（`shared/outbound-macros.ts`）

**判定**：✅ 通过

### 7.3 Offer 创建管理 ✅

**现状**：
- CRUD：`/offers` 列表 + 编辑器（`EntityEditor.tsx`）
- 容量管理：`offerCapacity` 字段（增加/减少/忽略）
- 权重/优先级：Flow 级配置已支持

**判定**：✅ 通过

### 7.4 点击的过滤分流 ✅

**现状**：
- Campaign Lists：IP/CIDR / 国家 / UA / Referrer 过滤（`CampaignLists.tsx`）
- Flow 路由：条件分流（国家/设备/时间/自定义参数）
- 地域闸门：WAF `/g/:cc/*` 规则（`cloudflare-integration-plan` §6，设计定稿待执行）

**判定**：✅ 通过（设计完整，WAF 部分待 P1 期上线）

### 7.5 Bot 流量识别 ✅

**现状**：
- **L1 边缘层**：
  - User-Agent 列表（内置 + 自定义）
  - IP/ASN 列表（数据中心 ASN + 自定义）
  - TLS 版本 < 1.2 判定
  - **新增**（本次变更）：Client Hints 矛盾 / hosting_org / HTTP/1.1 异常
  - Cloudflare `cf.client.bot` / `verifiedBotCategory`
- **L2 落地页层**（设计定稿，待 P2 期）：
  - 自动化检测（`navigator.webdriver` / 品牌矛盾）
  - RTT 差分（代理判定）
  - Turnstile invisible（可选）
- **影子期 + 分流**：只打分不拦截，P3 期按 campaign 开启分流

**判定**：✅ 通过（L1 已完整，L2 设计完整）

### 7.6 报告多维组合查询显示 ✅

**现状**：
- Create report：`/reports/create` 支持 14 维度 × 10+ 指标
- 点击日志：`/reports/clicks`（分页 + 筛选）
- 转化日志：`/reports/conversions`
- 自定义指标：`/settings/custom-metrics`（公式 + 格式 + 高亮）
- 导出：`/reports/exported`（CSV / JSON）

**判定**：✅ 通过

### 7.7 转化归因 S2S 传递 ✅

**现状**：
- **Postback URL**：`/api/postback` 端点（ct3 令牌验签）
- **幂等性**：D1 `ON CONFLICT DO NOTHING`
- **传递链**：
  - 出站：ct3 签名令牌（自校验，防伪造）
  - 回传：ct3 → clickId → 点击上下文分片
  - 联盟回传：Postback URL 配置（`PostbackModal.tsx`）
- **新设计**（待 D1 用户裁决落实）：
  - `sid` 可读 ID（稳定段在前 + 访问次数）
  - UUIDv7（按时间排序）
  - HMAC 防伪造，回传只需 sid 也能重算 clickId

**判定**：✅ 通过（现有实现完整，新 ID 系统设计待执行）

---

## 8. Cloudflare 最佳实践

### 8.1 缓存配置管理 🟡

**现状**：
- **热路径配置缓存**：KV + `caches.default`，按 campaign 版本号精准失效
- **Workers Caching**：设计完整（`cloudflare-integration-plan` §7），待 P3 期启用
- **Cache-Tag**：设计完整（落地页/品牌/脚本按标签清除），待 P3 期
- **版本元数据**：`CF_VERSION_METADATA.id/tag` 写进点击 AE 事件

**判定**：🟡 改进（设计完整，部分待执行）

**待执行**：
1. **前置条件验收**：启用 Workers Caching 前必须断言热路径端点返回 `no-store` / `private`
2. **P3 期上线**：`ops/run.mjs deploy` 改造完成后启用

### 8.2 版本与渐进发布 🟡

**现状**：
- **设计完整**：`wrangler versions upload` + 10% → 50% → 100% 分阶段发布
- **门禁保留**：merged PR / 收据 / D1 drift / expand-only 迁移全部保留
- **DO 迁移检测**：有待执行 DO 迁移时自动回退整量发布
- **但未实施**：`ops/run.mjs deploy prod` 还未改造

**判定**：🟡 改进（设计完整，待 P3 期改造）

### 8.3 可观察性 ✅

**现状**：
- **Server-Timing**：点击响应已有（`cfgSrc` / 配置读耗时）
- **AE 事件**：点击/转化/访客事件全部写 Analytics Engine
- **版本标记**：`workerVersion` 已进 AE 事件（本次变更）
- **RUM（计划中）**：落地页脚本采集 TTFB/FCP/LCP（P2 期）

**判定**：✅ 通过（已有完整，RUM 待 P2）

### 8.4 最佳经济性 ✅

**现状**：
- **热路径不落 D1**：KV 配置读 + DO 唯一性 + AE 写，全在边缘
- **Cron 单刀**：小时汇总 Cron 只写一条 AE Stage1，不写 D1（`MEMORY.md:m5-rollup-delivered`）
- **KV 墓碑**：campaign 归档用 `{deleted:true}` 标记不删除 key（`MEMORY.md:f7-branding-archive-delivered`）
- **Lazy chunk**：弹层按需加载，entry chunk 压在 120 kB 门限内
- **影子期**：Bot L2 / PX7 / 地域闸门全部影子期验证，达标才分流

**判定**：✅ 通过

### 8.5 安全稳定 ✅

**现状**：
- **expand-only 迁移守卫**：禁止删表/删列，保证新旧版本同时兼容（`MEMORY.md:cicd-ci5-delivered`）
- **回滚路径**：渐进发布失败自动回退（设计完整，待 P3）
- **鉴权**：Bearer token + 401 清 token（`web/src/lib/api.ts`）
- **CORS**：按需配置（后端已支持）
- **幂等性**：转化 postback 用 `ON CONFLICT DO NOTHING`

**判定**：✅ 通过

---

## 9. 缺失功能汇总

| # | 功能 | 现状 | 影响 | 优先级 |
|---|---|---|---|---|
| 1 | **国际化（中/英切换）** | 完全缺失 | ⛔ 不符合目标要求 | **P0** |
| 2 | **移动端 E2E 验证** | 响应式代码存在但未测试 | ⛔ 无法保证移动端可用性 | **P0** |
| 3 | **Lighthouse 审计** | 未运行，无基线 | ⛔ 无法验证"≥90 分"要求 | **P0** |
| 4 | **点击延迟实测** | 工具已备但未执行 | 🟡 目标明确但未验证 | **P1** |
| 5 | **交互指标量化** | 点击次数/鼠标移动未对比 Keitaro | 🟡 主观判断缺乏数据支撑 | **P1** |
| 6 | **Workers Caching** | 设计完整，待 P3 期 | 🟡 缓存最佳实践未完全落地 | **P2** |
| 7 | **渐进发布** | 设计完整，待 P3 期 | 🟡 发布最佳实践未落地 | **P2** |

---

## 10. 执行计划

### 第一波（P0 阻断项，预计 5-7 天）

#### 任务 1：国际化基础架构（3 天）

**输入**：60+ 文件硬编码中文  
**输出**：i18next 集成 + 600+ 翻译条目 + 语言切换器

1. 安装依赖：
   ```bash
   npm install i18next react-i18next i18next-browser-languagedetector
   ```

2. 初始化配置（`web/src/lib/i18n.ts`）：
   ```typescript
   import i18n from "i18next";
   import { initReactI18next } from "react-i18next";
   import LanguageDetector from "i18next-browser-languagedetector";
   import zhCN from "../locales/zh-CN.json";
   import enUS from "../locales/en-US.json";

   i18n
     .use(LanguageDetector)
     .use(initReactI18next)
     .init({
       resources: { "zh-CN": { translation: zhCN }, "en-US": { translation: enUS } },
       fallbackLng: "zh-CN",
       detection: { order: ["localStorage", "navigator"], caches: ["localStorage"], lookupLocalStorage: "tc-locale" },
       interpolation: { escapeValue: false },
     });

   export default i18n;
   ```

3. 提取翻译文本（半自动化）：
   ```bash
   # 用脚本扫描 .tsx 文件里的中文字符串
   node ops/scripts/dev/extract-i18n.mjs > web/src/locales/zh-CN.json
   # 机翻生成英文基线（后续人工校对）
   node ops/scripts/dev/translate-i18n.mjs zh-CN.json en-US.json
   ```

4. 替换硬编码（示例）：
   ```typescript
   // Before
   { value: "auto", label: "跟随系统", hint: "自动匹配操作系统的浅色/深色偏好..." }

   // After
   { value: "auto", label: t("theme.auto.label"), hint: t("theme.auto.hint") }
   ```

5. 顶栏添加语言切换器（`AppShell.tsx`）：
   ```typescript
   import { useTranslation } from "react-i18next";
   function LanguageToggle() {
     const { i18n } = useTranslation();
     return (
       <button onClick={() => i18n.changeLanguage(i18n.language === "zh-CN" ? "en-US" : "zh-CN")}>
         {i18n.language === "zh-CN" ? "EN" : "中"}
       </button>
     );
   }
   ```

6. Settings → Appearance 新增语言选项。

**验收**：
- [ ] 所有页面无硬编码中文（`grep "[一-龥]" web/src/**/*.tsx` 仅匹配注释）
- [ ] 切换语言后页面全部文本更新
- [ ] localStorage `tc-locale` 持久化生效

---

#### 任务 2：移动端 E2E 验证（2 天）

**输入**：现有桌面 E2E 套件  
**输出**：移动端测试覆盖 + 响应式审查清单通过

1. 新增移动端测试套件（`e2e/mobile.spec.ts`）：
   ```typescript
   import { test, expect } from "@playwright/test";
   test.use({ viewport: { width: 375, height: 667 } }); // iPhone SE

   test("mobile sidebar toggle", async ({ page }) => {
     await page.goto("/");
     const sidebar = page.locator("aside");
     await expect(sidebar).not.toBeVisible();
     await page.click('[aria-label="切换侧栏"]');
     await expect(sidebar).toBeVisible();
     await page.click('[aria-label="关闭侧栏"]');
     await expect(sidebar).not.toBeVisible();
   });

   test("mobile search hidden", async ({ page }) => {
     await page.goto("/");
     await expect(page.locator('[role="search"]')).toBeHidden();
   });

   test("mobile table horizontal scroll", async ({ page }) => {
     await page.goto("/campaigns");
     const table = page.locator("table");
     const scrollWidth = await table.evaluate((el) => el.scrollWidth);
     const clientWidth = await table.evaluate((el) => el.clientWidth);
     expect(scrollWidth).toBeGreaterThan(clientWidth); // 表格应该可横滚
   });
   ```

2. 手动审查清单（`docs/mobile-checklist.md`）：
   ```markdown
   ## 移动端响应式审查清单
   - [ ] 侧栏滑出/遮罩关闭（已验证 e2e）
   - [ ] 搜索框隐藏（已验证 e2e）
   - [ ] 表格横滚（已验证 e2e）
   - [ ] 弹窗全屏化（Modal max-w-full on mobile）
   - [ ] 按钮/图标触摸目标 ≥48px（aria-label 检查）
   - [ ] 字体缩放到 200% 不破坏布局（Chrome DevTools）
   - [ ] 横屏模式可用（iPad 横屏）
   ```

3. 修复发现的问题（预计 2-3 处）。

**验收**：
- [ ] `npm run test:e2e` 包含移动端套件全绿
- [ ] 手动审查清单全部勾选

---

#### 任务 3：Lighthouse 审计与优化（2 天）

**输入**：当前前端构建  
**输出**：Lighthouse 报告 ≥90 分（Performance / Accessibility / Best Practices）

1. 本地审计：
   ```bash
   npm run dev:remote
   npx lighthouse http://localhost:5173 --output json --output-path tmp/lighthouse-baseline.json --view
   ```

2. 分析瓶颈（预计问题）：
   - Entry chunk >120 kB → 进一步代码分割
   - 品牌 logo 无 lazy 加载 → 添加 `loading="lazy"`
   - 无字体 preload → 检查是否有自定义字体

3. 优化清单：
   ```typescript
   // 图片懒加载（AppShell.tsx:344）
   <img src={assetSrc(branding.logo)} alt="..." loading="lazy" />

   // 代码分割（按需）
   const ReportGrid = lazy(() => import("./ReportGrid"));

   // Vite 预加载提示
   // vite.config.ts
   build: {
     rollupOptions: {
       output: {
         manualChunks: {
           vendor: ["react", "react-dom", "react-router"],
         },
       },
     },
   }
   ```

4. 再次审计验证。

**验收**：
- [ ] Performance ≥ 90
- [ ] Accessibility ≥ 90
- [ ] Best Practices ≥ 90
- [ ] 报告保存在 `tmp/lighthouse-after-optimization.json`

---

### 第二波（P1 改进项，预计 4-5 天）

#### 任务 4：点击延迟实测（0.5 天）

```bash
npm run dev:remote
node ops/scripts/dev/latency-probe.mjs --task click --n 1000 > tmp/latency-baseline-click-20261122.json
node ops/scripts/dev/analyze-latency.mjs tmp/latency-baseline-click-20261122.json
```

**验收**：
- [ ] p50 < 150ms
- [ ] p95 < 300ms（硬门槛）
- [ ] 数据回填 `docs/industry-benchmark.md` §5

---

#### 任务 5：交互指标量化对比（2-3 天）

1. 定义关键业务流程（`docs/interaction-benchmark.md`）：
   ```markdown
   ## 关键业务流程对比（我方 vs Keitaro）
   ### 流程 1：创建 Campaign
   - 步骤：点击"New Campaign" → 填写名称 → 选择 Traffic Source → 保存
   - 指标：点击次数 / 鼠标移动距离 / 完成时间

   ### 流程 2：查看 Campaign 报表
   - 步骤：点击 Campaign → 查看统计 → 筛选日期范围 → 导出 CSV
   - 指标：点击次数 / 鼠标移动距离 / 完成时间
   ```

2. Playwright 脚本记录（`e2e/interaction-benchmark.spec.ts`）：
   ```typescript
   let totalDistance = 0;
   let clickCount = 0;
   let lastX = 0, lastY = 0;

   page.on("mouse", (e) => {
     totalDistance += Math.sqrt((e.x - lastX) ** 2 + (e.y - lastY) ** 2);
     lastX = e.x;
     lastY = e.y;
   });

   test("create campaign interaction metrics", async ({ page }) => {
     const start = Date.now();
     await page.goto("/campaigns");
     await page.click("text=New Campaign");
     clickCount++;
     await page.fill('[name="name"]', "Test Campaign");
     await page.click("text=Save");
     clickCount++;
     const duration = Date.now() - start;
     console.log({ clickCount, totalDistance, duration });
   });
   ```

3. 对比 Keitaro（需访问 demo 实例）。

**验收**：
- [ ] 3-5 个核心流程对比数据
- [ ] 我方点击次数 ≤ Keitaro
- [ ] 我方鼠标移动距离 ≤ Keitaro

---

#### 任务 6：Cloudflare 集成 P1 期执行（见 `docs/cloudflare-integration-plan-2026-11-22.md` §11）

**不在本报告详述**，由独立 PR 推进。

---

## 11. 风险与依赖

| 风险 | 影响 | 缓解措施 |
|---|---|---|
| 国际化翻译质量低 | 英文用户体验差 | 机翻后人工校对关键术语；内测邀请英文母语用户 |
| 移动端修复破坏桌面布局 | 回归测试失败 | 每次修复后跑完整 E2E 套件（桌面 + 移动） |
| Lighthouse 优化与功能开发冲突 | 延期交付 | P0 波次只做 Lighthouse 审计，优化放 P1 |
| Keitaro demo 实例访问受限 | 交互对比无法执行 | 备选方案：只做我方流程优化，不对比第三方 |

---

## 12. 总结

**当前进度**：
- ✅ 主题系统、联盟业务核心功能、Cloudflare 经济性/安全稳定 **达标**
- ⛔ 国际化、移动端验证、Lighthouse **阻断**
- 🟡 性能实测、交互量化、缓存/发布最佳实践 **部分待执行**

**执行优先级**：
1. **P0 波次**（5-7 天）：国际化 + 移动端 E2E + Lighthouse → 解除 3 个阻断项
2. **P1 波次**（4-5 天）：点击延迟实测 + 交互量化 → 补全验收数据
3. **P2-P3 波次**（按 Cloudflare 集成规划）：Workers Caching + 渐进发布 + L2 Bot 判定

**建议**：
- **立即启动 P0 波次**，国际化和移动端是基础能力缺失，必须先补齐。
- Lighthouse 审计可与国际化并行（不同人员）。
- P1 波次的性能实测可以在 P0 完成后立即执行（工具已备，半天可完成）。
- Cloudflare 集成 P1-P3 期按已定规划推进，不阻塞当前 parity-remediation 分支合并。

**关键里程碑**：
- **第 7 天**：P0 波次完成 → 国际化 + 移动端 + Lighthouse 全部达标
- **第 12 天**：P1 波次完成 → 性能/交互数据补全
- **第 30 天**：Cloudflare 集成 P3 期完成 → 全部目标达成

---

**报告生成时间**：2026-11-22  
**评审人**：Kiro (Claude Opus 5.5)  
**下一步行动**：启动 P0 波次任务 1（国际化基础架构）
