/**
 * shared/source-connectors.ts —— 流量源成本自动同步连接器平台枚举（Worker / Web 唯一真相源）。
 */
export const TRAFFIC_SOURCE_CONNECTOR_KINDS = [
  "trillion",
  "oddbytes",
  "activerevenue",
  "propellerads",
  "taboola",
  "outbrain",
  "mgid",
  "meta",
  "tiktok",
] as const;

export type TrafficSourceConnectorKind = (typeof TRAFFIC_SOURCE_CONNECTOR_KINDS)[number];
