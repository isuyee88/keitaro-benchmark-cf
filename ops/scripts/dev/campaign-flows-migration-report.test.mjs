#!/usr/bin/env node
// ops/scripts/dev/campaign-flows-migration-report.test.mjs —— 0063 迁移对账判据单元测试。
// 用 CFR_MOCK_ROWS 注入查询结果，不碰远程。
// 覆盖：① 全 0 差异 exit 0；② 未关联 legacy Flow exit 1；③ 重复 Default exit 1；
// ④ 重复 Forced exit 1；⑤ 查询无结果行 exit 2；⑥ payload.success=false exit 2。
// 运行：node ops/scripts/dev/campaign-flows-migration-report.test.mjs（exit 0 = 全绿）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "campaign-flows-migration-report.mjs");
let pass = 0;
let fail = 0;

function run(payload) {
  const dir = mkdtempSync(join(tmpdir(), "cfr-"));
  const mock = join(dir, "mock.json");
  writeFileSync(mock, JSON.stringify(payload));
  let code;
  let out;
  try {
    out = execFileSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
      env: { ...process.env, CFR_MOCK_ROWS: mock },
    });
    code = 0;
  } catch (e) {
    code = e.status;
    out = (e.stdout || "") + (e.stderr || "");
  }
  rmSync(dir, { recursive: true, force: true });
  return { code, out };
}

const row = (over = {}) => ({
  success: true,
  results: [{ unlinked: 0, dupDefault: 0, dupForced: 0, total: 12, legacyTotal: 9, ...over }],
});

const cases = [
  { name: "clean migration exits 0", payload: row(), want: 0, output: /OK：/ },
  {
    name: "unlinked legacy flow fails",
    payload: row({ unlinked: 2 }),
    want: 1,
    output: /2 条 legacy Flow/,
  },
  { name: "duplicate Default fails", payload: row({ dupDefault: 1 }), want: 1, output: /重复 Default/ },
  { name: "duplicate Forced fails", payload: row({ dupForced: 3 }), want: 1, output: /重复 Forced/ },
  {
    name: "empty result set is infrastructure error",
    payload: { success: true, results: [] },
    want: 2,
    output: /无结果行/,
  },
  {
    name: "unsuccessful payload is infrastructure error",
    payload: { success: false, errors: [] },
    want: 2,
    output: /查询未成功/,
  },
];

for (const testCase of cases) {
  const { code, out } = run(testCase.payload);
  const ok = code === testCase.want && testCase.output.test(out);
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${testCase.name} (exit ${code})`);
  } else {
    fail += 1;
    console.error(`  FAIL  ${testCase.name}: want exit ${testCase.want} matching ${testCase.output}, got exit ${code}`);
    console.error(out.trim());
  }
}

console.log(`\ncampaign-flows-migration-report: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
