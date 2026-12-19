// output-escaping.ts —— 输出转义单一真源（2026-12-14 backend-single-source-remediation B07）。
// HTML 属性 / 文本上下文的五字符转义与 JavaScript 字符串转义曾在 landing-alias / landing-preload /
// redirection-middleware / click-response / landing-cta 各有一份拷贝；此处锁定唯一实现，调用方保留
// 自己的校验/长度守卫但不保存第二份转义算法。
//
// 语义契约（与既有实现逐字节一致，防止 HTML/CSP/URL 输出边界变化）：
// - escapeHtmlAttribute：& → &amp;、" → &quot;、' → &#39;、< → &lt;、> → &gt;（仅这些）。
// - escapeJavaScriptString：JSON.stringify 后再把 < > & 与 U+2028/U+2029 转成 \uXXXX（避免闭合 script）。

/** HTML 属性（及文本）五字符转义；顺序先 & 后其它，避免重复转义已编码实体。 */
export function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** JavaScript 字符串字面量安全转义：JSON 转义 + < > & 与行分隔符收进 \uXXXX。 */
export function escapeJavaScriptString(value: string): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}
