#!/usr/bin/env node
// Read-only cf diagnostics; deployment and migration remain on the repository wrappers.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ACCOUNT = /^[a-f0-9]{32}$/i;
const DATASET = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SQL =
  /^SELECT 1 AS readable FROM [A-Za-z_][A-Za-z0-9_]{0,127} WHERE timestamp > NOW\(\) - INTERVAL '1' MINUTE LIMIT 1 FORMAT JSON$/;
const DEFAULT_TIMEOUT = 20_000;

export function assertReadOnly(args) {
  const d1 =
    args.length === 5 &&
    args[0] === "d1" &&
    args[1] === "get" &&
    UUID.test(args[2]) &&
    args[3] === "--fields" &&
    args[4] === "uuid,name";
  const ae =
    args.length === 5 &&
    args[0] === "analytics_engine" &&
    args[1] === "sql" &&
    args[2] === "query" &&
    args[3] === "--body" &&
    SQL.test(args[4]);
  if (!d1 && !ae) throw new Error("Unsupported diagnostic command");
}

export function parseCfJson(raw) {
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value) || ("success" in value && value.success !== true))
    throw new Error("Invalid cf response");
  return "success" in value && "result" in value ? value.result : value;
}

export function resolveCfEntry({ cwd = process.cwd(), env = process.env, exists = existsSync } = {}) {
  if (env.CF_CLI_PATH) return exists(env.CF_CLI_PATH) ? env.CF_CLI_PATH : null;
  const candidates = [
    join(cwd, "node_modules", "cf", "bin", "cf"),
    ...(env.APPDATA ? [join(env.APPDATA, "npm", "node_modules", "cf", "bin", "cf")] : []),
    ...(env.PATH ?? env.Path ?? "")
      .split(delimiter)
      .filter(Boolean)
      .flatMap((directory) => [
        join(directory, "node_modules", "cf", "bin", "cf"),
        join(directory, "..", "lib", "node_modules", "cf", "bin", "cf"),
      ]),
  ];
  return candidates.find(exists) ?? null;
}

// Invoke Node directly, including on Windows: no command shell, quoting, or npm shim.
export function executeReadOnly(args, { env, timeoutMs, cfEntry, spawn = spawnSync }) {
  assertReadOnly(args);
  return spawn(process.execPath, [cfEntry, ...args], {
    env: { ...env, CI: "true", NO_COLOR: "1", DEBUG: "", CF_TELEMETRY_DISABLED: "true" },
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
  });
}

const check = (resource, status, code) => ({ resource, status, code });
const failure = (code) => ({ schemaVersion: 1, exitCode: 1, checks: [check("configuration", "fail", code)] });

export async function runDoctor({ config, env = process.env, run, timeoutMs = DEFAULT_TIMEOUT, cfEntry } = {}) {
  if (!ACCOUNT.test(env.CLOUDFLARE_ACCOUNT_ID ?? "")) return failure("invalid_account");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) return failure("invalid_timeout");
  const db = config?.d1_databases?.find((binding) => binding.binding === "DB");
  const ae = config?.analytics_engine_datasets?.find((binding) => binding.binding === "CLICK_AE");
  if (
    !db ||
    !UUID.test(db.database_id ?? "") ||
    typeof db.database_name !== "string" ||
    !db.database_name ||
    !ae ||
    !DATASET.test(ae.dataset ?? "") ||
    config?.analytics?.binding !== "ANALYTICS_SQL"
  )
    return failure("invalid_bindings");
  const entry = cfEntry ?? resolveCfEntry({ env });
  if (!run && !entry) return { schemaVersion: 1, exitCode: 2, checks: [check("cf", "unavailable", "cli_missing")] };
  const commands = [
    { resource: "d1", args: ["d1", "get", db.database_id, "--fields", "uuid,name"] },
    {
      resource: "analytics_engine",
      args: [
        "analytics_engine",
        "sql",
        "query",
        "--body",
        `SELECT 1 AS readable FROM ${ae.dataset} WHERE timestamp > NOW() - INTERVAL '1' MINUTE LIMIT 1 FORMAT JSON`,
      ],
    },
  ];
  const checks = [];
  for (const command of commands) {
    try {
      assertReadOnly(command.args);
      const result = await (run ?? executeReadOnly)(command.args, { env, timeoutMs, cfEntry: entry });
      if (result.error || result.status !== 0) {
        const code =
          result.error?.code === "ETIMEDOUT"
            ? "timeout"
            : result.error?.code === "ENOENT"
              ? "cli_missing"
              : "remote_unavailable";
        checks.push(check(command.resource, "unavailable", code));
        continue;
      }
      const response = parseCfJson(result.stdout);
      if (command.resource === "d1") {
        checks.push(
          response?.uuid === db.database_id && response?.name === db.database_name
            ? check("d1", "pass", "ok")
            : check("d1", "fail", "target_mismatch"),
        );
      } else {
        const valid =
          Array.isArray(response?.meta) &&
          response.meta.length === 1 &&
          response.meta[0]?.name === "readable" &&
          Array.isArray(response.data) &&
          (response.rows === 0 || response.rows === 1) &&
          response.rows === response.data.length &&
          response.data.every((row) => row?.readable === 1 || row?.readable === "1");
        checks.push(check(command.resource, valid ? "pass" : "unavailable", valid ? "ok" : "invalid_response"));
      }
    } catch {
      // Never echo raw tool responses/errors: auth, headers and returned data may contain secrets.
      checks.push(check(command.resource, "unavailable", "invalid_response"));
    }
  }
  return {
    schemaVersion: 1,
    exitCode: checks.some((item) => item.status === "fail")
      ? 1
      : checks.some((item) => item.status === "unavailable")
        ? 2
        : 0,
    targets: { d1: db.database_name, databaseId: db.database_id, dataset: ae.dataset },
    checks,
  };
}

async function main() {
  if (process.argv.length > 2) return failure("unsupported_arguments");
  try {
    // Wrangler parses its own JSONC; no copied resource IDs and no ad-hoc comment stripping.
    const { unstable_readConfig } = await import("wrangler");
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const config = unstable_readConfig({ config: join(root, "wrangler.jsonc") });
    return await runDoctor({ config });
  } catch {
    return failure("invalid_configuration");
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = await main();
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.exitCode;
}
