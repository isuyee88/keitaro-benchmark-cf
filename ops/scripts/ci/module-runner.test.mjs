import assert from "node:assert/strict";
import test from "node:test";
import { MODULE_REGISTRY, buildModuleCommand, parseRunnerArgs } from "./module-runner.mjs";

test("parseRunnerArgs expands 'all' and validates unknown modules", () => {
  const all = parseRunnerArgs(["--modules", "all", "--mode", "sequential"]);
  assert.deepEqual(all.modules, Object.keys(MODULE_REGISTRY));
  assert.equal(all.mode, "sequential");

  const custom = parseRunnerArgs(["--modules=click,cache", "--fail-fast"]);
  assert.deepEqual(custom.modules, ["click", "cache"]);
  assert.equal(custom.failFast, true);

  assert.throws(() => parseRunnerArgs(["--modules", "nonexistent"]), /Unknown module/);
  assert.throws(() => parseRunnerArgs(["--mode", "invalid"]), /Invalid --mode/);
});

test("buildModuleCommand resolves canonical vitest or script entrypoints", () => {
  const clickCmd = buildModuleCommand("click", "/repo");
  assert.ok(clickCmd.args[0].endsWith("vitest.mjs"));
  assert.ok(clickCmd.args.includes("src/routes/click.test.ts"));

  const d1Cmd = buildModuleCommand("d1", "/repo");
  assert.ok(d1Cmd.args[0].endsWith("cf-bindings-audit.mjs"));
});
