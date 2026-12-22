/**
 * routing-config-port.ts —— B09：点击路由配置的双数据源 ports & adapters。
 *
 * 事实源 = D1 LiveConfig（readLiveClickConfigCached，热路径经 memo→Cache→KV→D1）；
 * legacy = KV 快照（click-legacy-snapshots：campaignConfig / flows / runtimeSettings）。
 * 迁移期两个 adapter 都保留；点击入口经由本 port 选择来源并打 source 标签，
 * 不再在入口散落两套装配。任何历史数据无法读回或生产 adapter 不明确前，不删除 legacy。
 */
import type { Env } from "../types";
import { hotPathReadMode, type HotPathReadMode } from "../infra/db";
import {
  readLiveClickConfigCached,
  type LiveConfig,
  type LiveConfigCacheSource,
  type ObserveConfigCache,
} from "./live-config-cache";
import { loadCampaignConfig, loadCampaignFlows } from "./click-legacy-snapshots";
import { loadRuntimeSettings, type RuntimeSettings } from "./runtime-settings";

export type RoutingConfigSource = "d1-live-config" | "kv-legacy-snapshot";

/** D1 LiveConfig 读取结果；campaign 不存在/非 active 为 null。 */
export type D1RoutingConfigRead = { source: "d1-live-config"; live: LiveConfig | null };

/** KV 旧快照读取结果（仅无 D1 的 legacy 路径）。 */
export type KvRoutingConfigRead = {
  source: "kv-legacy-snapshot";
  campaignConfig: Awaited<ReturnType<typeof loadCampaignConfig>> | null;
  flows: Awaited<ReturnType<typeof loadCampaignFlows>>;
  runtimeSettings: RuntimeSettings;
};

export type RoutingConfigRead = D1RoutingConfigRead | KvRoutingConfigRead | { source: "none"; reason: string };

/** Port：按 campaignId 读取路由配置，附带来源标签与错误分类。 */
export interface RoutingConfigPort {
  load(campaignId: string): Promise<RoutingConfigRead>;
}

/** D1 adapter 热路径选项：保持 cfg-src/选择器缓存/后台任务/读计数器契约（B09 二阶段）。 */
export interface D1RoutingAdapterOptions {
  readMode?: HotPathReadMode;
  onSource?: (source: LiveConfigCacheSource) => void;
  cacheBase?: string;
  defer?: (task: Promise<unknown>) => void;
  observe?: ObserveConfigCache;
  continent?: string;
  colo?: string;
}

/** D1 adapter：委托 readLiveClickConfigCached（读模式来自 env.CLICK_READ_MODE）。 */
export function createD1RoutingConfigAdapter(env: Env, options: D1RoutingAdapterOptions = {}): RoutingConfigPort {
  return {
    async load(campaignId: string): Promise<RoutingConfigRead> {
      if (typeof env.DB?.prepare !== "function") return { source: "none", reason: "binding_missing" };
      try {
        const live = await readLiveClickConfigCached(
          env,
          campaignId,
          options.readMode ?? hotPathReadMode(env.CLICK_READ_MODE),
          undefined,
          options.onSource,
          options.cacheBase,
          options.defer,
          options.observe,
          options.continent,
          options.colo,
        );
        return { source: "d1-live-config", live };
      } catch (error) {
        return { source: "none", reason: error instanceof Error ? error.message : "storage_unavailable" };
      }
    },
  };
}

/** KV legacy adapter：组装 campaignConfig / flows / runtimeSettings 快照。 */
export function createKvLegacyRoutingConfigAdapter(env: Env): RoutingConfigPort {
  return {
    async load(campaignId: string): Promise<RoutingConfigRead> {
      const [campaignConfig, flows, runtimeSettings] = await Promise.all([
        loadCampaignConfig(env, campaignId),
        loadCampaignFlows(env, campaignId),
        loadRuntimeSettings(env),
      ]);
      return { source: "kv-legacy-snapshot", campaignConfig, flows, runtimeSettings };
    },
  };
}

/** 入口选择：有 DB → D1（事实源）；仅无 DB 的 legacy 测试路径走 KV 快照。 */
export function createRoutingConfigPort(env: Env): RoutingConfigPort {
  return env.DB ? createD1RoutingConfigAdapter(env) : createKvLegacyRoutingConfigAdapter(env);
}
