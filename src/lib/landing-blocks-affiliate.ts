/**
 * @module src/lib/landing-blocks-affiliate
 * Renderers for ad-compliant editorial & affiliate marketing blocks:
 * - E-E-A-T author & testing methodology rubric (`methodology_author`)
 * - Accessible FAQ accordion + FAQPage JSON-LD (`faq_accordion`)
 * - On-page legal/privacy policy drawers for `compliance_footer`
 * - Dynamic Sticky Jump TOC built from enabled block anchors
 * - Top-list item price/coupon meta & pros/cons helper
 */
import type { ModularBlock, ModularListItem } from "../../shared/landing-modular";

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function propStr(props: Record<string, unknown>, key: string, fallback = ""): string {
  const v = props[key];
  return typeof v === "string" ? v : fallback;
}

const SAFE_ANCHOR_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;

export function renderTopListItemExtras(item: ModularListItem): { metaRow: string; prosCons: string } {
  const priceHtml = item.price ? `<span class="mod-list-price">${esc(item.price)}</span>` : "";
  const couponHtml = item.couponCode
    ? `<button type="button" class="mod-coupon" data-copy-code="${esc(item.couponCode)}">Code: ${esc(item.couponCode)} (Copy)</button>`
    : "";
  const metaRow = priceHtml || couponHtml ? `<div class="mod-list-meta">${priceHtml}${couponHtml}</div>` : "";
  const pros = item.pros?.length
    ? `<ul class="mod-pros">${item.pros.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`
    : "";
  const cons = item.cons?.length
    ? `<ul class="mod-cons">${item.cons.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`
    : "";
  const prosCons = pros || cons ? `<div class="mod-pros-cons">${pros}${cons}</div>` : "";
  return { metaRow, prosCons };
}

export function renderMethodologyAuthorBlock(props: Record<string, unknown>): string {
  const heading = esc(propStr(props, "heading", "Testing Methodology & Editorial Team"));
  const authorName = esc(propStr(props, "authorName", "Editorial Review Team"));
  const credentials = propStr(props, "authorCredentials");
  const reviewedDate = propStr(props, "reviewedDate");
  const independenceNote = propStr(props, "independenceNote");
  const metrics = Array.isArray(props.metrics) ? (props.metrics as Array<Record<string, unknown>>) : [];

  const metricsHtml = metrics.length
    ? `<div class="mod-rubric-grid">${metrics
        .map(
          (m) =>
            `<div class="mod-rubric-card"><div class="mod-rubric-head"><strong>${esc(propStr(m, "label"))}</strong><span class="mod-rubric-weight">${esc(propStr(m, "weight"))}</span></div><p>${esc(propStr(m, "detail"))}</p></div>`,
        )
        .join("")}</div>`
    : "";

  const metaParts = [
    `<div class="mod-author-box"><strong>${authorName}</strong>`,
    reviewedDate ? `<span class="mod-author-date">${esc(reviewedDate)}</span>` : "",
    credentials ? `<p class="mod-author-bio">${esc(credentials)}</p>` : "",
    independenceNote ? `<p class="mod-author-note">${esc(independenceNote)}</p>` : "",
    "</div>",
  ].join("");

  return `<section class="mod-block mod-methodology"><h2>${heading}</h2>${metaParts}${metricsHtml}</section>`;
}

function buildFaqSchemaScript(items: Array<{ question: string; answer: string }>): string {
  if (!items.length) return "";
  const schema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.answer,
      },
    })),
  };
  const safeJson = JSON.stringify(schema).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">${safeJson}</script>`;
}

export function renderFaqAccordionBlock(props: Record<string, unknown>): string {
  const heading = esc(propStr(props, "heading", "Frequently Asked Questions"));
  const rawItems = Array.isArray(props.items) ? (props.items as Array<Record<string, unknown>>) : [];
  const items = rawItems
    .map((item) => ({
      question: propStr(item, "question").trim(),
      answer: propStr(item, "answer").trim(),
    }))
    .filter((item) => item.question && item.answer);

  const listHtml = items
    .map(
      (item, idx) =>
        `<details class="mod-faq-item"${idx === 0 ? " open" : ""}><summary>${esc(item.question)}</summary><p>${esc(item.answer)}</p></details>`,
    )
    .join("");

  const schemaHtml = props.includeSchema !== false ? buildFaqSchemaScript(items) : "";
  return `<section class="mod-block mod-faq"><h2>${heading}</h2><div class="mod-faq-list">${listHtml}</div>${schemaHtml}</section>`;
}

export function renderCompliancePoliciesHtml(props: Record<string, unknown>): string {
  const policies = Array.isArray(props.policies) ? (props.policies as Array<Record<string, unknown>>) : [];
  const valid = policies
    .map((p, idx) => {
      const rawId = propStr(p, "id", `policy-${idx}`).trim();
      const safeId = SAFE_ANCHOR_ID_RE.test(rawId) ? rawId : `policy-${idx}`;
      return {
        id: safeId,
        title: propStr(p, "title").trim(),
        body: propStr(p, "body").trim(),
      };
    })
    .filter((p) => p.title && p.body);

  if (!valid.length) return "";
  const cards = valid
    .map(
      (p) =>
        `<details class="mod-policy-item" id="${p.id}"><summary>${esc(p.title)}</summary><p>${esc(p.body)}</p></details>`,
    )
    .join("");
  return `<div class="mod-policy-grid">${cards}</div>`;
}

export function renderComplianceFooterBlock(
  props: Record<string, unknown>,
  isSafeUrl: (raw: string) => boolean,
): string {
  const disclaimer = esc(propStr(props, "disclaimer"));
  const copyright = esc(propStr(props, "copyright"));
  const policiesHtml = renderCompliancePoliciesHtml(props);
  const links = Array.isArray(props.links) ? (props.links as Array<Record<string, unknown>>) : [];
  const linksHtml = links
    .filter((l) => propStr(l, "label") && isSafeUrl(propStr(l, "url")))
    .map((l) => {
      const url = propStr(l, "url").trim();
      const targetAttr = url.startsWith("#") ? "" : ' target="_blank" rel="noopener noreferrer"';
      return `<a href="${esc(url)}"${targetAttr}>${esc(propStr(l, "label"))}</a>`;
    })
    .join("");
  return `<footer class="mod-block mod-footer">${policiesHtml}<p>${disclaimer}</p><p>${copyright}</p><div class="mod-footer-links">${linksHtml}</div></footer>`;
}

export function buildDynamicStickyTocHtml(blocks: readonly ModularBlock[] | undefined): string {
  const anchors = (blocks ?? [])
    .filter((b) => b.enabled !== false && typeof b.anchorId === "string" && SAFE_ANCHOR_ID_RE.test(b.anchorId.trim()))
    .map((b) => ({
      id: b.anchorId!.trim(),
      label: (b.label || b.anchorId || b.type).trim(),
    }))
    .slice(0, 8);

  if (anchors.length >= 2) {
    const links = anchors.map((a) => `<a href="#${a.id}">${esc(a.label)}</a>`).join("");
    return `<nav class="mod-sticky-toc" aria-label="Page sections">${links}</nav>`;
  }
  return `<nav class="mod-sticky-toc" aria-label="Page sections"><a href="#top-list">Top Picks</a><a href="#comparison">Compare</a><a href="#offer-1">Best Deal</a></nav>`;
}
