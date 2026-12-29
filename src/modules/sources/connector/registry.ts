/**
 * sources/connector/registry.ts —— #928 流量源 Connector 注册表 + KV 配置存取。
 * 遵循 infra/cache 单一入口约束（readKvJson / writeKvJson），只存配置与 secret 引用名，绝不存明文密钥。
 */
import { readKvJson, writeKvJson, type KvLike } from "../../../infra/cache";
import { createActiveRevenueConnector } from "./adapters/activerevenue";
import { createMetaConnector } from "./adapters/meta";
import { createMgidConnector } from "./adapters/mgid";
import { createOddBytesConnector } from "./adapters/oddbytes";
import { createOutbrainConnector } from "./adapters/outbrain";
import { createPropellerAdsConnector } from "./adapters/propellerads";
import { createTaboolaConnector } from "./adapters/taboola";
import { createTikTokConnector } from "./adapters/tiktok";
import { createTrillionConnector } from "./adapters/trillion";
import {
  TRAFFIC_SOURCE_CONNECTOR_KINDS,
  type TrafficSourceConnector,
  type TrafficSourceConnectorConfig,
  type TrafficSourceConnectorKind,
} from "./types";

export const SOURCE_CONNECTOR_MAX_ROWS = 5_000;

const CONNECTORS: Record<TrafficSourceConnectorKind, TrafficSourceConnector> = {
  trillion: createTrillionConnector(),
  oddbytes: createOddBytesConnector(),
  activerevenue: createActiveRevenueConnector(),
  propellerads: createPropellerAdsConnector(),
  taboola: createTaboolaConnector(),
  outbrain: createOutbrainConnector(),
  mgid: createMgidConnector(),
  meta: createMetaConnector(),
  tiktok: createTikTokConnector(),
};

export function isTrafficSourceConnectorKind(value: unknown): value is TrafficSourceConnectorKind {
  return typeof value === "string" && (TRAFFIC_SOURCE_CONNECTOR_KINDS as readonly string[]).includes(value);
}

export function resolveTrafficSourceConnector(kind: TrafficSourceConnectorKind): TrafficSourceConnector {
  return CONNECTORS[kind];
}

export function sourceConnectorConfigKey(sourceId: string): string {
  return `source:connector:v1:${sourceId}`;
}

export async function readSourceConnectorConfig(
  kv: KvLike | undefined,
  sourceId: string,
): Promise<TrafficSourceConnectorConfig | null> {
  if (!sourceId) return null;
  const raw = await readKvJson<TrafficSourceConnectorConfig>(kv, sourceConnectorConfigKey(sourceId));
  if (!raw || !isTrafficSourceConnectorKind(raw.kind)) return null;
  return raw;
}

export async function writeSourceConnectorConfig(
  kv: KvLike | undefined,
  sourceId: string,
  config: TrafficSourceConnectorConfig,
): Promise<void> {
  if (!sourceId) return;
  await writeKvJson(kv, sourceConnectorConfigKey(sourceId), config);
}
