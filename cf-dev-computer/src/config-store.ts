export interface ConfigEnv {
  DEV_CONFIG_KV?: KVNamespace;
}

export interface ProfileConfig {
  defaultRepoDir?: string;
  defaultBranchPrefix?: string;
  defaultHarness?: "gemini-web" | "dsh" | "antigravity" | "claude" | "codex";
  defaultSessionId?: string;
  ciOriginRouterUrl?: string;
  notes?: string;
  updatedAt: string;
}

const PROFILE_KEY = "profile:default";

export async function getStoredConfig(
  env: ConfigEnv,
): Promise<{ configured: boolean; config: ProfileConfig | null }> {
  if (!env.DEV_CONFIG_KV) {
    return { configured: false, config: null };
  }
  const raw = await env.DEV_CONFIG_KV.get(PROFILE_KEY);
  if (!raw) {
    return { configured: true, config: null };
  }
  return { configured: true, config: JSON.parse(raw) as ProfileConfig };
}

export async function putStoredConfig(
  env: ConfigEnv,
  patch: Partial<Omit<ProfileConfig, "updatedAt">>,
): Promise<{ ok: boolean; configured: boolean; config?: ProfileConfig; error?: string }> {
  if (!env.DEV_CONFIG_KV) {
    return { ok: false, configured: false, error: "DEV_CONFIG_KV binding not configured" };
  }
  const existing = (await getStoredConfig(env)).config;
  const next: ProfileConfig = {
    ...(existing ?? {}),
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await env.DEV_CONFIG_KV.put(PROFILE_KEY, JSON.stringify(next));
  return { ok: true, configured: true, config: next };
}
