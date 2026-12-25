import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildAdminPreviewConfig, buildWranglerDevArgs } from "./preview-dual-worker.mjs";

test("buildAdminPreviewConfig resolves relative paths and strips remote/cron blocks", () => {
  const root = "/repo";
  const outDir = join(root, ".wrangler");
  const config = buildAdminPreviewConfig(
    {
      $schema: "node_modules/wrangler/config-schema.json",
      name: "keitaro-benchmark-admin",
      main: "src/index-admin.ts",
      compatibility_date: "2026-11-01",
      placement: { mode: "smart" },
      triggers: { crons: ["*/5 * * * *"] },
      flagship: [{ binding: "FLAGS", app_id: "app-1" }],
      analytics: { binding: "ANALYTICS_SQL" },
      previews: { vars: { ENVIRONMENT: "preview" } },
      assets: { not_found_handling: "single-page-application", binding: "ASSETS" },
      d1_databases: [{ binding: "DB", database_name: "db", database_id: "id-1", migrations_dir: "migrations" }],
      vars: { EDGE_FP_INJECTION: "true" },
    },
    { root, outDir },
  );

  assert.equal(config.name, "keitaro-benchmark-admin");
  assert.equal(config.main, "../src/index-admin.ts");
  assert.equal(config.assets.directory, "../dist/client");
  assert.equal(config.assets.binding, "ASSETS");
  assert.equal(config.d1_databases[0].migrations_dir, "../migrations");
  assert.equal(config.vars.EDGE_FP_INJECTION, "true");
  assert.equal("triggers" in config, false);
  assert.equal("placement" in config, false);
  assert.equal("flagship" in config, false);
  assert.equal("analytics" in config, false);
  assert.equal("previews" in config, false);
});

test("buildWranglerDevArgs wires both configs, port, and optional env-file", () => {
  const withEnv = buildWranglerDevArgs({
    primaryConfig: "dist/keitaro_benchmark_cf/wrangler.json",
    adminConfigPath: ".wrangler/preview-admin.wrangler.json",
    port: 8787,
    envFile: "/repo/.dev.vars",
  });
  assert.deepEqual(withEnv, [
    "dev",
    "--config",
    "dist/keitaro_benchmark_cf/wrangler.json",
    "--config",
    ".wrangler/preview-admin.wrangler.json",
    "--port",
    "8787",
    "--show-interactive-dev-session=false",
    "--env-file",
    "/repo/.dev.vars",
  ]);

  const withoutEnv = buildWranglerDevArgs({
    primaryConfig: "a.json",
    adminConfigPath: "b.json",
    port: 8799,
  });
  assert.equal(withoutEnv.includes("--env-file"), false);
  assert.equal(withoutEnv.includes("8799"), true);
});
