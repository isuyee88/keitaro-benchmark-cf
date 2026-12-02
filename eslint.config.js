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
);
