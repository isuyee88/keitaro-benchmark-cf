/**
 * column-auto-width.ts —— 报表与日志表格的自适应列宽引擎：
 * 1. 内容短的列（cost / clicks / workerMs / ID / country / IP / boolean / status）自动收窄到紧凑宽度；
 * 2. 内容超长的列（URL / UA / referrer / clickId）限制最大宽度（~36–40 字符 ≈ 260–300px），单行省略号 + hover 完整提示；
 * 3. 用户手动拖拽过的列宽永远优先（widths[key] 覆盖自动估算）。
 */

const MIN_COL_PX = 68;
const MAX_COL_PX = 280; // ~38–40 字符（13px 字体），防 URL / UA 把表格撑爆
const CHAR_PX = 7.4;
const CELL_PADDING_PX = 34; // 左右 padding + 排序/拖拽图标余量

/** 已知短列（数值、ID、状态、开关、短码）的紧凑上限。 */
const COMPACT_COLUMN_CAPS: Record<string, number> = {
  cost: 88,
  cpc: 88,
  epc: 88,
  revenue: 96,
  payout: 96,
  profit: 96,
  clicks: 82,
  uniques: 90,
  conversions: 86,
  sales: 80,
  leads: 80,
  rejected: 86,
  cr: 80,
  roi: 88,
  workerMs: 108,
  ttbAvg: 118,
  ttfbP75: 118,
  lcpP75: 114,
  clsP75: 96,
  inpP75: 114,
  fcpP75: 114,
  rumSamples: 118,
  rumHost: 220,
  rumPath: 240,
  httpStatus: 82,
  botScore: 86,
  ipScore: 84,
  isBot: 72,
  isUnique: 76,
  isEuCountry: 82,
  country: 88,
  device: 92,
  os: 100,
  browser: 108,
  colo: 88,
  asn: 88,
  currency: 80,
  httpProtocol: 96,
  tlsVersion: 92,
  clientTcpRtt: 100,
  clientQuicRtt: 104,
  campaignId: 132,
  flowId: 120,
  offerId: 132,
  landingId: 126,
  sourceId: 120,
  networkId: 120,
  ip: 142,
  ts: 158,
  clickId: 138,
};

/** 已知长文本列（URL / UA / Referrer）强制上限，不超过 ~40 字符宽度。 */
const LONG_TEXT_COLUMNS = new Set([
  "userAgent",
  "referrer",
  "inboundUrl",
  "secFetchDest",
  "secFetchSite",
  "asOrganization",
  "isp",
  "language",
]);

function visualLength(text: string): number {
  let len = 0;
  for (const ch of text) {
    len += ch.charCodeAt(0) > 0x7f ? 1.8 : 1;
  }
  return len;
}

/**
 * 按当前页真实数据 + 表头长度动态估算列宽（px）。
 * - 数据为空时使用表头宽度 + 紧凑上限；
 * - 取前 50 行样本的 90 分位字符长度，避免单行异常值把整列撑宽；
 * - 长文本列强制封顶在 `MAX_COL_PX`（280px ≈ 38–40 字符）。
 */
export function estimateAutoColumnWidth<T>(
  key: string,
  label: string,
  rows: readonly T[],
  getText: (row: T) => string,
): number {
  const headerChars = visualLength(label);
  const sample = rows.slice(0, 50);
  const lengths = sample.map((row) => visualLength(getText(row).trim()));
  lengths.sort((a, b) => a - b);
  const p90 = lengths.length > 0 ? lengths[Math.min(lengths.length - 1, Math.floor(lengths.length * 0.9))] : 0;
  const targetChars = Math.max(headerChars, Math.min(p90, 40));
  const rawPx = Math.round(targetChars * CHAR_PX + CELL_PADDING_PX);
  const cap = LONG_TEXT_COLUMNS.has(key) ? MAX_COL_PX : (COMPACT_COLUMN_CAPS[key] ?? MAX_COL_PX);
  return Math.max(MIN_COL_PX, Math.min(cap, rawPx));
}

export const AUTO_MAX_CELL_PX = MAX_COL_PX;
