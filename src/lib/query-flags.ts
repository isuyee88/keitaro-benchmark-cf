export const AD_CLICK_IDS = ["gclid", "fbclid", "ttclid", "msclkid", "wbraid", "gbraid"] as const;

export interface QueryFlags {
  hasAdClickId: boolean;
  hasUtm: boolean;
  paramCount: number;
}

const MAX_PARAM_COUNT = 64;

/** 从点击 URL 派生有界摘要：只保留标志位与数量，不落盘原始 query 字符串或参数。 */
export function queryFlags(url?: URL): QueryFlags {
  if (!url) return { hasAdClickId: false, hasUtm: false, paramCount: 0 };
  const keys = [...url.searchParams.keys()].map((key) => key.toLowerCase());
  return {
    hasAdClickId: keys.some((key) => (AD_CLICK_IDS as readonly string[]).includes(key)),
    hasUtm: keys.some((key) => key.startsWith("utm_")),
    paramCount: Math.min(url.searchParams.size, MAX_PARAM_COUNT),
  };
}
