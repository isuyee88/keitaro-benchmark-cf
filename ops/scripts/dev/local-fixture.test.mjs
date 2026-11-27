import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const fixture = await import("./local-fixture.mjs").catch(() => ({}));

test("complete migration chain and deterministic related fixture cover shared/global/inactive/legacy boundaries", () => {
  assert.equal(typeof fixture.fixtureInputs, "function", "local fixture bootstrap required");
  const inputs = fixture.fixtureInputs(process.cwd());
  const db = new DatabaseSync(":memory:");
  try {
    for (const file of inputs.migrations) db.exec(readFileSync(file.path, "utf8"));
    db.exec(readFileSync(inputs.fixturePath, "utf8"));
    assert.equal(db.prepare("SELECT value FROM app_meta WHERE key='schema_version'").get().value, inputs.schemaVersion);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM campaign_flows WHERE flow_id=9101").get().n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM flows WHERE campaign_id IS NULL AND id=9102").get().n, 1);
    assert.equal(db.prepare("SELECT state FROM campaign_flows WHERE flow_id=9103").get().state, "inactive");
    assert.equal(db.prepare("SELECT legacy_id FROM flows WHERE id=9104").get().legacy_id, "fixture-legacy-flow");
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM campaign_flows cf LEFT JOIN campaigns c ON c.id=cf.campaign_id LEFT JOIN flows f ON f.id=cf.flow_id WHERE c.id IS NULL OR f.id IS NULL",
        )
        .get().n,
      0,
    );
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM flow_schema_rows r LEFT JOIN offers o ON o.id=r.offer_id LEFT JOIN landings l ON l.id=r.landing_id WHERE o.id IS NULL OR l.id IS NULL",
        )
        .get().n,
      0,
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM offers WHERE url NOT LIKE 'http://127.0.0.1:%'").get().n, 0);
    assert.deepEqual(fixture.fixtureInputs(process.cwd()), inputs);
  } finally {
    db.close();
  }
});

test("bootstrap only issues local migrations and keeps existing state and remote secrets untouched", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "track-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inputs = fixture.fixtureInputs(process.cwd());
  for (const path of [
    ...fixture.FIXTURE_TOOLING,
    fixture.FIXTURE_SQL,
    ...inputs.migrations.map((m) => "migrations/" + m.name),
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), readFileSync(path));
  }
  writeFileSync(join(root, ".dev.vars"), "SECRET=remote-value-never-copy\n");
  mkdirSync(join(root, ".wrangler/state"), { recursive: true });
  writeFileSync(join(root, ".wrangler/state/existing"), "keep-me");
  const calls = [];
  const options = {
    inspectSource: () => ({ head: "a".repeat(40), sourceTree: "b".repeat(40), clean: true }),
    invoke: (_root, _program, args) => {
      calls.push(args);
      assert.ok(args.includes("--local"));
      assert.ok(!args.includes("--remote"));
      return "";
    },
  };
  const first = await fixture.prepareLocalFixture(root, options);
  assert.equal(first.reused, false);
  assert.equal(calls.length, 2);
  const config = JSON.parse(readFileSync(first.configPath, "utf8"));
  assert.equal(config.routes, undefined);
  assert.equal(config.analytics, undefined);
  assert.equal(config.triggers, undefined);
  assert.equal(config.d1_databases[0].remote, false);
  assert.equal(config.vars.ENVIRONMENT, "local-fixture");
  assert.doesNotMatch(JSON.stringify(config), /remote-value-never-copy|3f392432/);
  assert.equal(readFileSync(join(root, ".wrangler/state/existing"), "utf8"), "keep-me");
  assert.equal((await fixture.prepareLocalFixture(root, options)).reused, true);
  assert.equal(calls.length, 2);
  assert.equal(readFileSync(join(root, ".dev.vars"), "utf8"), "SECRET=remote-value-never-copy\n");
  writeFileSync(join(first.state, "fixture.json"), "{}");
  await assert.rejects(fixture.prepareLocalFixture(root, options), /preserved/);
  assert.equal(calls.length, 2);
  assert.ok(existsSync(join(first.state, "fixture.json")));
});

test("fixture state is isolated by worktree and input hashes and never uses old .wrangler/state", () => {
  assert.equal(typeof fixture.fixtureLocation, "function");
  const a = fixture.fixtureLocation("C:/test/worktree-a", {
    schemaSha256: "a".repeat(64),
    fixtureSha256: "b".repeat(64),
    toolingSha256: "c".repeat(64),
  });
  const b = fixture.fixtureLocation("C:/test/worktree-b", {
    schemaSha256: "a".repeat(64),
    fixtureSha256: "b".repeat(64),
    toolingSha256: "c".repeat(64),
  });
  const c = fixture.fixtureLocation("C:/test/worktree-a", {
    schemaSha256: "d".repeat(64),
    fixtureSha256: "b".repeat(64),
    toolingSha256: "c".repeat(64),
  });
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.doesNotMatch(a.replaceAll("\\", "/"), /\.wrangler\/state(?:\/|$)/);
});
