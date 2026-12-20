import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

test("backup.yml notifies ci-origin-router on failure (#1749 P2)", () => {
  const yml = readFileSync(resolve(".github/workflows/backup.yml"), "utf8");
  assert.match(yml, /if:\s*failure\(\)/);
  assert.match(yml, /CI_ORIGIN_WEBHOOK_URL/);
  assert.match(yml, /ci-agent-dispatch\.mjs/);
  assert.match(yml, /WORKFLOW_NAME:\s*D1 Backup/);
});

test("backup-restore-drill.yml schedules weekly scratch D1 drill with guardrails and failure alert (#1749 P2)", () => {
  const yml = readFileSync(resolve(".github/workflows/backup-restore-drill.yml"), "utf8");
  assert.match(yml, /cron:\s*"0 4 \* \* 0"/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /keitaro-restore-drill-\*/);
  assert.match(yml, /ops\/scripts\/prod\/d1-restore-drill\.mjs/);
  assert.match(yml, /if:\s*failure\(\)/);
  assert.match(yml, /CI_ORIGIN_WEBHOOK_URL/);
  assert.match(yml, /ci-agent-dispatch\.mjs/);
  assert.match(yml, /WORKFLOW_NAME:\s*D1 Restore Drill/);
});
