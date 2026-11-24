export interface HeaderNamesSummary {
  count: number;
  hasSecFetch: boolean;
  hasPriorityHeader: boolean;
  orderHash: string;
}

const MAX_NAMES = 64;
const MAX_NAME_LENGTH = 128;
const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;

/** FNV-1a 32 位（与 click.ts 的 hash32 同口径），渲染为 8 位 base36。 */
function hash32(value: string): string {
  let h = FNV_OFFSET_BASIS;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return (h >>> 0).toString(36).padStart(8, "0");
}

/**
 * 从 request.cf.requestHeaderNames 派生有界摘要：不落盘原始头名数组。
 * 只接受 string[]；截断到 64 个名字、每个 128 字符；小写后判 sec-fetch/priority。
 */
export function headerNamesSummary(names: unknown): HeaderNamesSummary {
  if (!Array.isArray(names)) {
    return { count: 0, hasSecFetch: false, hasPriorityHeader: false, orderHash: "" };
  }
  const lower = names
    .slice(0, MAX_NAMES)
    .filter((name): name is string => typeof name === "string")
    .map((name) => name.slice(0, MAX_NAME_LENGTH).toLowerCase());
  return {
    count: lower.length,
    hasSecFetch: lower.some((name) => name.startsWith("sec-fetch-")),
    hasPriorityHeader: lower.includes("priority"),
    orderHash: lower.length === 0 ? "" : hash32(lower.join("|")),
  };
}
