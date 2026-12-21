import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { stripJsonc } from "./cf-bindings-audit.mjs";
import { checkCfTypegenDrift } from "./check-cf-typegen-drift.mjs";

test("repo wrangler.jsonc passes cf:typegen ratchet drift check (#1749 P3B)", () => {
  const wranglerConfig = JSON.parse(stripJsonc(readFileSync(resolve("wrangler.jsonc"), "utf8")));
  const dtsContent = readFileSync(resolve("worker-configuration.d.ts"), "utf8");
  const res = checkCfTypegenDrift({ wranglerConfig, dtsContent });
  assert.equal(res.ok, true, `Unexpected new drift: ${res.newMissing.join(", ")}`);
});

test("checkCfTypegenDrift fails when a new binding or var is added without updating worker-configuration.d.ts", () => {
  const res = checkCfTypegenDrift({
    wranglerConfig: {
      d1_databases: [{ binding: "DB" }],
      vars: { TRACKER_ORIGIN: "https://p.isuyee.com", NEW_UNSYNCED_VAR: "1" },
    },
    dtsContent: `interface __BaseEnv_Env {\n\tDB: D1Database;\n\tTRACKER_ORIGIN: "https://p.isuyee.com";\n}\n`,
    allowedLegacyMissing: new Set(),
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.newMissing, ["NEW_UNSYNCED_VAR"]);
});
