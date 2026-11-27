import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unstable_getVarsForDev } from "wrangler";

const { cloudflareDevOptions, remoteDevConfig, prepareRemoteDevConfig } = await import("./cloudflare-dev.ts");
const { fixtureInputs, fixtureLocation } = await import("./local-fixture.mjs");

test("default and explicit local development disable remote bindings", () => {
  for (const mode of ["development", "test"]) {
    assert.deepEqual(cloudflareDevOptions({ command: "serve", mode }), {
      configPath: "wrangler.jsonc",
      remoteBindings: false,
    });
  }
});

test("remote overrides retain configured resource IDs and align AE reads/writes without mutation", () => {
  const config = {
    d1_databases: [{ binding: "DB", database_id: "db-id", migrations_dir: "migrations" }],
    kv_namespaces: [{ binding: "CACHE", id: "kv-id" }],
    analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "clicks" }],
    analytics: { binding: "ANALYTICS_SQL" },
    durable_objects: { bindings: [{ name: "UNIQUE_DO", class_name: "UniqueShard" }] },
    migrations: [{ tag: "v2-do", new_sqlite_classes: ["UniqueShard"] }],
    routes: [{ pattern: "example.com" }],
    previews: { d1_databases: [{ binding: "DB", database_id: "preview" }] },
  };
  const before = structuredClone(config);
  const options = cloudflareDevOptions({ command: "serve", mode: "remote" });
  assert.equal(options.remoteBindings, true);
  assert.equal(options.configPath, ".wrangler.dev-remote.jsonc");
  const override = remoteDevConfig(config);
  assert.equal(override.d1_databases.length, 1);
  assert.deepEqual(override.d1_databases, [{ ...config.d1_databases[0], remote: true }]);
  assert.deepEqual(override.kv_namespaces, [{ ...config.kv_namespaces[0], remote: true }]);
  assert.deepEqual(override.analytics_engine_datasets, [{ ...config.analytics_engine_datasets[0], remote: true }]);
  assert.deepEqual(override.analytics, { binding: "ANALYTICS_SQL", remote: true });
  assert.deepEqual(override.durable_objects, config.durable_objects);
  assert.deepEqual(override.migrations, config.migrations);
  assert.deepEqual(config, before);
  assert.notEqual(override.d1_databases, config.d1_databases);
});

test("build and preview never inherit dev remote overrides even when mode=remote", () => {
  const original = process.env.CF_REMOTE_BINDINGS;
  process.env.CF_REMOTE_BINDINGS = "1";
  try {
    const expected = { configPath: "wrangler.jsonc", remoteBindings: false };
    assert.deepEqual(cloudflareDevOptions({ command: "build", mode: "remote" }), expected);
    assert.deepEqual(cloudflareDevOptions({ command: "serve", mode: "remote", isPreview: true }), expected);
  } finally {
    if (original === undefined) delete process.env.CF_REMOTE_BINDINGS;
    else process.env.CF_REMOTE_BINDINGS = original;
  }
});

test("explicit offline mode overrides an inherited remote opt-in", () => {
  const original = process.env.CF_REMOTE_BINDINGS;
  process.env.CF_REMOTE_BINDINGS = "1";
  try {
    assert.deepEqual(cloudflareDevOptions({ command: "serve", mode: "offline" }), {
      configPath: ".wrangler/fixture-config/wrangler.jsonc",
      remoteBindings: false,
      persistState: { path: fixtureLocation(process.cwd(), fixtureInputs(process.cwd())) },
    });
    assert.deepEqual(cloudflareDevOptions({ command: "build", mode: "offline" }), {
      configPath: "wrangler.jsonc",
      remoteBindings: false,
    });
  } finally {
    if (original === undefined) delete process.env.CF_REMOTE_BINDINGS;
    else process.env.CF_REMOTE_BINDINGS = original;
  }
});

test("generated remote config parses JSONC, preserves paths and never copies local secrets", async () => {
  const root = mkdtempSync(join(tmpdir(), "track-cf-dev-"));
  writeFileSync(
    join(root, "wrangler.jsonc"),
    `{
    // Relative paths must remain relative to the project root.
    "main": "src/index.ts",
    "d1_databases": [{"binding":"DB", "database_id":"configured-db", "migrations_dir":"migrations"}],
  }`,
  );
  writeFileSync(join(root, ".dev.vars"), "LOCAL_SECRET=should-stay-in-dev-vars\n");
  await prepareRemoteDevConfig(root);
  const path = join(root, ".wrangler.dev-remote.jsonc");
  const content = readFileSync(path, "utf8");
  const config = JSON.parse(content);
  assert.equal(config.main, "src/index.ts");
  assert.deepEqual(config.d1_databases, [
    { binding: "DB", database_id: "configured-db", migrations_dir: "migrations", remote: true },
  ]);
  assert.ok(!content.includes("should-stay-in-dev-vars"));
  await prepareRemoteDevConfig(root);
  assert.equal(readFileSync(path, "utf8"), content);
  assert.deepEqual(JSON.parse(JSON.stringify(remoteDevConfig({}))), { vars: { ENVIRONMENT: "prod" } });
});

