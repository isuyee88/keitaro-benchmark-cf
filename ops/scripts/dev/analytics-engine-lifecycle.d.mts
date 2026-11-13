export function analyticsEngineLifecycleSource(
  source: string,
  versions: { pluginVersion: string; miniflareVersion: string },
): string;

export function prepareAnalyticsEngineLifecycle(root: string): {
  state: "applied" | "already-applied";
  sha256: string;
};
