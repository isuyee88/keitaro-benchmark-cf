import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildAdminPreviewConfig, buildPrimaryPreviewConfig, buildWranglerDevArgs } from "./preview-dual-worker.mjs";

test("buildPrimaryPreviewConfig strips remote-only and deploy-only blocks while preserving local bindings", () => {
  const config = buildPrimaryPreviewConfig({
    $schema: "node_modules/wrangler/config-schema.json",
    name: "keitaro-benchmark-cf",
    main: "index.js",
    compatibility_date: "2026-11-01",
    placement: { mode: "smart" },
    triggers: { crons: [] },
    routes: [{ pattern: "p.isuyee.com", custom_domain: true }],
    flagship: [{ binding: "FLAGS", app_id: "app-1" }],
    analytics: { binding: "ANALYTICS_SQL" },
    previews: { vars: { ENVIRONMENT: "preview" } },
    assets: { directory: "../client", binding: "ASSETS" },
    services: [{ binding: "ADMIN_WORKER", service: "keitaro-benchmark-admin" }],
    d1_databases: [{ binding: "DB", database_name: "db", database_id: "id-1" }],
    vars: { CLICK_ID_FORMAT: "unified" },
  });

  assert.equal(config.name, "keitaro-benchmark-cf");
  assert.equal(config.main, "index.js");
  assert.equal(config.assets.directory, "../client");
  assert.deepEqual(config.services, [{ binding: "ADMIN_WORKER", service: "keitaro-benchmark-admin" }]);
  assert.equal(config.d1_databases[0].binding, "DB");
  assert.equal(config.vars.CLICK_ID_FORMAT, "unified");
  assert.equal("$schema" in config, false);
  assert.equal("triggers" in config, false);
  assert.equal("placement" in config, false);
  assert.equal("routes" in config, false);
  assert.equal("flagship" in config, false);
  assert.equal("analytics" in config, false);
  assert.equal("previews" in config, false);
});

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

test("buildWranglerDevArgs wires both configs, port, persist-to, and optional env-file", () => {
  const withEnv = buildWranglerDevArgs({
    primaryConfig: "dist/keitaro_benchmark_cf/preview-primary.wrangler.json",
    adminConfigPath: ".wrangler/preview-admin.wrangler.json",
    port: 8787,
    persistTo: "/repo/.wrangler/state",
    envFile: "/repo/.dev.vars",
  });
  assert.deepEqual(withEnv, [
    "dev",
    "--config",
    "dist/keitaro_benchmark_cf/preview-primary.wrangler.json",
    "--config",
    ".wrangler/preview-admin.wrangler.json",
    "--port",
    "8787",
    "--show-interactive-dev-session=false",
    "--persist-to",
    "/repo/.wrangler/state",
    "--env-file",
    "/repo/.dev.vars",
  ]);

  const withoutEnv = buildWranglerDevArgs({
    primaryConfig: "a.json",
    adminConfigPath: "b.json",
    port: 8799,
  });
  assert.equal(withoutEnv.includes("--persist-to"), false);
  assert.equal(withoutEnv.includes("--env-file"), false);
  assert.equal(withoutEnv.includes("8799"), true);
});
