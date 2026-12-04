/**
 * connector/registry.ts —— 连接器注册表 + 每 network 配置存取。
 *
 * 配置存 KV（DOMAIN_CONFIG_CACHE）而非 D1：
 *   - 连接器配置是低写入、高读取的配置项，符合 KV 语义；
 *   - 避免为 P1 引入 migration（凭据加密与专用表为 P2，见 docs/renovation-review-2026-12-04.md）。
 * ⚠️ P1 不存任何密钥：generic_csv 用 URL（可含 token 查询参数）。加密凭据存储为 P2 明确遗留项。
 */
import type { ConnectorConfig, ConnectorKind, NetworkConnector } from "./types";
import { CONNECTOR_KINDS } from "./types";
import { createGenericCsvConnector } from "./adapters/generic-csv";
import { createGenericJsonConnector } from "./adapters/generic-json";
import { readKvJson, writeKvJson, type KvLike } from "../../../infra/cache";

const CONFIG_KEY = (networkId: string) => `network-connector:v1:${networkId}`;

/** 单次拉取行数上限：防一次同步把 KV/D1 额度打穿（#753 额度红线）。 */
export const CONNECTOR_MAX_ROWS = 2000;

const ADAPTERS: Record<ConnectorKind, () => NetworkConnector> = {
  generic_csv: createGenericCsvConnector,
  generic_json: createGenericJsonConnector,
};

export function isConnectorKind(v: unknown): v is ConnectorKind {
  return typeof v === "string" && (CONNECTOR_KINDS as readonly string[]).includes(v);
}

export function resolveConnector(kind: ConnectorKind): NetworkConnector {
  return ADAPTERS[kind]();
}

type ConnectorKv = Pick<KvLike, "get" | "put">;

export async function readConnectorConfig(kv: ConnectorKv, networkId: string): Promise<ConnectorConfig | null> {
  const parsed = await readKvJson<Partial<ConnectorConfig>>(kv as KvLike, CONFIG_KEY(networkId));
  if (!parsed || !isConnectorKind(parsed.kind)) return null;
  return {
    kind: parsed.kind,
    ...(typeof parsed.offersUrl === "string" ? { offersUrl: parsed.offersUrl } : {}),
    ...(typeof parsed.conversionsUrl === "string" ? { conversionsUrl: parsed.conversionsUrl } : {}),
    ...(typeof parsed.balanceUrl === "string" ? { balanceUrl: parsed.balanceUrl } : {}),
    ...(typeof parsed.itemsPath === "string" ? { itemsPath: parsed.itemsPath } : {}),
    headerRow: parsed.headerRow !== false,
  };
}

export async function writeConnectorConfig(kv: ConnectorKv, networkId: string, cfg: ConnectorConfig): Promise<void> {
  await writeKvJson(kv as KvLike, CONFIG_KEY(networkId), cfg);
}
