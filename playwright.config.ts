import { defineConfig, devices } from "@playwright/test";

// E2E 冒烟：对构建产物跑本地双 Worker 预览（Worker A + ADMIN_WORKER Worker B，与生产同源）。
// FE1 起扩展为 shell/report/CRUD 全矩阵。
// CI-4（#77）：设 PLAYWRIGHT_BASE_URL 环境变量 → e2e 直打 CF Preview URL（A4：route-mock/storageState
// 跨 origin 可行性），此时不起本地 webServer；storageState 的 localStorage 注入 origin 跟随该 URL
// （Playwright 对不匹配 storageState origin 的站点会忽略注入——admin.token 注入须与访问 origin 一致）。
const FLOW_FIXTURE = process.env.FLOW_LOCAL_FIXTURE === "1";
const FIXTURE_URL = "http://127.0.0.1:8811";
if (FLOW_FIXTURE && process.env.PLAYWRIGHT_BASE_URL && process.env.PLAYWRIGHT_BASE_URL !== FIXTURE_URL)
  throw new Error("Shared Flow fixture requires its isolated local server");
const BASE_URL = FLOW_FIXTURE ? FIXTURE_URL : process.env.PLAYWRIGHT_BASE_URL || "http://localhost:8787";
const REMOTE = !FLOW_FIXTURE && !!process.env.PLAYWRIGHT_BASE_URL;

// #1195：e2e 分类成 core（核心业务正确性，CI 阻塞门禁候选）与 peripheral（外围/视觉/存档）。
// core 显式列白名单（testMatch）；peripheral = 其余全部（testIgnore 排除 core 清单，避免手抄 111 文件）。
// 白名单增减只改这一处，CI（--project=core）与本地/nightly（--project=peripheral）同步生效。
const CORE_SPECS = [
  "**/auth.spec.ts",
  "**/campaign-tracking-parity.spec.ts",
  "**/click-log.spec.ts",
  "**/conversion-log.spec.ts",
  "**/conversion-history.spec.ts",
  "**/conversion-type-source.spec.ts",
  "**/s2s-logs.spec.ts",
  "**/landing-delivery.spec.ts",
  "**/import-conversions.spec.ts",
  "**/offer-capacity.spec.ts",
  "**/object-count-availability.spec.ts",
  "**/runtime-cache.spec.ts",
  "**/filter-cache.spec.ts",
  "**/flow-association-cache.spec.ts",
  "**/campaign-click-api.spec.ts",
  "**/country-contract.spec.ts",
  "**/geo-ip-dbs.spec.ts",
  "**/bot-ua-catalog.spec.ts",
  "**/domain-recheck.spec.ts",
  "**/integrations-capi.spec.ts",
  "**/campaign-inbound-params.spec.ts",
  "**/log-query-lifecycle.spec.ts",
  "**/report-access.spec.ts",
  "**/source-s2s-statuses.spec.ts",
  "**/flow-filters-v2.spec.ts",
];

// #1550：跨页面 UI 审计资产。非阻塞 e2e-report 的 audit job 只跑这一组，
// 不改变 core/peripheral 的业务分类与用户 2026-12-15「e2e 非阻塞」决策。
const AUDIT_SPECS = [
  "**/a11y.spec.ts",
  "**/a11y-contrast.spec.ts",
  "**/theme.spec.ts",
  "**/mobile.spec.ts",
  "**/keyboard.spec.ts",
  "**/search-keyboard.spec.ts",
  "**/shell-keyboard.spec.ts",
  "**/design-system-audit.spec.ts",
  "**/i18n.spec.ts",
  "**/i18n-zh-smoke.spec.ts",
  "**/i18n-core.spec.ts",
  "**/shell-i18n.spec.ts",
  "**/overlay-contract.spec.ts",
  "**/settings-responsive.spec.ts",
  "**/column-picker-responsive.spec.ts",
  "**/trends-toolbar.spec.ts",
  "**/entity-modal-short-height.spec.ts",
  "**/chart-tooltip.spec.ts",
  "**/audit-frontend.spec.ts",
];

