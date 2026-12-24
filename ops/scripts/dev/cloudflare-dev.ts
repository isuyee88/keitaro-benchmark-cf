import type { PluginConfig } from "@cloudflare/vite-plugin";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { prepareAnalyticsEngineLifecycle } from "./analytics-engine-lifecycle.mjs";
import { fixtureInputs, fixtureLocation, prepareLocalFixture } from "./local-fixture.mjs";

export { prepareLocalFixture };

const remoteConfigPath = ".wrangler.dev-remote.jsonc";

type RemoteDevConfigInput = {
  vars?: Record<string, unknown>;
  d1_databases?: ReadonlyArray<object>;
  kv_namespaces?: ReadonlyArray<object>;
  analytics_engine_datasets?: ReadonlyArray<object>;
  analytics?: object;
};

type PreservedVars<T extends RemoteDevConfigInput> = (NonNullable<T["vars"]> extends Record<string, infer V>
  ? Record<string, V | string>
  : Record<string, string>) & {
  ENVIRONMENT: "prod";
};

type RemoteDevConfigOutput<T extends RemoteDevConfigInput> = Omit<
  T,
  "vars" | "d1_databases" | "kv_namespaces" | "analytics_engine_datasets" | "analytics"
> & {
  vars: PreservedVars<T>;
  d1_databases?: Array<object & { remote: true }>;
  kv_namespaces?: Array<object & { remote: true }>;
  analytics_engine_datasets?: Array<object & { remote: true }>;
  analytics?: object & { remote: true };
};

export function remoteDevConfig<T extends RemoteDevConfigInput>(config: T): RemoteDevConfigOutput<T> {
  // Plugin config() merges arrays by concatenation, so supply one complete config file instead.
  return {
    ...config,
    vars: { ...config.vars, ENVIRONMENT: "prod" } as PreservedVars<T>,
    d1_databases: config.d1_databases?.map((binding) => ({ ...binding, remote: true })),
    kv_namespaces: config.kv_namespaces?.map((binding) => ({ ...binding, remote: true })),
    analytics_engine_datasets: config.analytics_engine_datasets?.map((binding) => ({ ...binding, remote: true })),
    ...(config.analytics ? { analytics: { ...config.analytics, remote: true } } : {}),
  };
}

export async function prepareRemoteDevConfig(root: string, mode = "remote"): Promise<void> {
  const { loadEnv } = await import("vite");
  // Match the plugin's mode-aware environment selection before it can select other resources.
  if (loadEnv(mode, root, ["CLOUDFLARE_"]).CLOUDFLARE_ENV)
    throw new Error("Remote development requires the root Cloudflare configuration without a named environment.");
  const { experimental_readRawConfig, unstable_getVarsForDev } = await import("wrangler");
  const configPath = resolve(root, "wrangler.jsonc");
  const { rawConfig } = experimental_readRawConfig({ config: configPath });
  const config = remoteDevConfig(rawConfig);
  // Local secrets override config vars. Check only the effective role and never copy or log secrets.
  const variables = unstable_getVarsForDev(configPath, undefined, config.vars ?? {}, undefined, true, config.secrets);
  if (variables.ENVIRONMENT?.value !== "prod")
    throw new Error("Remote development requires the effective ENVIRONMENT to be prod.");
  if (config.analytics_engine_datasets?.some((binding) => binding.remote)) prepareAnalyticsEngineLifecycle(root);
  const content = JSON.stringify(config, null, 2) + "\n";
  const target = resolve(root, remoteConfigPath);
  // Keep the file beside .dev.vars so Wrangler resolves secrets and relative paths normally.
  let existing: string | undefined;
  try {
    existing = readFileSync(target, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing !== content) writeFileSync(target, content);
}

export function cloudflareDevOptions(env: { command: string; mode: string; isPreview?: boolean }): PluginConfig {
  // Build/preview must retain the deployment configuration, regardless of Vite mode.
  if (env.command !== "serve" || env.isPreview) return { configPath: "wrangler.jsonc", remoteBindings: false };
  if (env.mode === "offline")
    return {
      configPath: ".wrangler/fixture-config/wrangler.jsonc",
      remoteBindings: false,
      persistState: { path: fixtureLocation(process.cwd(), fixtureInputs(process.cwd())) },
    };
  if (env.mode !== "remote" && process.env.CF_REMOTE_BINDINGS !== "1")
    return { configPath: "wrangler.jsonc", remoteBindings: false };
  return {
    remoteBindings: true,
    configPath: remoteConfigPath,
  };
}
