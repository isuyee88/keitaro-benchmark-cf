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
    // 规模远超一次性清零的范围，不能直接设 error（会让现有 PR 全部卡死）。先落地为
    // warn（不阻断 lint/pre-push），建立可见度；下面的 overrides 白名单只豁免下方列出
    // 的 37 个已超标业务文件本身——新建文件与新函数不受豁免，自动 100% 执行新规则。
    // 真正的 error 级棘轮（diff-aware：只挡新增/变更的超标行）需要专门的 git-diff 比对
    // 脚本，不是 ESLint flat config 能单独表达的，留给独立 Issue。
    // 测试文件（**/*.test.ts）整体排除：巨型 describe/fixture 块是测试风格而非架构债。
    files: ["src/**/*.ts", "web/src/**/*.{ts,tsx}", "shared/**/*.ts"],
    ignores: ["**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "max-lines": ["warn", { max: 400, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["warn", { max: 80, skipBlankLines: true, skipComments: true }],
      complexity: ["warn", 15],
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
      "web/src/components/ObjectList.tsx",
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
);
