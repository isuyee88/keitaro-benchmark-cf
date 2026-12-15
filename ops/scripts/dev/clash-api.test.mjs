import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { parseClashSecret, readLocalClashSecret } from "./clash-api.mjs";

test("parseClashSecret reads the top-level secret line only", () => {
  assert.equal(parseClashSecret("mode: rule\nsecret: clash2026\nmixed-port: 7897\n"), "clash2026");
  assert.equal(parseClashSecret('secret: "abc-def"\n'), "abc-def");
  assert.equal(parseClashSecret("proxies:\n  - name: x\n    secret: nested\n"), "");
  assert.equal(parseClashSecret(""), "");
});

test("readLocalClashSecret prefers env and falls back to CLASH_CONFIG", () => {
  assert.equal(readLocalClashSecret({ CLASH_SECRET: "from-env" }), "from-env");
  const dir = mkdtempSync(join(tmpdir(), "clash-api-"));
  try {
    const file = join(dir, "config.yaml");
    writeFileSync(file, "external-controller: 127.0.0.1:9097\nsecret: local-secret\n", "utf8");
    assert.equal(readLocalClashSecret({ CLASH_CONFIG: file }), "local-secret");
    assert.equal(readLocalClashSecret({ CLASH_CONFIG: join(dir, "missing.yaml") }), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
