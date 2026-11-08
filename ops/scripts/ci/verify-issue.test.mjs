#!/usr/bin/env node
// verify-issue.test.mjs —— #151 清单结构自检 + renderMarkdown 单测（node 直跑，exit 0 = 全绿）。
// 运行：node ops/scripts/ci/verify-issue.test.mjs
// 风格：跟 expand-only-guard.test.mjs 同型（自包含脚本，不进 vitest——其 include 仅 src/web）。
// 防退化：entry 缺字段/危险命令/markdown 丢失败详情，都在这里拦。
import assert from "node:assert/strict";
import { ISSUE_CHECKS, ISSUE_CHECKS_ORDER } from "./issue-checks.mjs";
import { renderMarkdown } from "./verify-issue.mjs";

const KINDS = new Set(["unit", "integration", "e2e", "script"]);
let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
    console.log(`  ❌ ${name}\n     ${e.message}`);
  }
}

check("#174 retains executable concurrency and serial regression coverage", () => {
  const checks = ISSUE_CHECKS[174]?.checks;
  assert.ok(checks?.some((item) => item.kind === "unit" && item.cmd.includes("src/routes/UniqueShard.test.ts")));
  assert.ok(checks.some((item) => item.cmd.includes("#135 UniqueShard")));
});

console.log("#151 issue-checks 清单结构");
check("登记表非空且 ORDER 与 keys 一致（无孤儿/遗漏）", () => {
  const keys = Object.keys(ISSUE_CHECKS).sort((a, b) => Number(a) - Number(b));
  assert.ok(keys.length >= 10, `登记数 ${keys.length} < 10`);
  assert.deepEqual(
    [...ISSUE_CHECKS_ORDER].sort((a, b) => Number(a) - Number(b)),
    keys,
  );
});
check("#136/#161/#163 regressions are in the canonical verifier", () => {
  const required = [
    [136, "e2e/object-line.spec.ts", "e2e"],
    [161, "e2e/object-line.spec.ts", "e2e"],
    [163, "src/routes/admin.test.ts", "unit"],
  ];
  for (const [issue, file, kind] of required) {
    const regression = ISSUE_CHECKS[issue];
    assert.ok(regression, `#${issue} must be registered`);
    assert.ok(
      regression.checks.some((item) => item.kind === kind && item.cmd.includes(file)),
      `#${issue} missing ${file}`,
    );
  }
});
check("#137 has executable outbound unit, integration, and Playwright checks", () => {
  const entry = ISSUE_CHECKS[137];
  assert.ok(entry, "#137 must be registered in the verifier's canonical manifest");
  const kinds = new Set(entry.checks.map((item) => item.kind));
  for (const kind of ["unit", "integration", "e2e"]) assert.ok(kinds.has(kind), `#137 missing ${kind}`);
  assert.ok(entry.checks.some((item) => item.cmd.includes("src/lib/postback-outbound.test.ts")));
  assert.ok(entry.checks.some((item) => item.cmd.includes("src/routes/postback.integration.test.ts")));
  assert.ok(entry.checks.some((item) => item.cmd.includes("trained statuses")));
  assert.ok(entry.checks.some((item) => item.cmd.includes("e2e/settings.spec.ts")));
});
check("每条 entry：issue 号数字串、title 非空、checks 字段合法", () => {
  for (const [issue, entry] of Object.entries(ISSUE_CHECKS)) {
    assert.match(issue, /^\d+$/, `key ${issue}`);
    assert.ok(entry.title, `#${issue} title`);
    assert.ok(entry.checks.length > 0, `#${issue} checks 空`);
    for (const c of entry.checks) {
      assert.ok(c.name, `#${issue} check name`);
      assert.ok(KINDS.has(c.kind), `#${issue} "${c.name}" kind=${c.kind}`);
      assert.ok(Array.isArray(c.cmd) && c.cmd.length > 0, `#${issue} "${c.name}" cmd`);
      for (const part of c.cmd) assert.equal(typeof part, "string", `#${issue} cmd part`);
    }
  }
});
check("命令只允许白名单前缀，禁裸 wrangler deploy / rm 等红线", () => {
  const ALLOWED = new Set(["npx", "npm", "node"]);
  for (const [issue, entry] of Object.entries(ISSUE_CHECKS)) {
    for (const c of entry.checks) {
      assert.ok(ALLOWED.has(c.cmd[0]), `#${issue} "${c.name}" 前缀 ${c.cmd[0]}`);
      assert.doesNotMatch(c.cmd.join(" "), /wrangler\s+(deploy|preview\b)/, `#${issue} "${c.name}" 红线`);
      assert.doesNotMatch(c.cmd.join(" "), /\b(rm|del)\b/, `#${issue} "${c.name}" 破坏性`);
    }
  }
});
check("unit/e2e 检查引用的测试文件参数形如 *.test.ts / *.spec.ts（防清单指向幽灵文件）", () => {
  for (const [issue, entry] of Object.entries(ISSUE_CHECKS)) {
    for (const c of entry.checks) {
      if (c.kind !== "unit" && c.kind !== "integration" && c.kind !== "e2e") continue;
      const file = c.cmd[c.cmd.length - 3]; // [..., <file>, -t/--grep, <pattern>]
      assert.match(file, /\.(test|spec)\.ts$/, `#${issue} "${c.name}" 文件参数 ${file}`);
    }
  }
});

console.log("#151 renderMarkdown");
check("通过/失败/skipped 三态呈现，失败带命令与输出尾部", () => {
  const md = renderMarkdown([
    {
      issue: "999",
      title: "样例",
      checks: [
        { name: "绿", ok: true, skipped: false, ms: 1200, cmdStr: "npx vitest run a.test.ts", detail: "" },
        { name: "红", ok: false, skipped: false, ms: 800, cmdStr: "npm run x", detail: "boom" },
        { name: "跳", ok: null, skipped: true, ms: 0, cmdStr: "npx playwright test y", detail: "" },
        { name: "带|竖线", ok: true, skipped: false, ms: 10, cmdStr: "node a|b.mjs", detail: "" },
      ],
    },
  ]);
  assert.ok(md.includes("2/3 通过"), "计数行（skipped 不进分母）");
  assert.ok(md.includes("⏭️ 1 skipped"), "skipped 计数行");
  assert.ok(md.includes("❌ 失败 1 项"), "失败汇总");
  assert.ok(md.includes("✅"), "通过标记");
  assert.ok(md.includes("⏭️ skipped"), "跳过标记");
  assert.ok(md.includes("`npm run x`"), "命令入表");
  assert.ok(md.includes("boom"), "失败详情进 details");
  // P3-1（review #152）：表格列内 | 必须转义为 \|（裸 | 会把一行劈成多列）。
  assert.ok(md.includes("带\\|竖线"), "name 竖线转义");
  assert.ok(md.includes("`node a\\|b.mjs`"), "命令竖线转义");
  assert.ok(!md.includes("带|竖线"), "无裸竖线残留");
});

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}
