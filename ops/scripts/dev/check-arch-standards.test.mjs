import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  auditCommentsAndTsdoc,
  auditFileSizes,
  auditUiConsistency,
  collectArchFiles,
  runArchAudit,
} from "./check-arch-standards.mjs";

test("auditFileSizes flags new >1000L monoliths and allows baselined ones", () => {
  const big = Array.from({ length: 1005 }, (_, i) => `const x${i} = ${i};`).join("\n");
  const med = Array.from({ length: 550 }, (_, i) => `const y${i} = ${i};`).join("\n");
  const files = new Map([
    ["src/routes/click.ts", big],
    ["src/new-monolith.ts", big],
    ["src/medium.ts", med],
  ]);

  const res = auditFileSizes(files, { monolithBaseline: new Set(["src/routes/click.ts"]) });
  assert.equal(res.monoliths.length, 2);
  assert.equal(res.newMonoliths.length, 1);
  assert.equal(res.newMonoliths[0].file, "src/new-monolith.ts");
  assert.equal(res.watch.length, 1);
  assert.equal(res.watch[0].file, "src/medium.ts");
});

test("auditCommentsAndTsdoc enforces shared/ TSDoc, @module header, and suppression justification", () => {
  const files = new Map([
    [
      "shared/good.ts",
      "/**\n * @module shared/good\n * Good.\n */\n/** A constant. */\nexport const OK = 1;\n",
    ],
    [
      "shared/bad.ts",
      "export const MISSING_DOC = 2;\n// @ts-ignore\nconst x = 1;\n",
    ],
    [
      "src/justified.ts",
      "// Intentionally bypassing worker-only types for Node test.\n// @ts-ignore\nconst y = 1;\n",
    ],
  ]);

  const res = auditCommentsAndTsdoc(files, { suppressionBaseline: new Set() });
  assert.deepEqual(res.missingSharedModuleHeaders, ["shared/bad.ts"]);
  assert.equal(res.undocumentedSharedExports.length, 1);
  assert.equal(res.undocumentedSharedExports[0].symbol, "MISSING_DOC");
  assert.equal(res.unjustifiedSuppressions.length, 1);
  assert.equal(res.unjustifiedSuppressions[0].file, "shared/bad.ts");
  assert.equal(res.sharedCoveragePct, 50);
});

test("auditUiConsistency counts raw HTML outside allowed primitive wrappers and checks baseline", () => {
  const files = new Map([
    ["web/src/components/TcDataTable.tsx", "<table><tbody><tr><td><button>ok</button></td></tr></tbody></table>"],
    ["web/src/pages/BadPage.tsx", "<button>A</button><select><option>1</option></select><input />"],
    ["web/src/pages/GoodPage.tsx", "<Button>A</Button><NativeSelect data={[]} /><TextInput />"],
  ]);

  const res = auditUiConsistency(files, { totalBaseline: 2 });
  assert.equal(res.totalRaw, 3);
  assert.equal(res.exceedsBaseline, true);
  assert.equal(res.filesWithRawCount, 1);
  assert.deepEqual(res.counts, { button: 1, select: 1, input: 1, table: 0 });
});

test("collectArchFiles excludes worker-configuration.d.ts and test files", () => {
  const dir = mkdtempSync(join(tmpdir(), "arch-gate-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/app.ts"), "// app\nexport const a = 1;\n");
    writeFileSync(join(dir, "src/app.test.ts"), "export const t = 1;\n");
    writeFileSync(join(dir, "src/worker-configuration.d.ts"), "interface Env {}\n");

    const { files } = collectArchFiles(dir, ["src"]);
    assert.deepEqual([...files.keys()], ["src/app.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runArchAudit passes on clean fixture and fails on regression", () => {
  const dir = mkdtempSync(join(tmpdir(), "arch-run-"));
  try {
    mkdirSync(join(dir, "shared"), { recursive: true });
    writeFileSync(
      join(dir, "shared/ok.ts"),
      "/**\n * @module shared/ok\n * Summary.\n */\n/** Value. */\nexport const OK = 1;\n",
    );
    const pass = runArchAudit(dir);
    assert.equal(pass.ok, true);

    writeFileSync(join(dir, "shared/fail.ts"), "export const NO_DOC = 2;\n");
    const fail = runArchAudit(dir);
    assert.equal(fail.ok, false);
    assert.ok(fail.errors.some((e) => e.includes("Missing @module header")));
    assert.ok(fail.errors.some((e) => e.includes("Undocumented export")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