test("rejects remote startup when actual Wrangler local variables override the production dataset role", async () => {
  const root = mkdtempSync(join(tmpdir(), "track-cf-dev-role-"));
  const path = join(root, "wrangler.jsonc");
  const localVariables = "ENVIRONMENT=preview\nLOCAL_SECRET=fixture-private-value\n";
  writeFileSync(path, "{}");
  writeFileSync(join(root, ".dev.vars"), localVariables);
  // Exercise the real loader: a config-only assertion misses local secret precedence.
  const effective = unstable_getVarsForDev(path, undefined, { ENVIRONMENT: "prod" }, undefined, true);
  assert.equal(effective.ENVIRONMENT.value, "preview");
  await assert.rejects(
    () => prepareRemoteDevConfig(root),
    (error) =>
      error instanceof Error &&
      error.message === "Remote development requires the effective ENVIRONMENT to be prod." &&
      !error.message.includes("fixture-private-value"),
  );
  assert.equal(readFileSync(join(root, ".dev.vars"), "utf8"), localVariables);
});

test("accepts an explicit matching local production role without copying or changing its secrets", async () => {
  const root = mkdtempSync(join(tmpdir(), "track-cf-dev-role-"));
  const localVariables = "ENVIRONMENT=prod\nLOCAL_SECRET=fixture-private-value\n";
  writeFileSync(join(root, "wrangler.jsonc"), "{}");
  writeFileSync(join(root, ".dev.vars"), localVariables);
  await prepareRemoteDevConfig(root);
  const generated = readFileSync(join(root, ".wrangler.dev-remote.jsonc"), "utf8");
  assert.equal(JSON.parse(generated).vars.ENVIRONMENT, "prod");
  assert.ok(!generated.includes("fixture-private-value"));
  assert.equal(readFileSync(join(root, ".dev.vars"), "utf8"), localVariables);
});

test("rejects a named Cloudflare environment inherited by remote development", async () => {
  const root = mkdtempSync(join(tmpdir(), "track-cf-dev-named-"));
  writeFileSync(join(root, "wrangler.jsonc"), "{}");
  const previous = process.env.CLOUDFLARE_ENV;
  process.env.CLOUDFLARE_ENV = "fixture-named-environment";
  try {
    await assert.rejects(() => prepareRemoteDevConfig(root), {
      message: "Remote development requires the root Cloudflare configuration without a named environment.",
    });
  } finally {
    if (previous === undefined) delete process.env.CLOUDFLARE_ENV;
    else process.env.CLOUDFLARE_ENV = previous;
  }
});

test("checks the actual Vite mode for named-environment overrides in dotenv files", async () => {
  for (const mode of ["remote", "development"]) {
    const root = mkdtempSync(join(tmpdir(), "track-cf-dev-dotenv-"));
    writeFileSync(join(root, "wrangler.jsonc"), "{}");
    writeFileSync(join(root, `.env.${mode}`), "CLOUDFLARE_ENV=fixture-named-environment\n");
    await assert.rejects(() => prepareRemoteDevConfig(root, mode), {
      message: "Remote development requires the root Cloudflare configuration without a named environment.",
    });
  }
});

test("Vite actually uses the mode helper", () => {
  const vite = readFileSync(new URL("../../../vite.config.ts", import.meta.url), "utf8");
  assert.match(vite, /cloudflareDevOptions\(env\)/);
  assert.match(vite, /cloudflare\(options\)/);
});

test("remote AE startup requires the reviewed checkout-local lifecycle adapter before writing config", async () => {
  const root = mkdtempSync(join(tmpdir(), "track-cf-dev-ae-lifecycle-"));
  writeFileSync(
    join(root, "wrangler.jsonc"),
    JSON.stringify({
      analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "fixture" }],
    }),
  );
  await assert.rejects(() => prepareRemoteDevConfig(root), /Analytics Engine/i);
  assert.throws(() => readFileSync(join(root, ".wrangler.dev-remote.jsonc")), { code: "ENOENT" });
});
