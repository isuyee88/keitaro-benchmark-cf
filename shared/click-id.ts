// shared/click-id.ts —— clickId 格式识别（worker 与 DO 共用，避免跨层依赖）。
//
// 归因/回传路径需要判断一个 clickId 是：
//   - 旧 UUID（click-ids.ts 的 UUIDv7 / 历史 crypto.randomUUID() 的 v4）→ 走既有归因读取；
//   - 新网络点击 ID（<=32，src/lib/click-id-network.ts 的
//     `<front 8 hex md5>.<campaignId(1..10)><ts36 定长8><rand36 定长5>`）→ 直接按字符串归因。
// 本模块只放格式谓词，不引用 src/lib（DO 无法越层），保证 shared 单一方向依赖。
//
// 长度/字符集约束与 click-id-network.ts 的解析器保持一致；这里只做「是/否」判定供
// attribution / postback / DO 读取路径确认「可当作 clickId 字符串查询」，不做完整字段语义解码。

export const NETWORK_CLICK_ID_RE = /^[0-9a-f]{8}\.[0-9a-zA-Z]{1,10}[0-9a-z]{8}[0-9a-z]{5}$/;

/** 判断一个字符串是否为新网络点击 ID（<=32，自定义格式）。 */
export function isNetworkClickId(value: string): boolean {
  return value.length <= 32 && NETWORK_CLICK_ID_RE.test(value);
}

/** 判断是否为旧 UUID 形式的 clickId（v4/v7 都算，保持历史读取兼容）。 */
export function isUuidClickId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/** clickId 是否可作归因查询键：UUID 或新网络格式；其余拒。 */
export function isValidClickId(key: string): boolean {
  return isUuidClickId(key) || isNetworkClickId(key);
}
