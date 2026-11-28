import test from "node:test";
import assert from "node:assert/strict";

test("copy guard ignores minified identifiers and comments while inspecting actual string content", async () => {
  const { developmentCopyLeaks } = await import("./bundle-copy.mjs");
  assert.deepEqual(developmentCopyLeaks('this.addDetector(F3); /* "(F1)" */ const label="Search";'), []);
  assert.deepEqual(developmentCopyLeaks('const pattern=/"(F3)"/; const label="Search";'), []);
  assert.deepEqual(developmentCopyLeaks('const label="Missing (F3)";'), ["(F3)"]);
  assert.deepEqual(developmentCopyLeaks('const label="issue \\u0023531";'), ["issue #531"]);
  assert.deepEqual(developmentCopyLeaks("const label=`Search ${value} in this milestone`;"), ["in this milestone"]);
  assert.deepEqual(developmentCopyLeaks('const label=`Search ${fn("issue #548")} results`;'), ["issue #548"]);
  assert.deepEqual(developmentCopyLeaks('const label="persisted only"; const title="consumed at runtime";'), [
    "persisted only",
    "consumed at runtime",
  ]);
});
