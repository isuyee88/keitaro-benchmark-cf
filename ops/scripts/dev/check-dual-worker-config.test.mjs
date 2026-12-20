import test from "node:test";
import assert from "node:assert/strict";
import { checkDualWorkerInvariants, parseJsonc } from "./check-dual-worker-config.mjs";

test("parseJsonc strips line/block comments and trailing commas while preserving URLs", () => {
  const parsed = parseJsonc(`{
    // comment
    "url": "https://p.isuyee.com", /* block */
    "arr": [1, 2,],
  }`);
  assert.deepEqual(parsed, { url: "https://p.isuyee.com", arr: [1, 2] });
});

test("checkDualWorkerInvariants accepts valid Worker B skeleton", () => {
  const res = checkDualWorkerInvariants({
    workerA: { routes: [{ pattern: "p.isuyee.com" }], triggers: { crons: ["*/5 * * * *"] } },
    workerB: { placement: { mode: "smart" } },
    adminEntrySource: `import { app } from "./app"; export default { fetch: app.fetch };`,
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
});

test("checkDualWorkerInvariants rejects cron overlap, route overlap, missing smart placement, and DO leakage", () => {
  const res = checkDualWorkerInvariants({
    workerA: { routes: [{ pattern: "p.isuyee.com" }], triggers: { crons: ["*/5 * * * *"] } },
    workerB: {
      routes: [{ pattern: "p.isuyee.com" }],
      triggers: { crons: ["*/5 * * * *"] },
      durable_objects: { bindings: [{ name: "UNIQUE_DO", class_name: "UniqueShard" }] },
    },
    adminEntrySource: `import { UniqueShard } from "./durable/UniqueShard";`,
  });
  assert.equal(res.ok, false);
  assert.equal(res.errors.length, 5);
});
