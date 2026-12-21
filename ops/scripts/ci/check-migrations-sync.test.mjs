import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { checkMigrationsSync, extractRegisteredMigrations } from "./check-migrations-sync.mjs";

test("repo migrations/ and src/lib/testing/sqlite-d1.ts are in sync (#1749 P3B)", () => {
  const diskFiles = readdirSync(resolve("migrations")).filter((f) => f.endsWith(".sql"));
  const src = readFileSync(resolve("src/lib/testing/sqlite-d1.ts"), "utf8");
  const registeredFiles = extractRegisteredMigrations(src);
  const res = checkMigrationsSync({ diskFiles, registeredFiles });
  assert.equal(res.ok, true, `Unexpected sync issues: ${res.issues.join("; ")}`);
});

test("checkMigrationsSync catches unregistered, missing-on-disk, duplicate, and out-of-order entries", () => {
  const res = checkMigrationsSync({
    diskFiles: ["0001_a.sql", "0002_b.sql", "0003_c.sql"],
    registeredFiles: ["0002_b.sql", "0001_a.sql", "0001_a.sql", "9999_ghost.sql"],
    exclusions: new Set(),
  });
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.includes("0003_c.sql")));
  assert.ok(res.issues.some((i) => i.includes("9999_ghost.sql")));
  assert.ok(res.issues.some((i) => i.includes("重复注册")));
  assert.ok(res.issues.some((i) => i.includes("非严格递增")));
});
