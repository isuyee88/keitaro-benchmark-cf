import type { PluginConfig, WorkerConfig } from "@cloudflare/vite-plugin";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const remoteConfigPath = ".wrangler.dev-remote.jsonc";

export function remoteDevConfig(config: Partial<WorkerConfig>): Partial<WorkerConfig> {
  // Plugin config() merges arrays by concatenation, so supply one complete config file instead.
  return {
    ...config,
    vars: { ...config.vars, ENVIRONMENT: "prod" },
    d1_databases: config.d1_databases?.map((binding) => ({ ...binding, remote: true })),
    kv_namespaces: config.kv_namespaces?.map((binding) => ({ ...binding, remote: true })),
    analytics_engine_datasets: config.analytics_engine_datasets?.map((binding) => ({ ...binding, remote: true })),
    ...(config.analytics ? { analytics: { ...config.analytics, remote: true } } : {}),
  };
}

export async function prepareRemoteDevConfig(root: string): Promise<void> {
  const { experimental_readRawConfig } = await import("wrangler");
  const { rawConfig } = experimental_readRawConfig({ config: resolve(root, "wrangler.jsonc") });
  const content = JSON.stringify(remoteDevConfig(rawConfig), null, 2) + "\n";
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
  if (env.command !== "serve" || env.isPreview || env.mode === "offline")
    return { configPath: "wrangler.jsonc", remoteBindings: false };
  if (env.mode !== "remote" && process.env.CF_REMOTE_BINDINGS !== "1")
    return { configPath: "wrangler.jsonc", remoteBindings: false };
  return {
    remoteBindings: true,
    configPath: remoteConfigPath,
  };
}
