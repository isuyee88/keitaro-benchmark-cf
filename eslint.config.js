// eslint.config.js —— CI-1（#74）：规范性检查（语法级，非类型级）。
// 类型正确性由 tsc 把关（npm run typecheck）；本配置追求快与低误报，规则收紧另立 Issue。
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default tseslint.config(
  {
    // 产物/生成物/截图目录不入 lint
    ignores: [
      "dist/",
      ".wrangler/",
      "coverage/",
      "test-results/",
      "tmp/",
      ".claude/worktrees/",
      ".gstack/",
      "shots/",
      "keitaro-shots/",
      "node_modules/",
      "worker-configuration.d.ts",
      // 嵌套 git worktree（.agents/worktrees/<name>/ 下还可能再嵌套同名目录，
      // 每层都是独立注册的完整仓库副本）：各自有自己的 lint 门禁，不应被外层
      // 扫描重复覆盖——否则其他分支/会话的代码会污染本次 lint 结果与 pre-push 门禁。
      ".agents/worktrees/",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // React hooks 规则（语法级，不依赖类型信息）。
    // #84：v7 新规则 refs/set-state-in-effect 存量已清理（30 处：修 28 + 有意豁免 2，
    // 豁免逐条注释），两规则收回 error（flat config 要求规则与插件声明在同一配置对象内）。
    files: ["**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-hooks/refs": "error",
      "react-hooks/set-state-in-effect": "error",
    },
  },
  {
    // TS 文件关 no-undef：TS 由 tsc 负责未定义检查（typescript-eslint 官方口径；
    // workers-types/DOM 环境全局会被 JS 规则误报）。实测本仓 719 error 源于此。
    files: ["**/*.{ts,tsx}"],
    rules: { "no-undef": "off" },
  },
  {
    // Node 脚本（ops/、根配置）声明 node 全局；JS 侧 no-undef 保持 error（真实保护）。
    files: ["**/*.{mjs,js,cjs}"],
    languageOptions: { globals: globals.node },
  },
  {
    // parity 抓取脚本内嵌 playwright page.evaluate 回调（运行于浏览器上下文），
    // 同时需要 node + browser 全局。
    files: ["ops/scripts/dev/parity/**/*.mjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // 既有代码基线（逐条留痕，禁整段关掉插件）：
    // - 未用变量降为 warn：存量代码清理走独立 Issue，不阻断门禁
    // - any 为既有风格（wrangler/hono 边界处），收紧走独立 Issue
    // - no-control-regex：UA/参数解析正则中控制字符为业务需要；no-useless-assignment/
    //   ban-ts-comment 存量少，随清理 Issue 收回 error
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "off",
      "no-control-regex": "warn",
      "no-useless-assignment": "warn",
      "@typescript-eslint/ban-ts-comment": "warn",
      // exports.ts 模板字符串内嵌 U+FEFF BOM 是业务需要（RFC 4180 CSV，Excel 兼容）；
      // 该规则默认豁免字符串不豁免模板字面量，显式开 skipTemplates。
      "no-irregular-whitespace": ["error", { skipTemplates: true }],
      // ops 诊断脚本中 catch{} 吞错是刻意的最小噪音设计（主流程已有输出）。
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    // #719 P1：体量/复杂度护栏（棘轮机制——规划文档 docs/architecture-governance-and-
    // stack-unification-plan-2026-12-02.md §四）。
    //
    // 现状实测（2026-12-03，probe 配置对 src/web/src/shared 全量跑一遍）：
    //   文件级 max-lines(>400)：65 处（37 业务文件 + 28 测试文件）
    //   max-lines-per-function(>80)：369 处
    //   complexity(>15)：228 处
    // 门槛语义：ESLint flat config 单规则只有一个阈值，无法在同一条规则里表达
    //   warn（≤300 建议拆）+ error（>400 强制）双层。因此采用「全局 error + 存量白名单
    //   降为 warn/off」的棘轮：新建文件/新函数不在白名单 → 命中下方全局 ERROR 阈值，100%
    //   强制拦截；存量超标文件由下方白名单 A（off）与 B（warn）豁免，保持 CI `eslint .`
    //   0 error。真正的 diff-aware（只挡本次新增/变更的超标行）需要专门的 git-diff 比对
    //   脚本，不是 ESLint flat config 能单独表达的，留给独立 Issue。
    // 测试文件（**/*.test.ts）整体排除：巨型 describe/fixture 块是测试风格而非架构债。
    files: ["src/**/*.ts", "web/src/**/*.{ts,tsx}", "shared/**/*.ts"],
    ignores: ["**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      complexity: ["error", 15],
    },
  },
  {
    // #719/#753：全仓 D1 访问唯一入口门禁——禁止在业务/路由中直接调用 .prepare(...)，须走 src/infra/db/。
    files: ["src/**/*.ts"],
    ignores: ["**/*.test.ts", "src/infra/db/**", "src/lib/testing/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name='prepare']",
          message: "禁止在业务代码中直接调用 .prepare()，请使用 src/infra/db/ 门面（#719/#753）。",
        },
      ],
    },
  },
  {
    // Phase 3（v2.1 Strangler Fig）：点击热路径纯核（src/core/click-kernel/**）严禁 import D1 /
    // infra/db 或旧 live-click-config/live-config-cache，确保编译快照路由内核 0 D1 耦合。
    files: ["src/core/click-kernel/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/infra/db",
                "**/infra/db/*",
                "**/live-click-config",
                "**/live-config-cache",
                "**/hot-path-session",
              ],
              message: "Phase 3 点击热路径纯核禁止 import D1 / infra/db / live-click-config（须走单键编译快照）。",
            },
          ],
        },
      ],
    },
  },
  {
    // 棘轮白名单（只减不增）：以下文件在 2026-12-03 实测已超 max-lines 门槛，整体豁免
    // 体量/复杂度三规则，直到被拆分进 src/infra 或 web/src/features（#719 Phase 3）。
    // 拆完一个即从本列表删除对应路径，不得新增条目（新文件/新超标文件必须先拆分）。
    files: [
      "src/durable/UniqueShard.ts",
      "src/lib/capi.ts",
      "src/lib/conversions.ts",
      "src/lib/domain-orchestration.ts",
      "src/lib/entities.ts",
      "src/lib/flow-drafts.ts",
      "src/lib/independent-runtime.ts",
      "src/lib/ip-dbs.ts",
      "src/lib/landing-delivery-runtime.ts",
      "src/lib/live-config-cache.ts",
      "src/lib/progression-capture.ts",
      "src/lib/progression-rollup-store.ts",
      "src/lib/reconciliation.ts",
      "src/lib/report-metrics.ts",
      "src/lib/report-object.ts",
      "src/lib/report.ts",
      "src/lib/runtime-publication.ts",
      "src/lib/settings.ts",
      "src/routes/admin.ts",
      "src/routes/click.ts",
      "src/routes/postback.ts",
      "src/routes/report.ts",
      "web/src/components/AppShell.tsx",
      "web/src/components/FlowFiltersEditor.tsx",
      "web/src/components/MantineEntityList.tsx",
      "web/src/lib/entities.ts",
      "web/src/lib/report-catalog.ts",
      "web/src/lib/report.ts",
      "web/src/pages/CreateReport.tsx",
      "web/src/pages/Dashboard.tsx",
      "web/src/pages/EntityEditor.tsx",
      "web/src/pages/Integrations.tsx",
      "web/src/pages/Trends.tsx",
      "web/src/pages/maintenance/ImportConversions.tsx",
      "web/src/pages/maintenance/Logs.tsx",
      "web/src/pages/settings/GeoDbs.tsx",
    ],
    rules: {
      "max-lines": "off",
      "max-lines-per-function": "off",
      complexity: "off",
    },
  },
  {
    // 棘轮白名单 B（只减不增）：`npx eslint .` 探测出的存量超标文件（#753 子系统 D）——
    // 其 max-lines-per-function(>80) / complexity(>15) 已超标，命中全局 ERROR 会令现有 PR
    // 全部卡死。这里把三规则降为 warn（保留可见度但不阻断 lint/pre-push），保证 CI 0 error。
    // 新建文件与新建函数不在本名单 → 命中上方全局 ERROR 阈值，强制拆分。拆完一个条目
    // 即从本列表删除对应路径，不得新增（新文件/新超标文件必须先拆分）。
    files: [
      "shared/bot-ua.ts",
      "shared/click-attribution.ts",
      "shared/custom-metrics.ts",
      "shared/flow-filters.ts",
      "shared/flow-schema.ts",
      "shared/import-conversions.ts",
      "shared/progression-report-contract.ts",
      "shared/s2s-status-mapping.ts",
      "shared/table-filters.ts",
      "shared/testing/progression-report-fixture.ts",
      "src/cron.ts",
      "src/durable/ClickContextShard.ts",
      "src/lib/auth.ts",
      "src/lib/bot-evidence.ts",
      "src/lib/branding.ts",
      "src/lib/campaign-config.ts",
      "src/lib/campaign-lifecycle.ts",
      "src/lib/click-input.ts",
      "src/lib/click-request-context.ts",
      "src/lib/click-response.ts",
      "src/lib/click-url.ts",
      "src/lib/clicks.ts",
      "src/lib/conversion-context.ts",
      "src/lib/conversion-log.ts",
      "src/lib/cost-ledger.ts",
      "src/lib/ct3.ts",
      "src/lib/cta-token.ts",
      "src/lib/cta-visitor-binding.ts",
      "src/lib/domain-check.ts",
      "src/lib/flow-bot-ua.ts",
      "src/lib/flow-click-counts.ts",
      "src/lib/flow-click-ledger-lifetime.ts",
      "src/lib/flow-click-ledger-schedule.ts",
      "src/lib/flow-click-ledger-store.ts",
      "src/lib/flow-click-ledger.ts",
      "src/lib/flow-config.ts",
      "src/lib/flow-favourite-insert.ts",
      "src/lib/flow-filter-runtime.ts",
      "src/lib/flow-runtime-mutation.ts",
      "src/lib/host-policy.ts",
      "src/lib/import-conversions.ts",
      "src/lib/independent-offer-targets.ts",
      "src/lib/ip-reputation-index.ts",
      "src/lib/ip-reputation-lookup.ts",
      "src/lib/ip-reputation.ts",
      "src/lib/jwt.ts",
      "src/lib/live-click-config.ts",
      "src/lib/log-reasons.ts",
      "src/lib/monitoring.ts",
      "src/lib/offer-capacity-cache.ts",
      "src/lib/offer-capacity-count-reconcile.ts",
      "src/lib/outbound-url.ts",
      "src/lib/postback-log.ts",
      "src/lib/postback-outbound.ts",
      "src/lib/postback-outbox.ts",
      "src/lib/postback-status.ts",
      "src/lib/progression-capture-report.ts",
      "src/lib/progression-query.ts",
      "src/lib/progression-report.ts",
      "src/lib/progression-rollup-contract.ts",
      "src/lib/progression-rollup-query.ts",
      "src/lib/runtime-outbound.ts",
      "src/lib/runtime-snapshot-repair.ts",
      "src/lib/runtime-versions.ts",
      "src/lib/stats-range.ts",
      "src/lib/tracking-readiness.ts",
      "src/routes/admin-rollup.ts",
      "src/routes/archive.ts",
      "src/routes/auth.ts",
      "src/routes/capi.ts",
      "src/routes/click-api.ts",
      "src/routes/clicks.ts",
      "src/routes/conversions.ts",
      "src/routes/cost.ts",
      "src/routes/exports.ts",
      "src/routes/progression-rollup-diagnostic.ts",
      "src/routes/report-progression.ts",
      "src/routes/settings.ts",
      "src/routes/simulate.ts",
      "src/routes/stats.ts",
      "src/routes/system-status.ts",
      "src/routes/tracking-links.ts",
      "src/routes/users.ts",
      "web/src/components/BlackWhiteListsModal.tsx",
      "web/src/components/BotUaCatalog.tsx",
      "web/src/components/CampaignClickApi.tsx",
      "web/src/components/CampaignLists.tsx",
      "web/src/components/CampaignTrackingLink.tsx",
      "web/src/components/ColumnPicker.tsx",
      "web/src/components/CountrySelect.tsx",
      "web/src/components/DashboardChart.tsx",
      "web/src/components/DateRange.tsx",
      "web/src/components/FilterDialog.tsx",
      "web/src/components/FlowAttachDialog.tsx",
      "web/src/components/FlowBotUaEditor.tsx",
      "web/src/components/FlowFavouriteInsert.tsx",
      "web/src/components/FlowMonitoringPanel.tsx",
      "web/src/components/FlowPoolEditor.tsx",
      "web/src/components/GlobalSearch.tsx",
      "web/src/components/HeaderMenu.tsx",
      "web/src/components/HelpTip.tsx",
      "web/src/components/InboundParametersEditor.tsx",
      "web/src/components/MantineLogTable.tsx",
      "web/src/components/MantinePager.tsx",
      "web/src/components/MonitoringTaskFields.tsx",
      "web/src/components/NotificationMenu.tsx",
      "web/src/components/OfferSettingsEditor.tsx",
      "web/src/components/OutboundTrackingBuilder.tsx",
      "web/src/components/Pagination.tsx",
      "web/src/components/PostbackModal.tsx",
      "web/src/components/RelationSelect.tsx",
      "web/src/components/ReportGrid.tsx",
      "web/src/components/RowFieldEditor.tsx",
      "web/src/components/S2sPostbacksEditor.tsx",
      "web/src/components/SearchObjectHits.tsx",
      "web/src/components/SimulateTrafficModal.tsx",
      "web/src/components/TemplateCombobox.tsx",
      "web/src/lib/api.ts",
      "web/src/lib/campaign-list-state.ts",
      "web/src/lib/clicks.ts",
      "web/src/lib/conversions.ts",
      "web/src/lib/entity-cache.ts",
      "web/src/lib/entity-metrics.ts",
      "web/src/lib/flow-schema-form.ts",
      "web/src/lib/flow-schema-transfer.ts",
      "web/src/lib/import-conversions.ts",
      "web/src/lib/landing-delivery-form.ts",
      "web/src/lib/log-query.ts",
      "web/src/lib/monitoring-task-form.ts",
      "web/src/lib/notifications.ts",
      "web/src/lib/offer-capacity.ts",
      "web/src/lib/progression.ts",
      "web/src/lib/use-column-reorder.ts",
      "web/src/lib/use-flow-creation.ts",
      "web/src/lib/use-log-query.ts",
      "web/src/pages/ClickLog.tsx",
      "web/src/pages/ConversionLog.tsx",
      "web/src/pages/Login.tsx",
      "web/src/pages/maintenance/Archive.tsx",
      "web/src/pages/maintenance/GeoProfiles.tsx",
      "web/src/pages/maintenance/S2SLogs.tsx",
      "web/src/pages/reports/ExportedReports.tsx",
      "web/src/pages/settings/BotSettings.tsx",
      "web/src/pages/settings/BrandingSettings.tsx",
      "web/src/pages/settings/ConversionTypes.tsx",
      "web/src/pages/settings/CustomMetrics.tsx",
      "web/src/pages/settings/MainSettings.tsx",
      "web/src/pages/settings/SettingsPage.tsx",
      "web/src/pages/settings/SystemSettings.tsx",
      "web/src/pages/Users.tsx",
    ],
    rules: {
      "max-lines": ["warn", { max: 400, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["warn", { max: 80, skipBlankLines: true, skipComments: true }],
      complexity: ["warn", 15],
    },
  },
  {
    // #881 Phase 4：禁止新增手写 `fixed inset-0` 遮罩浮层，新增弹窗统一使用 Mantine 9 Modal / Drawer / Modal.Stack。
    files: ["web/src/**/*.{ts,tsx}"],
    ignores: ["web/src/components/DateRange.tsx", "web/src/components/AppShell.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='className'] Literal[value=/\\bfixed\\s+inset-0\\b/]",
          message: "Use Mantine Modal/Drawer instead of hand-written `fixed inset-0` overlays (#881).",
        },
      ],
    },
  },

  {
    // #940：交互激活优先 data-testid/getByRole；文本点击易碎，仅 warn 防回潮。
    files: ["e2e/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "warn",
        {
          selector: "CallExpression[callee.property.name='click'][callee.object.callee.property.name='getByText']",
          message: "#940: avoid click via getByText; prefer getByTestId/getByRole",
        },
      ],
    },
  },
);
