// click-id-signals.ts —— 统一 Click ID 稳定段（前半段）的信号来源。
//
// 只消费 request.cf 中预期「不易变化」的网络/传输字段，按固定键序拼成确定性规范化串，
// 由 shared/click-id.ts 的 stableSegmentOf 做 SHA-256 截断。同一网络/流量环境得到同一前缀。
// 明确不含：IP、UA、Cookie、密钥（分组摘要不做身份、不可回推原始字段）。

const STABLE_CF_KEYS = [
  "asn",
  "country",
  "timezone",
  "colo",
  "tlsVersion",
  "tlsCipher",
  "httpProtocol",
  "ja3Hash",
  "ja4",
] as const;

/** cf 可能是 undefined（本地/模拟/部分测试）——统一按空字段生成确定性摘要，不改变 ID 长度。 */
export function stableNetworkSignals(cf: Record<string, unknown> | null | undefined): string {
  const parts: string[] = [];
  for (const key of STABLE_CF_KEYS) {
    const value = cf?.[key];
    parts.push(`${key}=${value === undefined || value === null ? "" : String(value)}`);
  }
  return parts.join("|");
}
