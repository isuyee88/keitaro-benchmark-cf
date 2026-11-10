import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const guard = join(dirname(fileURLToPath(import.meta.url)), "expand-only-guard.mjs");

function check(sql) {
  const base = resolve(tmpdir());
  const root = mkdtempSync(join(base, "eog-tokens-"));
  assert.ok(resolve(root).startsWith(base + sep), "Fixture cleanup escaped temporary directory");
  try {
    mkdirSync(join(root, "migrations"));
    writeFileSync(join(root, "migrations", "0001_test.sql"), sql);
    writeFileSync(join(root, "applied.json"), "[]");
    const result = spawnSync(process.execPath, [guard], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, EOG_MOCK_APPLIED: join(root, "applied.json") },
    });
    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const sql of [
  "DROP\nTABLE offers;",
  "DROP  TABLE offers;",
  "DROP/* separator */TABLE offers;",
  "DROP -- separator\n TABLE offers;",
  "ALTER TABLE offers DROP price;",
  'ALTER\nTABLE "odd;table"\nDROP "price";',
  "ALTER TABLE offers DROP\nCOLUMN price;",
  "ALTER TABLE offers RENAME TO old_offers;",
]) {
  test(`blocks destructive SQL: ${JSON.stringify(sql)}`, () => {
    const result = check(sql);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /0001_test\.sql/);
  });
}

for (const sql of [
  "-- DROP TABLE old\n/* RENAME old */ CREATE TABLE offers(id TEXT);",
  "CREATE TABLE offers(note TEXT DEFAULT 'DROP TABLE; RENAME');",
  "INSERT INTO notes VALUES ('it''s DROP TABLE'); ALTER TABLE offers ADD COLUMN price REAL;",
  'CREATE TABLE "RENAME" ("DROP COLUMN" TEXT);',
  "CREATE TABLE `RENAME` ([DROP TABLE] TEXT);",
  "ALTER TABLE offers ADD COLUMN price REAL; SELECT 'DROP';",
]) {
  test(`allows expansion and quoted text: ${JSON.stringify(sql)}`, () => {
    const result = check(sql);
    assert.equal(result.status, 0, result.output);
  });
}

test("reports the destructive keyword's source line", () => {
  const result = check("-- explanation\nCREATE TABLE added(id TEXT);\nDROP\nTABLE offers;");
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /L3: DROP/);
});
