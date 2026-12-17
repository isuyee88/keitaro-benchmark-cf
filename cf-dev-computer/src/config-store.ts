export interface ConfigEnv {
  DEV_CONFIG_KV?: KVNamespace;
}

export type HarnessKind = "gemini-web" | "dsh" | "antigravity" | "claude" | "codex";

export interface ProfileConfig {
  defaultRepo: string;
  defaultRepoDir: string;
  defaultBranchPrefix: string;
  defaultHarness: HarnessKind;
  defaultSessionId: string;
  ciOriginRouterUrl: string;
  idleSnapshotMinutes: number;
  notes?: string;
  updatedAt: string;
}

export const DEFAULT_PROFILE_CONFIG: ProfileConfig = {
  defaultRepo: "isuyee88/keitaro-benchmark-cf",
  defaultRepoDir: "/workspace/keitaro-benchmark-cf",
  defaultBranchPrefix: "feat/",
  defaultHarness: "gemini-web",
  defaultSessionId: "",
  ciOriginRouterUrl: "",
  idleSnapshotMinutes: 10,
  updatedAt: "1970-01-01T00:00:00.000Z",
};

const PROFILE_KEY = "profile:default";

export async function getStoredConfig(
  env: ConfigEnv,
): Promise<{ configured: boolean; config: ProfileConfig }> {
  if (!env.DEV_CONFIG_KV) {
    return { configured: false, config: { ...DEFAULT_PROFILE_CONFIG } };
  }
  const raw = await env.DEV_CONFIG_KV.get(PROFILE_KEY);
  if (!raw) {
    return { configured: true, config: { ...DEFAULT_PROFILE_CONFIG } };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ProfileConfig>;
    return { configured: true, config: { ...DEFAULT_PROFILE_CONFIG, ...parsed } };
  } catch {
    return { configured: true, config: { ...DEFAULT_PROFILE_CONFIG } };
  }
}

export async function putStoredConfig(
  env: ConfigEnv,
  patch: Partial<Omit<ProfileConfig, "updatedAt">>,
): Promise<{ ok: boolean; configured: boolean; config?: ProfileConfig; error?: string }> {
  if (!env.DEV_CONFIG_KV) {
    return { ok: false, configured: false, error: "DEV_CONFIG_KV binding not configured" };
  }
  const { config: existing } = await getStoredConfig(env);
  const next: ProfileConfig = {
    ...existing,
    ...patch,
    idleSnapshotMinutes: Math.min(
      Math.max(Number(patch.idleSnapshotMinutes ?? existing.idleSnapshotMinutes) || 10, 3),
      120,
    ),
    updatedAt: new Date().toISOString(),
  };
  await env.DEV_CONFIG_KV.put(PROFILE_KEY, JSON.stringify(next));
  return { ok: true, configured: true, config: next };
}
