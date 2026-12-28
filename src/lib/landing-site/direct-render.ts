/**
 * landing-site/direct-render.ts —— 落地页「直访入口」的唯一渲染器（#1194 审计 P0-4 / D8 F1）。
 *
 * 覆盖编辑器公开给运营复制的三条 Access URL：
 *   - `GET /lp/<alias>` 与 `GET /lp/site/<id>`（modules/landings/site-routes.ts）；
 *   - `GET https://<domain>/<alias>`（lib/host-policy.ts → lib/landing-alias.ts）。
 *
 * 旧行为：`deliverLandingByAlias()` 对 local LP 直接 `new Response(html)`，`/lp/site/*` 只做
 * 「无 CTA」的纯文本宏替换；而发布契约（lib/runtime-versions.ts 的 hasControlledLandingCta）
 * 强制 local LP 必须含 `<a href="{offer}">` —— 于是这三条公开入口的 CTA 必然是字面量占位符，
 * 访客点击跳到 `/当前路径/{offer}`：零转化、零归因，投放成本照付。
 *
 * 现行为（方案 B：不改既有 CTA token 协议）：把 `{offer}` 锚点重写为所属 Campaign 的公开点击入口
 * `/c/<campaignId>`（原样携带入站 query，归因走既有 /c → Flow → Offer 主链）；没有 Campaign 归属时
 * 移除 href 并标记 `data-lp-cta="unconfigured"`，绝不生成破损链接、也绝不把 `{offer}` 交给访客。
 */
import { applyLandingMacros } from "./macros";
import { rewriteLandingCta } from "../landing-cta";
import { applyDomainLegalMacros } from "../legal-pages";
import type { OfferLandingMetadata } from "../offer-landing-metadata";

/** 公开点击入口 `/c/:token` 只把正整数视为 Campaign ID（见 routes/click.ts 的入口判定）。 */
const PUBLIC_CAMPAIGN_ID = /^[1-9]\d*$/;

export interface LandingDirectVisitInput {
  /** 该 Landing 所属 Campaign；缺失表示未关联（不给 CTA 目标）。 */
  campaignId?: string | number | null;
  /** 入站 query（通常来自 `new URL(request.url).search`，含前导 `?`）。 */
  search?: string | null;
  /** 解析到的 Offer 元数据；null 时 `{offer_name}` / `{offer_value:*}` 保留字面量。 */
  offer?: OfferLandingMetadata | null;
  /** 可选请求 Host（用于展开 {domain}/{site_name}/{contact_email}/{year} 合规宏）。 */
  host?: string | null;
  /** 可选 HTML 后处理钩子（用于 Phase 2 Offer 占位符内联与 Phase 1 预连接/UUID 脚本注入）。 */
  transformHtml?: (html: string) => string;
}

/** 归一化 Campaign ID：只有 `/c/:id` 能路由的正整数才返回，其余（含 0/负数/小数/前导零）返回 null。 */
export function normalizeDirectCampaignId(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const raw = typeof value === "number" ? String(value) : value.trim();
  if (!PUBLIC_CAMPAIGN_ID.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? String(id) : null;
}

function normalizeSearch(search: string | null | undefined): string {
  if (!search) return "";
  const query = search.startsWith("?") ? search : `?${search}`;
  return query === "?" ? "" : query;
}

/**
 * 直访 CTA 目标：`/c/<campaignId>` + 入站 query。
 * 相对路径保证自定义域名 LP 仍在本域（同 Worker）完成 /c 归因；无可用 Campaign 时返回 null。
 */
export function directVisitCtaPath(
  campaignId: string | number | null | undefined,
  search: string | null | undefined,
): string | null {
  const id = normalizeDirectCampaignId(campaignId);
  if (!id) return null;
  return `/c/${id}${normalizeSearch(search)}`;
}

/**
 * 直访 Landing 的唯一渲染入口（`landing-alias.ts` 与 `modules/landings/site-routes.ts` 共用）。
 *
 * 1) Offer 宏用纯函数展开（值来自 D1 的 Offer 元数据，非访客输入，`applyLandingMacros` 负责转义）；
 * 2) CTA 锚点的 `{offer}` 用 HTMLRewriter 重写（脚本/注释/URL 上下文不被误改，入站 query 由
 *    HTMLRewriter 负责属性转义）。没有 CTA 目标时走「明确未配置」分支，不生成破损链接。
 *
 * 响应头固定为 `private, no-store`（页面含按请求的 query，不可公共缓存）+ `no-referrer` + `nosniff`。
 */
export function renderLandingForDirectVisit(html: string, input: LandingDirectVisitInput = {}): Response {
  const expanded = applyLandingMacros(html, {
    offerName: input.offer?.offerName,
    offerValues: input.offer?.offerValues,
  }).html;
  const domainExpanded = input.host ? applyDomainLegalMacros(expanded, input.host) : expanded;
  const finalHtml = input.transformHtml ? input.transformHtml(domainExpanded) : domainExpanded;
  const ctaUrl = directVisitCtaPath(input.campaignId, input.search);
  return rewriteLandingCta(finalHtml, ctaUrl, null, ctaUrl === null ? { unconfiguredCta: true } : {});
}
