import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { evaluateAlignment, parseHealthTag } from "./check-baseline-alignment.mjs";

const SHA = "ca6e428025cd73c83e2c14d57d6e3fb0f57d30f9";
const OTHER = "5bd4cb8e0000000000000000000000000000000a";
const LOCAL_MIGRATIONS = ["0091_a.sql", "0092_b.sql", "0093_c.sql"];

describe("baseline alignment: parseHealthTag", () => {
  it("extracts the commit sha from a gh-<40 hex> deployment tag", () => {
    assert.equal(parseHealthTag({ cloudflareVersion: { tag: `gh-${SHA}` } }), SHA);
  });

  it("returns null for missing/malformed tags instead of guessing", () => {
    assert.equal(parseHealthTag({}), null);
    assert.equal(parseHealthTag({ cloudflareVersion: { tag: "gh-abc" } }), null);
    assert.equal(parseHealthTag(null), null);
    assert.equal(parseHealthTag({ cloudflareVersion: { tag: `gh-${OTHER}` } }), OTHER);
  });
});

describe("baseline alignment: evaluateAlignment", () => {
  it("passes when local main, origin/main and the deployed tag agree and migrations are in sync", () => {
    const result = evaluateAlignment({
      localMain: SHA,
      originMain: SHA,
      prodSha: SHA,
      remoteMigrations: LOCAL_MIGRATIONS,
      localMigrations: LOCAL_MIGRATIONS,
    });
    assert.equal(result.aligned, true);
    assert.deepEqual(result.drift, []);
    assert.deepEqual(result.pending, []);
  });

  it("fails when the local main ref is stale (the drift that hid 71 undeployed commits)", () => {
    const result = evaluateAlignment({
      localMain: OTHER,
      originMain: SHA,
      prodSha: SHA,
      remoteMigrations: LOCAL_MIGRATIONS,
      localMigrations: LOCAL_MIGRATIONS,
    });
    assert.equal(result.aligned, false);
    assert.match(result.drift.join(), /本地 main/);
  });

  it("fails when production is behind origin/main and reports pending migrations separately", () => {
    const result = evaluateAlignment({
      localMain: SHA,
      originMain: SHA,
      prodSha: OTHER,
      remoteMigrations: LOCAL_MIGRATIONS.slice(0, 2),
      localMigrations: LOCAL_MIGRATIONS,
    });
    assert.equal(result.aligned, false);
    assert.match(result.drift.join(), /生产版本/);
    assert.deepEqual(result.pending, ["0093_c.sql"]);
  });

  it("treats remote-ahead migrations as drift (database changed outside the repo)", () => {
    const result = evaluateAlignment({
      localMain: SHA,
      originMain: SHA,
      prodSha: SHA,
      remoteMigrations: [...LOCAL_MIGRATIONS, "0099_outside.sql"],
      localMigrations: LOCAL_MIGRATIONS,
    });
    assert.equal(result.aligned, false);
    assert.match(result.drift.join(), /0099_outside\.sql/);
  });

  it("keeps unverified production/migrations as notes, never as a silent pass", () => {
    const result = evaluateAlignment({
      localMain: SHA,
      originMain: SHA,
      prodSha: null,
      remoteMigrations: null,
      localMigrations: LOCAL_MIGRATIONS,
    });
    assert.equal(result.aligned, true);
    assert.match(result.notes.join(), /未提供/);
    assert.match(result.notes.join(), /未核验/);
  });

  it("fails closed when origin/main cannot be resolved", () => {
    const result = evaluateAlignment({
      localMain: SHA,
      originMain: null,
      prodSha: null,
      remoteMigrations: null,
      localMigrations: LOCAL_MIGRATIONS,
    });
    assert.equal(result.aligned, false);
    assert.match(result.drift.join(), /origin\/main 不可解析/);
  });
});
