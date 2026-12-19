/**
 * landing-macro-contract.ts —— B03：两个 Landing 宏 walker（DOM：landing-cta / 纯文本：landing-site）共享的
 * 宏词法单一事实源。Token 集、宏正则源码、随机字母表、阻断元素、惰性属性与随机宏生成只允许从这里派生；
 * 保留两个 walker（DOM 解析 vs 纯文本扫描）各自的遍历/渲染逻辑不变。
 *
 * 输出转义（escapeHtml/escapeText）不属于本模块：统一由 B07 output-escaping 负责（见 #1461）。
 */

export const CONTEXT_MACRO_NAMES =
  "click_id|campaign_id|flow_id|landing_id|offer_id|source|keyword|country|device|sub_id_(?:[1-9]|10)|random";

/** 供各 walker `new RegExp(MACRO_SOURCE, "gi")` 实例化；勿共享同一 global RegExp 实例。 */
export const MACRO_SOURCE = `\\{(?:offer_name|offer_value:([^{}]{1,100})|(${CONTEXT_MACRO_NAMES}))\\}`;

/** 纯「是否存在可展开上下文宏」的测试用源码（无捕获组）。 */
export const CONTEXT_MACRO_TEST_SOURCE = `\\{(?:${CONTEXT_MACRO_NAMES})\\}`;

export const RANDOM_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** 阻断元素：内部不展开宏（防 XSS / 破坏脚本文法）。 */
export const BLOCKED_ELEMENTS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "plaintext",
  "noscript",
]);

/** HTML 标签内仅允许展开的惰性文本属性；绝不展开 href/src/style/on* 等危险属性。 */
export const INERT_ATTRIBUTES: ReadonlySet<string> = new Set(["title", "alt", "aria-label"]);

/** 宏尾部文本窗口上限（防超长宏残留穿透）。 */
export const MAX_MACRO_LENGTH = 114;

/** 8 字节安全随机字母串（hex/字母数字，喂给 {random} 宏）。 */
export function generateRandomMacro(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += RANDOM_ALPHABET[bytes[i]! % RANDOM_ALPHABET.length];
  }
  return out;
}
