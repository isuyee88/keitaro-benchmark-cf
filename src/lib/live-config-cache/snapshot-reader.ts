import type { HotPathReadMode } from "../../infra/db";
import type { Env } from "../../types";
import { loadLiveClickConfig } from "../live-click-config";
import type { LiveConfigL1Snapshot } from "../live-config-l1";
import { readCampaignEpochEdgeCached, readVersionEdgeCached } from "./selectors";
import type { LiveConfig } from "./types";

/** 读取 `{ version, token, config }` 一致快照（供 `/__livecfg/serve?format=snapshot` 探测端点使用）。 */
export async function readLiveClickConfigSnapshot(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode = "primary",
): Promise<LiveConfigL1Snapshot<LiveConfig> | null> {
  if (!campaignId || !env.DB) return null;
  const version = await readVersionEdgeCached(env);
  if (!version) return null;
  const token = await readCampaignEpochEdgeCached(env, campaignId);
  if (token === undefined) return null;
  const config = await loadLiveClickConfig(env.DB, campaignId, readMode);
  return config ? { version, token, config } : null;
}