export default defineConfig({
  testDir: "./e2e",
  ...(FLOW_FIXTURE ? { testMatch: "**/flow-shared-stage-fixture.spec.ts" } : {}),
  testIgnore: [
    "**/prod-review.spec.ts",
    "**/_capture-*.spec.ts",
    // Real workerd navigation has a dedicated config; avoid rerunning it in the UI suite.
    "**/landing-navigation-workerd.spec.ts",
    // Screenshot baselines are generated on Windows and are not portable to Ubuntu Preview runners.
    ...(REMOTE || process.env.CI ? ["**/parity/visual.spec.ts", "**/parity/states.spec.ts"] : []),
  ],
  timeout: 30_000,
  // preview 是单进程，11 个浏览器并行时 chunk/接口会被饿死（页面 5s 内渲染不出来）。
  // 限到 4 个 worker，并给断言 10s 冷启动余量；全量套件仍 <3min。
  // #447：preview 是单进程，4 worker 并行时接口/chunk 被饿死，出现「首跑红、单文件跑绿」的假红。
  // 降到 2 并给冷启动更多余量；全量套件仍可在合理时间内跑完。
  workers: FLOW_FIXTURE ? 1 : 2,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  // #122：CI（CF Preview）环境类假红单次重试——两例签名（#113 shell-route-landings、
  // #97 a11y 页标题）均为「页面级 toBeVisible 等不到」，与 Preview 部署切换/冷启动窗口重叠，
  // 非断言细节错。本地不重试（假红不掩盖）；trace: on-first-retry 留重试现场。
  retries: REMOTE ? 1 : 0,
  use: {
    baseURL: BASE_URL,
    // Existing Chinese UI contracts must not depend on the host browser locale.
    locale: "zh-CN",
    trace: "on-first-retry",
    // 管理路由有客户端守卫：默认注入本地会话 token（API 层仍由各 spec 的 route mock 承担）。
    // auth.spec.ts 显式清空 storageState 来测未登录分支。
    storageState: {
      cookies: [],
      origins: [
        {
          origin: BASE_URL,
          localStorage: [{ name: "admin.token", value: "e2e-token" }],
        },
      ],
    },
  },
  // 远程模式（CF Preview）：跳过本地 webServer；预发 API 由 dummy secrets 承担，
  // 接口层仍由各 spec 的 route mock 拦截（A4 实测项）。
  webServer: FLOW_FIXTURE
    ? {
        command: "npm run dev:local -- --host 127.0.0.1 --port 8811 --strictPort",
        url: `${FIXTURE_URL}/__fixture/identity`,
        reuseExistingServer: false,
        timeout: 90_000,
      }
    : REMOTE
      ? undefined
      : {
          command: "node ops/scripts/dev/preview-dual-worker.mjs --port 8787",
          url: "http://localhost:8787/api/health",
          reuseExistingServer: !process.env.CI,
          timeout: 90_000,
          // preview 会为 Analytics 绑定建立远端连接（本机大陆直连被拦）；仅在非 CI 显式传代理。
          ...(process.env.CI
            ? {}
            : {
                env: {
                  HTTPS_PROXY: "http://127.0.0.1:7897",
                  HTTP_PROXY: "http://127.0.0.1:7897",
                },
              }),
        },
  // #1195：e2e 拆成 core / peripheral 两个 project。FLOW_FIXTURE 单选旅程保持单 project 直跑。
  // - core：核心业务正确性（显式白名单）——CI 只跑这个（ci.yml `--project=core`），未来可转阻塞门禁；
  // - peripheral：外围/视觉/存档等其余全部——非阻塞、按需（本地/nightly）手动跑，不进 CI 主流程。
  // 注意：per-project 的 testIgnore/testMatch 会覆盖顶级同名配置（Playwright takeFirst 语义）。
  projects: FLOW_FIXTURE
    ? [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }]
    : [
        {
          name: "core",
          testMatch: CORE_SPECS,
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "peripheral",
          testIgnore: CORE_SPECS,
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "audit",
          testMatch: AUDIT_SPECS,
          use: { ...devices["Desktop Chrome"] },
        },
      ],
});
