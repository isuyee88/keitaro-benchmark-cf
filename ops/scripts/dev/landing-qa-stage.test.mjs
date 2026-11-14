import assert from "node:assert/strict";
import { test } from "node:test";
import { executeQaStage, validQaBusiness } from "./landing-qa-stage.mjs";

const identity = { head: "a".repeat(40), tree: "b".repeat(40) };
const report = () => ({ kind: "landing-qa-local", environment: "local-workerd", remoteBindings: false, mocked: false, sourceTree: identity.tree, trackerChainTested: false, checks: [{ name: "workerd-sqlite", status: 0 }, { name: "browser-navigation", status: 0 }] });
function fixture(failure) {
  const calls = [];
  const io = {};
  for (const name of ["assertSource", "assertPreflight", "reuse", "build", "verify", "archive"]) io[name] = async (...args) => {
    calls.push({ name, args });
    if (name === failure) throw new Error(name);
    if (name === "reuse") return false;
    if (name === "build") return "f".repeat(64);
    if (name === "verify") return report();
  };
  return { calls, io };
}
test("QA stage runs real local acceptance then archives only an unchanged source", async () => {
  const f = fixture();
  const result = await executeQaStage(identity, f.io);
  assert.equal(result.reused, false);
  assert.deepEqual(f.calls.map(x => x.name), ["assertSource", "assertPreflight", "reuse", "build", "verify", "assertSource", "archive"]);
});
test("unchanged valid QA evidence is reused without rebuilding or repeated browser visits", async () => {
  const f = fixture(); f.io.reuse = async () => true;
  assert.equal((await executeQaStage(identity, f.io)).reused, true);
  assert.equal(f.calls.some(x => ["build", "verify", "archive"].includes(x.name)), false);
});
for (const field of ["environment", "remoteBindings", "mocked", "sourceTree", "trackerChainTested"]) {
  test(`QA report cannot misrepresent ${field}`, async () => {
    assert.equal(validQaBusiness({ ...report(), [field]: "invalid" }, identity.tree), false);
  });
}
test("QA report requires both executed workerd and browser checks without duplicates", () => {
  assert.equal(validQaBusiness(report(), identity.tree), true);
  for (const checks of [[], [{ name: "workerd-sqlite", status: 0 }], [...report().checks, report().checks[0]], report().checks.map(x => ({ ...x, status: 1 }))]) {
    assert.equal(validQaBusiness({ ...report(), checks }, identity.tree), false);
  }
});
for (const failure of ["assertSource", "assertPreflight", "build", "verify"]) {
  test(`failed ${failure} cannot produce a QA stage receipt`, async () => {
    const f = fixture(failure);
    await assert.rejects(executeQaStage(identity, f.io));
    assert.equal(f.calls.some(x => x.name === "archive"), false);
  });
}
