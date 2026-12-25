import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Builds the `wrangler deploy` argument list for syncing Worker B (`keitaro-benchmark-admin`)
 * with the exact same `dist/client` build uploaded to Worker A (`keitaro-benchmark-cf`).
 * Prevents `/assets/*` (Worker A edge assets) vs `/` `index.html` (Worker B ASSETS) hash skew.
 */
export function buildAdminWorkerDeployArgs({ sha, releaseId, root = process.cwd() }) {
  const configPath = resolve(root, "wrangler.admin.jsonc");
  const assetsDir = resolve(root, "dist/client");
  return [
    "deploy",
    "--config",
    configPath,
    "--assets",
    assetsDir,
    "--var",
    "ENVIRONMENT:prod",
    "--tag",
    `gh-${sha}`,
    "--message",
    `commit=${sha} source=local admin-sync release=${releaseId}`,
  ];
}

export function syncDeployAdminWorker({ sha, releaseId, root = process.cwd(), runWrangler }) {
  const configPath = resolve(root, "wrangler.admin.jsonc");
  if (!existsSync(configPath)) {
    return { skipped: true, reason: "no_admin_config" };
  }
  const assetsDir = resolve(root, "dist/client");
  if (!existsSync(assetsDir)) {
    throw new Error(`Admin Worker sync deploy failed: missing built assets directory ${assetsDir}`);
  }
  const args = buildAdminWorkerDeployArgs({ sha, releaseId, root });
  runWrangler(args);
  return { skipped: false, args };
}
