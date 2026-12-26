/**
 * Starts local dual-worker preview (Worker A `keitaro-benchmark-cf` + Worker B `keitaro-benchmark-admin`)
 * in a single Wrangler/Miniflare session so Worker A's `env.ADMIN_WORKER` Service Binding resolves
 * locally during Playwright E2E runs (`playwright.config.ts`).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseJsonc } from "./check-dual-worker-config.mjs";

function toPosixRelative(fromDir, targetPath) {
  return relative(fromDir, targetPath).replaceAll("\\", "/");
}

/** Strip remote-only and deploy-only blocks from Worker A's built Wrangler JSON for offline local preview. */
export function buildPrimaryPreviewConfig(primaryConfig) {
  const {
    $schema: _schema,
    triggers: _triggers,
    placement: _placement,
    previews: _previews,
    flagship: _flagship,
    analytics: _analytics,
    routes: _routes,
    ...rest
  } = primaryConfig;

  return rest;
}

/** Build a local-preview Wrangler JSON config for Worker B pointing at the built `dist/client` assets. */
export function buildAdminPreviewConfig(adminConfig, { root = process.cwd(), outDir = join(root, ".wrangler") } = {}) {
  const {
    $schema: _schema,
    triggers: _triggers,
    placement: _placement,
    previews: _previews,
    flagship: _flagship,
    analytics: _analytics,
    ...rest
  } = adminConfig;

  const mainSource = resolve(root, adminConfig.main ?? "src/index-admin.ts");
  const assetsDir = resolve(root, "dist/client");
  const d1Databases = Array.isArray(adminConfig.d1_databases)
    ? adminConfig.d1_databases.map((db) => ({
        ...db,
        ...(db.migrations_dir ? { migrations_dir: toPosixRelative(outDir, resolve(root, db.migrations_dir)) } : {}),
      }))
    : undefined;

  return {
    ...rest,
    main: toPosixRelative(outDir, mainSource),
    assets: {
      ...(adminConfig.assets ?? {}),
      directory: toPosixRelative(outDir, assetsDir),
    },
    ...(d1Databases ? { d1_databases: d1Databases } : {}),
  };
}

/** Build the multi-config `wrangler dev` CLI arguments for Worker A + Worker B. */
export function buildWranglerDevArgs({
  primaryConfig,
  adminConfigPath,
  port = 8787,
  persistTo = null,
  envFile = null,
}) {
  const args = [
    "dev",
    "--config",
    primaryConfig,
    "--config",
    adminConfigPath,
    "--port",
    String(port),
    "--show-interactive-dev-session=false",
  ];
  if (persistTo) {
    args.push("--persist-to", persistTo);
  }
  if (envFile) {
    args.push("--env-file", envFile);
  }
  return args;
}

function parsePort(argv) {
  const idx = argv.indexOf("--port");
  if (idx !== -1 && argv[idx + 1]) {
    const parsed = Number(argv[idx + 1]);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return 8787;
}

function main() {
  const root = process.cwd();
  const port = parsePort(process.argv.slice(2));
  const primarySourcePath = join(root, "dist/keitaro_benchmark_cf/wrangler.json");
  if (!existsSync(primarySourcePath)) {
    console.error(`[preview-dual-worker] Missing ${primarySourcePath}; run "npm run build" first.`);
    process.exit(2);
  }
  const primaryRaw = JSON.parse(readFileSync(primarySourcePath, "utf8"));
  const primaryConfigPath = join(dirname(primarySourcePath), "preview-primary.wrangler.json");
  const primaryPreviewConfig = buildPrimaryPreviewConfig(primaryRaw);
  writeFileSync(primaryConfigPath, JSON.stringify(primaryPreviewConfig, null, 2) + "\n", "utf8");

  const adminSourcePath = join(root, "wrangler.admin.jsonc");
  const adminRaw = parseJsonc(readFileSync(adminSourcePath, "utf8"));
  const outDir = join(root, ".wrangler");
  mkdirSync(outDir, { recursive: true });
  const adminConfigPath = join(outDir, "preview-admin.wrangler.json");
  const previewConfig = buildAdminPreviewConfig(adminRaw, { root, outDir });
  writeFileSync(adminConfigPath, JSON.stringify(previewConfig, null, 2) + "\n", "utf8");

  const dotDevVars = join(root, ".dev.vars");
  const wranglerBin = join(root, "node_modules/wrangler/bin/wrangler.js");
  const args = buildWranglerDevArgs({
    primaryConfig: primaryConfigPath,
    adminConfigPath,
    port,
    persistTo: join(outDir, "state"),
    envFile: existsSync(dotDevVars) ? dotDevVars : null,
  });

  const child = spawn(process.execPath, [wranglerBin, ...args], {
    cwd: root,
    stdio: "inherit",
    shell: false,
    windowsHide: true,
  });
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      child.kill(sig);
    });
  }
  child.on("exit", (code, signal) => {
    if (signal) process.exit(1);
    process.exit(code ?? 0);
  });
}

if (process.argv[1] && basename(process.argv[1]) === "preview-dual-worker.mjs") {
  main();
}
