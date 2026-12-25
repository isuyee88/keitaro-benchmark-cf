import assert from "node:assert/strict";
import test from "node:test";
import { auditWorkerABundle, extractInputsFromMetafile, extractInputsFromSourceMap } from "./check-worker-a-bundle.mjs";

test("auditWorkerABundle passes for a clean Worker A data-plane bundle", () => {
  const metafile = {
    inputs: {
      "src/index-click.ts": {},
      "src/routes/click/flow-selection.ts": {},
      "src/lib/runtime-tunables.ts": {},
      "shared/flow-filters.ts": {},
    },
    outputs: {
      "dist/index.js": { bytes: 420 * 1024 },
    },
  };
  const { inputs, totalBytes } = extractInputsFromMetafile(metafile);
  const report = auditWorkerABundle({ inputs, totalBytes, maxKib: 1024 });
  assert.equal(report.ok, true);
  assert.equal(report.violations.length, 0);
  assert.equal(report.sizeKib, 420);
});

test("auditWorkerABundle catches every forbidden Worker A dependency and size overrun", () => {
  const sources = [
    "../../node_modules/zod/v4/core/index.js",
    "../../node_modules/ua-parser-js/src/main/ua-parser.mjs",
    "../../src/modules/networks/sync.ts",
    "../../src/routes/report.ts",
    "../../src/cron.ts",
    "../../src/lib/ip-reputation-build.ts",
    "../../src/routes/admin.ts",
  ];
  const inputs = extractInputsFromSourceMap({ sources });
  const report = auditWorkerABundle({ inputs, totalBytes: 2048 * 1024, maxKib: 1500 });
  assert.equal(report.ok, false);
  const rules = report.violations.map((v) => v.rule);
  assert.deepEqual(rules, [
    "zod",
    "ua-parser-js",
    "networks",
    "report",
    "cron",
    "ipdb-builder",
    "admin-routes",
    "max-kib",
  ]);
});

test("auditWorkerABundle ignores unrelated similarly-named local files", () => {
  const report = auditWorkerABundle({
    inputs: ["src/lib/zodiac-helper.ts", "src/routes/reporting-disabled-note.ts"],
    totalBytes: 100 * 1024,
    maxKib: 500,
  });
  assert.equal(report.ok, true);
  assert.equal(report.violations.length, 0);
});
