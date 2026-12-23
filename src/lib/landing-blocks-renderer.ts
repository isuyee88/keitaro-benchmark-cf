import {
  sanitizeRichHtml,
  type FloatingConfig,
  type ModularBlock,
  type ModularListItem,
  type TrackingConfig,
} from "../../shared/landing-modular";
import { normalizeSmartFormProps } from "../../shared/smart-form-schema";
import {
  buildDynamicStickyTocHtml,
  renderCompliancePoliciesHtml,
  renderFaqAccordionBlock,
  renderMethodologyAuthorBlock,
} from "./landing-blocks-affiliate";

export function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function isSafeDisplayUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("/lp/media/") ||
    trimmed.startsWith("{target}") ||
    trimmed.startsWith("{{offer:") ||
    trimmed.startsWith("#")
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function resolveTrackingUrl(
  rawUrl: string | undefined,
  checkedTargetUrl: string,
  subIdParams: Record<string, string> = {},
  blockTag = "cta",
): string {
  const base = rawUrl && isSafeDisplayUrl(rawUrl) ? rawUrl.replaceAll("{target}", checkedTargetUrl) : checkedTargetUrl;
  const entries = Object.entries(subIdParams).filter(([k, v]) => k.trim() && v.trim());
  if (!entries.length || base.startsWith("#") || base.startsWith("{{offer:")) return base;

  const targetClickId = extractClickIdFromTarget(checkedTargetUrl);
  try {
    const u = new URL(base, "https://placeholder.local");
    for (const [k, rawVal] of entries) {
      const val = rawVal
        .replaceAll("{block}", blockTag)
        .replaceAll("{click_id}", targetClickId)
        .replaceAll("{subid}", targetClickId);
      if (!u.searchParams.has(k)) u.searchParams.set(k, val);
    }
    return base.startsWith("http") ? u.toString() : `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return base;
  }
}

function extractClickIdFromTarget(targetUrl: string): string {
  try {
    const u = new URL(targetUrl);
    return u.searchParams.get("click_id") ?? u.searchParams.get("subid") ?? u.searchParams.get("cid") ?? "";
  } catch {
    return "";
  }
}

function str(props: Record<string, unknown>, key: string, fallback = ""): string {
  const v = props[key];
  return typeof v === "string" ? v : fallback;
}

function strList(props: Record<string, unknown>, key: string): string[] {
  const v = props[key];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function resolveBlockCtaUrl(
  props: Record<string, unknown>,
  target: string,
  subIds: Record<string, string>,
  blockTag: string,
): string {
  const rawCta = str(props, "ctaUrl", "{target}").trim();
  const binding = props.offerBinding as { offerId?: string | number; mode?: string } | undefined;
  const offerId = binding?.offerId != null ? String(binding.offerId).trim() : "";
  const effectiveRaw =
    offerId && /^\d+$/.test(offerId) && binding?.mode !== "snapshot" && (!rawCta || rawCta === "{target}")
      ? `{{offer:${offerId}:url}}`
      : rawCta || "{target}";
  return resolveTrackingUrl(effectiveRaw, target, subIds, blockTag);
}

const SAFE_ANCHOR_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;

function wrapBlockWithMeta(html: string, block: ModularBlock): string {
  const vis = block.deviceVisibility;
  const visClass = vis === "mobile" ? "mod-vis-mobile" : vis === "desktop" ? "mod-vis-desktop" : "";
  const rawAnchor = typeof block.anchorId === "string" ? block.anchorId.trim() : "";
  const safeAnchor = SAFE_ANCHOR_RE.test(rawAnchor) ? rawAnchor : "";
  if (!visClass && !safeAnchor) return html;
  const idAttr = safeAnchor ? ` id="${safeAnchor}"` : "";
  const clsAttr = visClass ? ` class="${visClass}"` : "";
  return `<div${idAttr}${clsAttr}>${html}</div>`;
}

function renderTrustHeader(props: Record<string, unknown>): string {
  const brand = escapeHtmlText(str(props, "brandName", "Review Hub"));
  const updated = escapeHtmlText(str(props, "updatedText"));
  const disclosure = escapeHtmlText(str(props, "disclosureText"));
  const updatedHtml = updated ? `<span>${updated}</span>` : "";
  const discHtml = disclosure ? `<div class="mod-disclosure">${disclosure}</div>` : "";
  return `<header class="mod-block mod-trust"><strong>${brand}</strong>${updatedHtml}${discHtml}</header>`;
}

function renderHeroBlock(props: Record<string, unknown>, target: string, subIds: Record<string, string>): string {
  const badge = str(props, "badge") ? `<span class="mod-badge">${escapeHtmlText(str(props, "badge"))}</span>` : "";
  const title = escapeHtmlText(str(props, "title"));
  const subtitle = str(props, "subtitle") ? `<p>${escapeHtmlText(str(props, "subtitle"))}</p>` : "";
  const imgUrl = str(props, "image");
  const img =
    imgUrl && isSafeDisplayUrl(imgUrl) ? `<img src="${escapeHtmlText(imgUrl)}" alt="${title}" loading="lazy" />` : "";
  const ctaHref = escapeHtmlText(resolveBlockCtaUrl(props, target, subIds, "hero"));
  const ctaText = escapeHtmlText(str(props, "ctaText", "Continue"));
  return `<section class="mod-block mod-hero">${badge}<h1>${title}</h1>${subtitle}${img}<a class="mod-cta" data-lp-cta="hero" href="${ctaHref}" rel="noreferrer noopener">${ctaText}</a></section>`;
}

function renderOfferBoxBlock(
  props: Record<string, unknown>,
  target: string,
  subIds: Record<string, string>,
  idx: number,
): string {
  const title = escapeHtmlText(str(props, "title", "Featured Offer"));
  const discount = str(props, "discountTag");
  const corner = discount ? `<span class="mod-offer-corner">${escapeHtmlText(discount)}</span>` : "";
  const rating = str(props, "rating") ? `<span class="mod-score">${escapeHtmlText(str(props, "rating"))}</span>` : "";
  const oldP = str(props, "oldPrice")
    ? `<span class="mod-price-old">${escapeHtmlText(str(props, "oldPrice"))}</span>`
    : "";
  const nowP = str(props, "price") ? `<span class="mod-price-now">${escapeHtmlText(str(props, "price"))}</span>` : "";
  const coupon = str(props, "couponCode");
  const couponBtn = coupon
    ? `<button type="button" class="mod-coupon" data-copy-code="${escapeHtmlText(coupon)}">Code: ${escapeHtmlText(coupon)} (Copy)</button>`
    : "";
  const pros = strList(props, "pros");
  const cons = strList(props, "cons");
  const prosHtml = pros.length
    ? `<ul class="mod-pros">${pros.map((x) => `<li>${escapeHtmlText(x)}</li>`).join("")}</ul>`
    : "";
  const consHtml = cons.length
    ? `<ul class="mod-cons">${cons.map((x) => `<li>${escapeHtmlText(x)}</li>`).join("")}</ul>`
    : "";
  const prosCons = prosHtml || consHtml ? `<div class="mod-pros-cons">${prosHtml}${consHtml}</div>` : "";
  const summary = str(props, "summary") ? `<p>${escapeHtmlText(str(props, "summary"))}</p>` : "";
  const href = escapeHtmlText(resolveBlockCtaUrl(props, target, subIds, `offer_${idx}`));
  const ctaText = escapeHtmlText(str(props, "ctaText", "Claim Offer"));
  return `<section class="mod-block mod-offer" id="offer-${idx}">${corner}<div class="mod-offer-head"><h2>${title}</h2>${rating}</div><div class="mod-price-row">${oldP}${nowP}${couponBtn}</div>${summary}${prosCons}<a class="mod-cta" data-lp-cta="offer_${idx}" href="${href}" rel="noreferrer noopener">${ctaText}</a></section>`;
}

function renderSingleTopListItem(
  item: ModularListItem,
  idx: number,
  target: string,
  subIds: Record<string, string>,
): string {
  const rank = Math.max(1, Math.min(100, item.rank));
  const title = escapeHtmlText(item.title);
  const badge = item.badge ? `<span class="mod-badge">${escapeHtmlText(item.badge)}</span>` : "";
  const rating = item.rating ? `<span class="mod-score">${escapeHtmlText(item.rating)}</span>` : "";
  const img =
    item.image && isSafeDisplayUrl(item.image)
      ? `<img class="tc-slot-img" src="${escapeHtmlText(item.image)}" alt="${title}" loading="lazy" />`
      : "";
  const priceHtml = item.price ? `<span class="mod-list-price">${escapeHtmlText(item.price)}</span>` : "";
  const couponHtml = item.couponCode
    ? `<button type="button" class="mod-coupon" data-copy-code="${escapeHtmlText(item.couponCode)}">Code: ${escapeHtmlText(item.couponCode)} (Copy)</button>`
    : "";
  const metaRow = priceHtml || couponHtml ? `<div class="mod-list-meta">${priceHtml}${couponHtml}</div>` : "";
  const summary = item.summary ? `<p>${escapeHtmlText(item.summary)}</p>` : "";
  const pros = item.pros?.length
    ? `<ul class="mod-pros">${item.pros.map((p) => `<li>${escapeHtmlText(p)}</li>`).join("")}</ul>`
    : "";
  const cons = item.cons?.length
    ? `<ul class="mod-cons">${item.cons.map((c) => `<li>${escapeHtmlText(c)}</li>`).join("")}</ul>`
    : "";
  const prosCons = pros || cons ? `<div class="mod-pros-cons">${pros}${cons}</div>` : "";
  const href = escapeHtmlText(resolveTrackingUrl(item.ctaUrl, target, subIds, `list_${rank}_${idx}`));
  const ctaText = escapeHtmlText(item.ctaText || "Learn More");
  return `<article class="mod-list-card" id="rank-${rank}" data-rank="${rank}"><div class="mod-list-head"><span class="mod-rank">#${rank}</span><h3>${title}</h3>${badge}${rating}</div>${metaRow}${img}${summary}${prosCons}<a class="mod-cta" data-lp-cta="list_${rank}" href="${href}" rel="noreferrer noopener">${ctaText}</a></article>`;
}

export function renderTopListItems(
  items: readonly ModularListItem[],
  target: string,
  subIds: Record<string, string> = {},
): string {
  return items.map((item, idx) => renderSingleTopListItem(item, idx, target, subIds)).join("");
}

function renderTopListBlock(props: Record<string, unknown>, target: string, subIds: Record<string, string>): string {
  const heading = str(props, "heading") ? `<h2>${escapeHtmlText(str(props, "heading"))}</h2>` : "";
  const rawItems = Array.isArray(props.items) ? (props.items as ModularListItem[]) : [];
  return `<section class="mod-block" id="top-list">${heading}${renderTopListItems(rawItems, target, subIds)}</section>`;
}

function renderComparisonTableBlock(
  props: Record<string, unknown>,
  target: string,
  subIds: Record<string, string>,
): string {
  const heading = str(props, "heading") ? `<h2>${escapeHtmlText(str(props, "heading"))}</h2>` : "";
  const cols = strList(props, "columns");
  const rows = Array.isArray(props.rows) ? (props.rows as Array<Record<string, unknown>>) : [];
  const headHtml = cols.length
    ? `<thead><tr>${cols.map((c) => `<th>${escapeHtmlText(c)}</th>`).join("")}</tr></thead>`
    : "";
  const bodyHtml = rows
    .map((r, i) => {
      const href = escapeHtmlText(resolveTrackingUrl(str(r, "ctaUrl", "{target}"), target, subIds, `table_${i}`));
      return `<tr><td><strong>${escapeHtmlText(str(r, "name"))}</strong></td><td>${escapeHtmlText(str(r, "rating"))}</td><td>${escapeHtmlText(str(r, "highlight"))}</td><td>${escapeHtmlText(str(r, "price"))}</td><td><a class="mod-cta" data-lp-cta="table_${i}" href="${href}" rel="noreferrer noopener">${escapeHtmlText(str(r, "ctaText", "Visit"))}</a></td></tr>`;
    })
    .join("");
  return `<section class="mod-block" id="comparison">${heading}<div class="mod-table-wrap"><table class="mod-table">${headHtml}<tbody>${bodyHtml}</tbody></table></div></section>`;
}

function renderVersusBoxBlock(props: Record<string, unknown>, target: string, subIds: Record<string, string>): string {
  const heading = str(props, "heading") ? `<h2>${escapeHtmlText(str(props, "heading"))}</h2>` : "";
  const lHref = escapeHtmlText(resolveTrackingUrl(str(props, "leftCtaUrl", "{target}"), target, subIds, "vs_left"));
  const rHref = escapeHtmlText(resolveTrackingUrl(str(props, "rightCtaUrl", "{target}"), target, subIds, "vs_right"));
  const specs = Array.isArray(props.specs) ? (props.specs as Array<Record<string, unknown>>) : [];
  const specsHtml = specs
    .map(
      (s) =>
        `<tr><td>${escapeHtmlText(str(s, "leftValue"))}</td><th>${escapeHtmlText(str(s, "label"))}</th><td>${escapeHtmlText(str(s, "rightValue"))}</td></tr>`,
    )
    .join("");
  return `<section class="mod-block" id="versus">${heading}<div class="mod-vs-grid"><div><h3>${escapeHtmlText(str(props, "leftName"))}</h3><div class="mod-score">${escapeHtmlText(str(props, "leftScore"))}</div></div><div class="mod-vs-badge">VS</div><div><h3>${escapeHtmlText(str(props, "rightName"))}</h3><div class="mod-score">${escapeHtmlText(str(props, "rightScore"))}</div></div></div><table class="mod-table"><tbody>${specsHtml}</tbody></table><div class="mod-pros-cons"><a class="mod-cta" data-lp-cta="vs_left" href="${lHref}" rel="noreferrer noopener">${escapeHtmlText(str(props, "leftCtaText", "Choose A"))}</a><a class="mod-cta" data-lp-cta="vs_right" href="${rHref}" rel="noreferrer noopener">${escapeHtmlText(str(props, "rightCtaText", "Choose B"))}</a></div></section>`;
}

function renderQuizBlock(props: Record<string, unknown>, target: string, subIds: Record<string, string>): string {
  const heading = escapeHtmlText(str(props, "heading", "Find Your Match"));
  const question = escapeHtmlText(str(props, "question"));
  const opts = strList(props, "options");
  const optsHtml = opts.map((o) => `<button type="button" class="mod-quiz-btn">${escapeHtmlText(o)}</button>`).join("");
  const href = escapeHtmlText(resolveBlockCtaUrl(props, target, subIds, "quiz_result"));
  return `<section class="mod-block" data-quiz="1"><h2>${heading}</h2><p>${question}</p><div class="mod-quiz-opts">${optsHtml}</div><div data-quiz-result="1" style="display:none;margin-top:12px"><h3>${escapeHtmlText(str(props, "resultTitle"))}</h3><p>${escapeHtmlText(str(props, "resultSubtitle"))}</p><a class="mod-cta" data-lp-cta="quiz" href="${href}" rel="noreferrer noopener">${escapeHtmlText(str(props, "ctaText", "Continue"))}</a></div></section>`;
}

function renderSocialProofBlock(props: Record<string, unknown>): string {
  const heading = str(props, "heading") ? `<h2>${escapeHtmlText(str(props, "heading"))}</h2>` : "";
  const reviews = Array.isArray(props.reviews) ? (props.reviews as Array<Record<string, unknown>>) : [];
  const cards = reviews
    .map(
      (r) =>
        `<div class="mod-review-card"><strong>${escapeHtmlText(str(r, "author"))}</strong> · <span>★ ${escapeHtmlText(str(r, "rating", "5.0"))}</span><p>${escapeHtmlText(str(r, "quote"))}</p></div>`,
    )
    .join("");
  return `<section class="mod-block">${heading}<div class="mod-reviews">${cards}</div></section>`;
}

function renderComplianceFooter(props: Record<string, unknown>): string {
  const disclaimer = escapeHtmlText(str(props, "disclaimer"));
  const copyright = escapeHtmlText(str(props, "copyright"));
  const policiesHtml = renderCompliancePoliciesHtml(props);
  const links = Array.isArray(props.links) ? (props.links as Array<Record<string, unknown>>) : [];
  const linksHtml = links
    .filter((l) => str(l, "label") && isSafeDisplayUrl(str(l, "url")))
    .map((l) => `<a href="${escapeHtmlText(str(l, "url"))}">${escapeHtmlText(str(l, "label"))}</a>`)
    .join("");
  return `<footer class="mod-block mod-footer">${policiesHtml}<p>${disclaimer}</p><p>${copyright}</p><div class="mod-footer-links">${linksHtml}</div></footer>`;
}

function renderSmartFormBlock(
  props: Record<string, unknown>,
  checkedTargetUrl: string,
  subIdParams: Record<string, string>,
): string {
  const cfg = normalizeSmartFormProps(props);
  const actionUrl = resolveTrackingUrl(cfg.submitActionUrl || "{target}", checkedTargetUrl, subIdParams, "smart_form");
  const encodedCfg = escapeHtmlText(JSON.stringify({ ...cfg, submitActionUrl: actionUrl }));
  const stepsHtml = cfg.steps
    .map(
      (step, idx) =>
        `<fieldset class="mod-sf-step" data-step-id="${escapeHtmlText(step.id)}"${idx > 0 ? " hidden" : ""}>` +
        `<legend>${escapeHtmlText(step.title)}</legend>` +
        step.fields
          .map((f) =>
            f.type === "calculated"
              ? `<div class="mod-sf-calc" data-calc-field="${escapeHtmlText(f.name)}"><span>${escapeHtmlText(f.label)}</span><strong data-calc-output="${escapeHtmlText(f.name)}">0</strong></div>`
              : `<label class="mod-sf-field"><span>${escapeHtmlText(f.label)}</span><input name="${escapeHtmlText(f.name)}" type="${escapeHtmlText(f.type === "number" || f.type === "email" ? f.type : "text")}"${f.required ? " required" : ""} /></label>`,
          )
          .join("") +
        `</fieldset>`,
    )
    .join("");
  return `<section class="mod-block mod-smart-form" data-smart-form="${encodedCfg}"><h3>${escapeHtmlText(cfg.title)}</h3><p>${escapeHtmlText(cfg.subtitle || "")}</p><form method="get" action="${escapeHtmlText(actionUrl)}">${stepsHtml}<button type="submit">${escapeHtmlText(cfg.submitLabel)}</button></form></section>`;
}

function renderSingleBlock(
  block: ModularBlock,
  idx: number,
  checkedTargetUrl: string,
  subIdParams: Record<string, string>,
): string {
  switch (block.type) {
    case "trust_header":
      return renderTrustHeader(block.props);
    case "hero":
      return renderHeroBlock(block.props, checkedTargetUrl, subIdParams);
    case "methodology_author":
      return renderMethodologyAuthorBlock(block.props);
    case "offer_box":
      return renderOfferBoxBlock(block.props, checkedTargetUrl, subIdParams, idx);
    case "top_list":
      return renderTopListBlock(block.props, checkedTargetUrl, subIdParams);
    case "comparison_table":
      return renderComparisonTableBlock(block.props, checkedTargetUrl, subIdParams);
    case "versus_box":
      return renderVersusBoxBlock(block.props, checkedTargetUrl, subIdParams);
    case "rich_media":
      return `<section class="mod-block mod-rich">${sanitizeRichHtml(str(block.props, "html"))}</section>`;
    case "quiz":
      return renderQuizBlock(block.props, checkedTargetUrl, subIdParams);
    case "smart_form":
      return renderSmartFormBlock(block.props, checkedTargetUrl, subIdParams);
    case "social_proof":
      return renderSocialProofBlock(block.props);
    case "faq_accordion":
      return renderFaqAccordionBlock(block.props);
    case "compliance_footer":
      return renderComplianceFooter(block.props);
  }
}

export function renderModularBlocksHtml(
  blocks: readonly ModularBlock[],
  checkedTargetUrl: string,
  subIdParams: Record<string, string> = {},
): string {
  return blocks
    .filter((b) => b.enabled !== false)
    .map((block, idx) => wrapBlockWithMeta(renderSingleBlock(block, idx, checkedTargetUrl, subIdParams), block))
    .join("\n");
}

export function renderFloatingParts(
  floating: FloatingConfig | undefined,
  checkedTargetUrl: string,
  subIdParams: Record<string, string> = {},
  blocks?: readonly ModularBlock[],
): { topHtml: string; bottomHtml: string } {
  if (!floating) return { topHtml: "", bottomHtml: "" };
  const topParts: string[] = [];
  if (floating.countdownEnabled) {
    const mins = Math.max(1, Math.min(1440, floating.countdownMinutes ?? 15));
    topParts.push(
      `<div class="mod-countdown" data-countdown-mins="${mins}">${escapeHtmlText(floating.countdownText || "Offer Ends In")} <span data-countdown-clock="${mins}">${String(mins).padStart(2, "0")}:00</span></div>`,
    );
  }
  if (floating.stickyTocEnabled) {
    topParts.push(buildDynamicStickyTocHtml(blocks));
  }

  let bottomHtml = "";
  if (floating.stickyBarEnabled) {
    const href = escapeHtmlText(
      resolveTrackingUrl(floating.stickyBarCtaUrl, checkedTargetUrl, subIdParams, "sticky_bar"),
    );
    const price = floating.stickyBarPrice ? ` <strong>${escapeHtmlText(floating.stickyBarPrice)}</strong>` : "";
    const hiddenAttr = floating.showAfterScroll ? ' data-scroll-hidden="1"' : "";
    bottomHtml = `<div class="mod-sticky-bar"${hiddenAttr}><span>${escapeHtmlText(floating.stickyBarText || "")}${price}</span><a class="mod-cta" data-lp-cta="sticky_bar" href="${href}" rel="noreferrer noopener">${escapeHtmlText(floating.stickyBarCtaText || "Claim Offer")}</a></div>`;
  }

  const interactiveJs = `<script>(function(){document.querySelectorAll('[data-copy-code]').forEach(function(b){b.addEventListener('click',function(){var c=b.getAttribute('data-copy-code')||'';if(navigator.clipboard)navigator.clipboard.writeText(c);b.textContent='Copied: '+c;});});document.querySelectorAll('[data-quiz] .mod-quiz-btn').forEach(function(b){b.addEventListener('click',function(){var q=b.closest('[data-quiz]');var r=q&&q.querySelector('[data-quiz-result]');if(r)r.style.display='block';});});var bar=document.querySelector('.mod-sticky-bar[data-scroll-hidden="1"]');if(bar){window.addEventListener('scroll',function(){bar.setAttribute('data-scroll-hidden',window.scrollY>240?'0':'1');},{passive:true});}var clk=document.querySelector('[data-countdown-clock]');if(clk){var sec=(parseInt(clk.getAttribute('data-countdown-clock')||'15',10))*60;setInterval(function(){if(sec>0)sec--;var m=String(Math.floor(sec/60)).padStart(2,'0'),s=String(sec%60).padStart(2,'0');clk.textContent=m+':'+s;},1000);}})();</script>`;
  return {
    topHtml: topParts.join(""),
    bottomHtml: `${bottomHtml}${interactiveJs}`,
  };
}

const SAFE_PIXEL_ID = /^[A-Za-z0-9_-]{4,40}$/;

export function renderTrackingPixelsHtml(tracking: Partial<TrackingConfig> | undefined): string {
  if (!tracking) return "";
  const snippets: string[] = [];
  if (tracking.metaPixelId && SAFE_PIXEL_ID.test(tracking.metaPixelId)) {
    const id = tracking.metaPixelId;
    snippets.push(
      `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${id}');fbq('track','PageView');</script>`,
    );
  }
  if (tracking.googleAdsId && SAFE_PIXEL_ID.test(tracking.googleAdsId)) {
    const id = tracking.googleAdsId;
    snippets.push(
      `<script async src="https://www.googletagmanager.com/gtag/js?id=${id}"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${id}');</script>`,
    );
  }
  if (tracking.taboolaPixelId && SAFE_PIXEL_ID.test(tracking.taboolaPixelId)) {
    const id = tracking.taboolaPixelId;
    snippets.push(
      `<script>window._tfa=window._tfa||[];window._tfa.push({notify:'event',name:'page_view',id:${JSON.stringify(id)}});</script>`,
    );
  }
  if (tracking.tiktokPixelId && SAFE_PIXEL_ID.test(tracking.tiktokPixelId)) {
    const id = tracking.tiktokPixelId;
    snippets.push(
      `<script>window.ttq=window.ttq||[];window.ttq.load&&window.ttq.load(${JSON.stringify(id)});</script>`,
    );
  }
  return snippets.join("");
}
