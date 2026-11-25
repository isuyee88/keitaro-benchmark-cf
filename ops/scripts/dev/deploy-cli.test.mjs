import test from "node:test";
import assert from "node:assert/strict";

const cli = await import("./deploy-cli.mjs").catch(() => ({}));

test("deploy CLI defaults to strict and accepts one bypass flag", () => {
  assert.deepEqual(cli.parseDeployFlags([]), { yes: false, bypass: false });
  assert.deepEqual(cli.parseDeployFlags(["--yes"]), { yes: true, bypass: false });
  assert.deepEqual(cli.parseDeployFlags(["--yes", "--bypass"]), { yes: true, bypass: true });
});

test("deploy CLI rejects unknown or duplicate flags", () => {
  for (const flags of [["--full"], ["--yes", "--yes"], ["--bypass", "--bypass"], ["--bypass=1"]])
    assert.throws(() => cli.parseDeployFlags(flags));
});
