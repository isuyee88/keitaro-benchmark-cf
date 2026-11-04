// AE 槽位工厂：把一次「点击事件」映射到 AE 40 列布局契约（append-only）。
// 槽位布局冻结见 docs/90-PLAN.md §4.3 与 docs/m2-plan.md §2。
// - index = campaignId（宇内查询主键）
// - d4 _sample_interval 恒 1（不加权失真）
// - b13 = subId（M5 启用；此前为预留空槽，只追加不改写既有列）
// - b14+ / d5+ 仍预留，留空。
export interface ClickAnalyticsRow {
  campaignId: string;
  clickId: string;
  offerId: string;
  flowId: string;
  landingId: string;
  sourceId: string;
  subId: string;
  country: string;
  device: string;
  os: string;
  browser: string;
  isBot: string; // "1"/"0"
  referrer: string;
  ts: string; // ISO8601
  isUnique: number; // 1 = unique / 0 = repeat（DO 判定结果）
  cost: number; // M2 恒 0（M4 投流结算）
  revenue: number; // M2 恒 0（回传归属）
}

/**
 * 按 AE 契约写入一个 datapoint。writeDataPoint 非阻塞，**不得 await**（避免拖慢热路径）。
 * 返回相同的 row 以便调用方在事件里携带（可选）。
 */
export function writeClickDataPoint(
  ae: AnalyticsEngineDataset,
  row: ClickAnalyticsRow
): void {
  ae.writeDataPoint({
    indexes: [row.campaignId],
    doubles: [
      row.isUnique, // d1
      row.cost, // d2
      row.revenue, // d3
      1, // d4 _sample_interval 恒 1
    ],
    blobs: [
      row.clickId, // b1
      row.offerId, // b2
      row.flowId, // b3
      row.landingId, // b4
      row.sourceId, // b5（渠道；子渠道另落预留 blob，勿扩 b5）
      row.country, // b6
      row.device, // b7
      row.os, // b8
      row.browser, // b9
      row.isBot, // b10
      row.referrer, // b11
      row.ts, // b12
      row.subId, // b13（M5 启用：子渠道 ID）
      // b14+ 预留（本轮不写，留空槽）
    ],
  });
}