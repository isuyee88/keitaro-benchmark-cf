/**
 * Click Analytics Engine dataset selection is explicit so local hybrid development
 * reads and writes the same simulated-production dataset as the Worker.
 */
export const CLICK_AE_DATASETS = {
  production: "keitaro_click_events",
  preview: "keitaro_click_events_preview",
} as const;

export type ClickAeDataset = (typeof CLICK_AE_DATASETS)[keyof typeof CLICK_AE_DATASETS];

/**
 * 被 Campaign 名单拦截的点击写独立 index `<campaignId>:blocked`（d10=1）。
 * 跨 Campaign 的报表/rollup/明细/汇总必须排除，保持既有统计口径不变；
 * 按单个 campaign 过滤的查询天然不会命中该 index。
 */
export const BLOCKED_INDEX_EXCLUSION = "index1 NOT LIKE '%:blocked'";

/**
 * The Worker environment is the only input accepted from runtime configuration.
 * Unknown and unset values default to production for backwards compatibility;
 * local remote development uses the production environment explicitly because the
 * account data is a simulated production fixture approved for read/write testing.
 */
export function clickAeDataset(environment: string | undefined): ClickAeDataset {
  return environment === "preview" ? CLICK_AE_DATASETS.preview : CLICK_AE_DATASETS.production;
}

export function clickAeTable(dataset: ClickAeDataset = CLICK_AE_DATASETS.production): string {
  if (dataset !== CLICK_AE_DATASETS.production && dataset !== CLICK_AE_DATASETS.preview)
    throw new Error("unknown click Analytics Engine dataset");
  return `events.analyticsEngine."${dataset}"`;
}
