/**
 * delivery-gates.mjs —— 把 GitHub check 名称映射到仓库的阻塞门禁。
 *
 * 为什么单独成模块：`module-deliver` 之前用「名字包含 quality/unit/…」做子串匹配，
 * 但 CI 的 job 显示名是 `lint + typecheck`、`unit (qa receiver)`、`ops release-gate self-tests`，
 * 会出现两种误判：
 *   - `quality` 红匹配不到 → 被当作非阻塞；
 *   - `unit (qa receiver)` 同时命中 `unit` 与 `qa` → 归类混乱。
 *
 * 本模块只做纯函数，便于单测；不依赖网络/子进程。
 */

/** 阻塞门禁的 canonical key（与 CI job 一一对应）。 */
export const REQUIRED_GATES = ["quality", "ops", "qa", "unit", "cloudflare"];

/**
 * 非阻塞（仅参考/慢/flake）：e2e / perf / codex。
 *
 * `e2e` 自 2026-12-15 起迁出主 `ci.yml`，改由独立异步 workflow `e2e-report.yml` 执行
 * （Playwright core 4×shard；结果只产出 PR comment + job summary + 失败 artifacts），
 * 不再参与 ci-summary、合并或部署门禁。保留此 canonical key 以兼容历史 PR check /
 * 独立 e2e-report 的 check 归类（永远非阻塞，不进入 REQUIRED_GATES）。
 */
export const NON_BLOCKING = ["e2e", "perf", "codex", "security"];

/**
 * check 显示名 → canonical gate。
 * 顺序重要：`unit (qa receiver)` 必须先在 qa 命中，否则会被 unit 抢走。
 */
const PATTERNS = [
  ["qa", [/unit\s*\(qa receiver\)/i, /\bqa receiver\b/i, /^qa$/i]],
  ["unit", [/unit\s*\(vitest\)/i, /^unit$/i]],
  // quality includes npm run lint's design/UX gates; utility parsing fixes keep this mapping.
  ["quality", [/lint\s*\+\s*typecheck/i, /^quality$/i]],
  ["ops", [/ops release-gate/i, /ops-gate/i, /^ops$/i]],
  ["cloudflare", [/cloudflare-ops/i, /^cloudflare$/i]],
  ["e2e", [/\be2e\b/i]],
  ["perf", [/\bperf\b/i]],
  ["codex", [/\bcodex\b/i]],
  ["security", [/\bsecurity\b/i, /\bgitleaks\b/i]],
];

export function gateFor(name) {
  const text = String(name ?? "");
  for (const [gate, patterns] of PATTERNS) {
    if (patterns.some((pattern) => pattern.test(text))) return gate;
  }
  return null;
}

function conclusionOf(check) {
  return String(check?.conclusion ?? check?.state ?? "").toUpperCase();
}

const FAILED = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const RUNNING = new Set(["", "IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "REQUESTED"]);
/**
 * GitHub 对 required check 的口径：`SKIPPED` / `NEUTRAL` 视为通过（docs-only PR 会让
 * ops/unit/qa/cloudflare 全部 SKIPPED，若不认就会永远等不到「全绿」而无法合并）。
 */
const PASSED = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

/**
 * 归类 check 列表。
 * @param {Array<{name?: string, context?: string, conclusion?: string, state?: string}>} checks
 */
export function classifyChecks(checks) {
  const rows = (checks ?? []).map((check) => {
    const name = check?.name || check?.context || "";
    const conclusion = conclusionOf(check);
    return { name, conclusion, gate: gateFor(name) };
  });
  const required = rows.filter((row) => REQUIRED_GATES.includes(row.gate));
  const failed = rows.filter((row) => FAILED.has(row.conclusion));
  const running = rows.filter((row) => RUNNING.has(row.conclusion));
  const blockingFail = failed.filter((row) => REQUIRED_GATES.includes(row.gate));
  const blockingRunning = running.filter((row) => REQUIRED_GATES.includes(row.gate));
  const nonBlockingFail = failed.filter((row) => NON_BLOCKING.includes(row.gate));
  const seen = new Set(required.map((row) => row.gate));
  const success = new Set(required.filter((row) => PASSED.has(row.conclusion)).map((row) => row.gate));
  return {
    rows,
    required,
    blockingFail,
    blockingRunning,
    nonBlockingFail,
    requiredSeen: REQUIRED_GATES.every((gate) => seen.has(gate)),
    requiredSuccess: REQUIRED_GATES.every((gate) => success.has(gate)),
  };
}

/** 所有 required 均通过（SUCCESS / SKIPPED / NEUTRAL）且无 required running、无 required 失败。 */
export function requiredReady(checks) {
  const state = classifyChecks(checks);
  return state.requiredSuccess && state.blockingRunning.length === 0 && state.blockingFail.length === 0;
}

/**
 * auto-merge 策略。
 *
 * 2026-12-06 实测：仓库 main **没有分支保护**（`GET /branches/main/protection` → 404），
 * 此时 GitHub auto-merge 会在 CI 还没跑完时就合并 —— PR #1040 在 `detect changes` 红、
 * 全部阻塞门禁 SKIPPED 的情况下仍被合并。
 *
 * 因此：未受保护时**不允许** arm auto-merge，改由 `merge-when-ready --early` 等 required 全绿后再合。
 * @param {{protected: boolean, autoMergeRequested: boolean}} input
 * @returns {"arm-auto-merge" | "wait-required-gates"}
 */
export function autoMergeStrategy({ protected: isProtected, autoMergeRequested }) {
  if (!autoMergeRequested) return "wait-required-gates";
  return isProtected ? "arm-auto-merge" : "wait-required-gates";
}
