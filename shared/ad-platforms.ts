/**
 * shared/ad-platforms.ts —— 外部广告平台媒体位止损执行枚举（Worker / Routes / Web 唯一真相源）。
 */
export const AD_PLATFORMS = ["", "taboola", "outbrain", "meta", "oddbytes", "trillion", "custom"] as const;

export type AdPlatform = (typeof AD_PLATFORMS)[number];
