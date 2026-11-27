import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FIXTURE_SQL = "ops/fixtures/local-development.sql";
export const FIXTURE_TOOLING = [
  "ops/scripts/dev/local-fixture.mjs",
  "ops/scripts/dev/local-fixture-worker.ts",
  "ops/scripts/dev/cloudflare-dev.ts",
  "vite.config.ts",
  "wrangler.jsonc",
  "package-lock.json",
];
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const LOCAL_CREDENTIALS = Object.freeze({
  ADMIN_USERNAME: "fixture-admin",
  ADMIN_PASSWORD: "fixture-only-password",
  ADMIN_JWT_SECRET: "local-fixture-jwt-never-a-production-secret",
  POSTBACK_KEY: "local-fixture-postback-only",
  CLICK_TOKEN_SECRET: "local-fixture-click-never-a-production-secret",
  CLICK_TOKEN_SECRET_V1: "local-fixture-click-never-a-production-secret",
  CLICK_TOKEN_SECRET_CURRENT: "local-fixture-click-never-a-production-secret",
});

export function fixtureInputs(root) {
  const migrations = readdirSync(join(root, "migrations"))
    .filter((n) => /^\d+_.+\.sql$/.test(n))
    .sort()
    .map((name) => ({
      name,
      path: join(root, "migrations", name),
      sha256: digest(readFileSync(join(root, "migrations", name))),
    }));
  return {
    migrations,
    fixturePath: join(root, FIXTURE_SQL),
    ...sourceFixtureIdentity(
      (path) => readFileSync(join(root, path)),
      migrations.map((m) => m.name),
    ),
  };
}
export function sourceFixtureIdentity(read, migrationNames) {
  const migrations = migrationNames.map((name) => ({
    name,
    path: "migrations/" + name,
    sha256: digest(read("migrations/" + name)),
  }));
  if (!migrations.length) throw Error("Fixture migration chain is empty");
  const versions = migrations.flatMap((m) =>
    [
      ...read(m.path)
        .toString("utf8")
        .matchAll(/(?:SET\s+value\s*=|VALUES\s*\(\s*'schema_version'\s*,)\s*'([0-9]+\.[0-9]+\.[0-9]+)'/gi),
    ].map((m) => m[1]),
  );
  if (!versions.length) throw Error("Fixture schema version is unavailable");
  return fixtureIdentity({
    schemaSha256: digest(JSON.stringify(migrations.map(({ name, sha256 }) => ({ name, sha256 })))),
    fixtureSha256: digest(read(FIXTURE_SQL)),
    toolingSha256: digest(JSON.stringify(FIXTURE_TOOLING.map((path) => ({ path, sha256: digest(read(path)) })))),
    schemaVersion: versions.at(-1),
  });
}
export function fixtureIdentity(inputs) {
  return Object.fromEntries(
    ["schemaSha256", "fixtureSha256", "toolingSha256", "schemaVersion"].map((k) => [k, inputs[k]]),
  );
}
export function fixtureLocation(root, inputs) {
  return join(
    resolve(root),
    ".wrangler",
    "fixtures",
    digest(JSON.stringify([resolve(root), inputs.schemaSha256, inputs.fixtureSha256, inputs.toolingSha256])).slice(
      0,
      16,
    ),
  );
}
function run(root, program, args, options = {}) {
  const r = spawnSync(program, args, {
    cwd: root,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: 180_000,
    maxBuffer: 4 * 1024 * 1024,
    ...options,
  });
  if (r.error || r.signal || r.status !== 0) throw Error("Local fixture command failed; existing data was preserved");
  return String(r.stdout ?? "").trim();
}
export function fixtureSource(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return {
    head: run(root, "git", ["rev-parse", "HEAD"], { env }),
    sourceTree: run(root, "git", ["rev-parse", "HEAD^{tree}"], { env }),
    clean: !run(root, "git", ["status", "--porcelain", "--untracked-files=normal"], { env }),
  };
}
export async function prepareLocalFixture(root, { invoke = run, inspectSource = fixtureSource } = {}) {
  root = resolve(root);
  const inputs = fixtureInputs(root),
    identity = fixtureIdentity(inputs),
    state = fixtureLocation(root, inputs);
  const { experimental_readRawConfig } = await import("wrangler");
  const { rawConfig: original } = experimental_readRawConfig({ config: join(root, "wrangler.jsonc") });
  const configDirectory = join(root, ".wrangler", "fixture-config");
  mkdirSync(configDirectory, { recursive: true });
  const configPath = join(configDirectory, "wrangler.jsonc");
  // A separate config directory prevents .dev.vars from the real remote workflow being loaded.
  // Only local resource definitions are retained; Analytics SQL is intrinsically remote and omitted.
  const config = {
    name: "keitaro-fixture",
    main: join(root, "ops/scripts/dev/local-fixture-worker.ts"),
    compatibility_date: original.compatibility_date,
    compatibility_flags: original.compatibility_flags,
    assets: original.assets,
    durable_objects: original.durable_objects,
    migrations: original.migrations,
    ratelimits: original.ratelimits,
    d1_databases: [
      {
        binding: "DB",
        database_name: "local-fixture",
        database_id: "00000000-0000-4000-8000-000000000001",
        migrations_dir: join(root, "migrations"),
        remote: false,
      },
    ],
    kv_namespaces: original.kv_namespaces.map((b, i) => ({
      binding: b.binding,
      id: String(i + 1).padStart(32, "0"),
      remote: false,
    })),
    analytics_engine_datasets: original.analytics_engine_datasets.map((b) => ({
      binding: b.binding,
      dataset: `fixture_${b.binding.toLowerCase()}`,
      remote: false,
    })),
    vars: {
      ...original.vars,
      ...LOCAL_CREDENTIALS,
      ENVIRONMENT: "local-fixture",
      TRACKER_ORIGIN: "http://127.0.0.1:8811",
      FIXTURE_IDENTITY: JSON.stringify({
        ...identity,
        ...inspectSource(root),
        stateId: state.split(/[\\/]/).at(-1),
        outbound: "blocked",
      }),
    },
  };
  writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
  writeFileSync(
    join(configDirectory, ".dev.vars"),
    Object.entries(LOCAL_CREDENTIALS)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join("\n") + "\n",
  );
  const manifestPath = join(state, "fixture.json");
  if (existsSync(state)) {
    if (
      !existsSync(manifestPath) ||
      JSON.stringify(JSON.parse(readFileSync(manifestPath, "utf8"))) !== JSON.stringify(identity)
    )
      throw Error("Existing fixture state has different or incomplete provenance; it was preserved");
    return { configPath, state, identity, reused: true };
  }
  // Initialize a fresh directory and publish only after every migration and fixture insert succeeds.
  // Failed partial initialization is retained for diagnostics; no existing local data is deleted.
  const pending = join(root, ".wrangler", "fi-" + randomUUID().slice(0, 8));
  mkdirSync(pending, { recursive: true });
  const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
  const env = {
    ...process.env,
    CI: "true",
    WRANGLER_SEND_METRICS: "false",
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
  };
  invoke(
    root,
    process.execPath,
    [wrangler, "d1", "migrations", "apply", "DB", "--local", "--config", configPath, "--persist-to", pending],
    { input: "y\n", env },
  );
  invoke(
    root,
    process.execPath,
    [
      wrangler,
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      configPath,
      "--persist-to",
      pending,
      "--file",
      inputs.fixturePath,
    ],
    { env },
  );
  if (JSON.stringify(fixtureIdentity(fixtureInputs(root))) !== JSON.stringify(identity))
    throw Error("Fixture inputs changed during initialization; partial state was preserved");
  writeFileSync(join(pending, "fixture.json"), JSON.stringify(identity));
  mkdirSync(dirname(state), { recursive: true });
  renameSync(pending, state);
  return { configPath, state, identity, reused: false };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  prepareLocalFixture(root)
    .then((r) => console.log(JSON.stringify({ status: 0, ...r })))
    .catch(() => {
      console.error("Local fixture preparation failed; existing local data retained");
      process.exitCode = 1;
    });
}
