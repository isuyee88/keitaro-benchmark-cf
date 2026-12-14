// 故意写错的演示脚本（仅用于 .github/workflows/pr-test-report.yml 的最小化验证）。
// 目的：证明报告脚本能捕获真实失败、把错误细节写进 PR 评论，并以非零退出码让门禁变红。
// 它不是产品逻辑；后续接入真实 E2E 时可直接删除。
import assert from "node:assert/strict";

assert.equal(2 + 2, 5, "intentional demo error: 2 + 2 must equal 5");
console.log("unreachable");
