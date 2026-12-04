/**
 * landing-site/macros.ts —— 落地页 HTML 的 Offer/CTA 宏替换。
 *
 * 复用 landing-delivery-runtime 的宏契约（{offer_name}、{offer_value:<key>} 与 CTA
 * 占位 {offer}），为静态站点服务的 HTML 提供纯函数式替换。与 rewriteLandingCta 的
 * 差异：本函数不解析 DOM、不做标签体阻断，只做安全的纯文本替换并 HTML 转义插值，
 * 适合对整体出任包的 HTML 资源做一次替换（不逐元素解析）。
 *
 * 动态 Offer 元数据（如 {offer_value:payout}）在站点静态服务时通常无点击上下文，
 * 由调用方按可解析的 Offer 提供；解析不到的值原样保留宏。
 */

const OFFER_MACRO = /\{(?:offer_name|offer_value:([^{}]{1,100}))\}/gi;
const CTA_PLACEHOLDER = /\{offer\}/g;

export interface LandingMacroInput {
  offerName?: string;
  offerValues?: Readonly<Record<string, string>>;
  /** CTA 目标 URL，替换锚点 href 占位 {offer}；缺省则保留 {offer} 字面量。 */
  ctaUrl?: string | null;
}

export interface LandingMacroResult {
  html: string;
  count: number;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** 替换 Offer 宏并安全转义插值；未提供的宏（undefined）原样保留。返回替换后的 HTML 与替换次数。 */
export function applyLandingMacros(html: string, input: LandingMacroInput): LandingMacroResult {
  const offerName = input.offerName;
  const offerValues = input.offerValues ?? {};
  let count = 0;
  let out = html.replace(OFFER_MACRO, (token, key?: string) => {
    const value = key === undefined ? offerName : offerValues[key];
    if (value === undefined) return token;
    count++;
    return escapeHtml(value);
  });
  if (input.ctaUrl) {
    out = out.replace(CTA_PLACEHOLDER, () => {
      count++;
      return input.ctaUrl!;
    });
  }
  return { html: out, count };
}
