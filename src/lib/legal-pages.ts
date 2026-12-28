/**
 * @module src/lib/legal-pages
 * Domain-adaptive standalone legal/compliance HTML pages (Privacy, T&C, FTC Disclosure, Contact)
 * and domain macro substitution for landing page footers/disclosures.
 */
import type { LegalPageKind } from "../../shared/legal-paths";

export interface DomainLegalIdentity {
  domain: string;
  rootDomain: string;
  siteName: string;
  contactEmail: string;
  year: string;
}

const MULTI_PART_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "com.au",
  "net.au",
  "org.au",
  "com.cn",
  "net.cn",
  "org.cn",
  "co.jp",
  "ne.jp",
  "or.jp",
  "com.hk",
  "com.tw",
  "com.sg",
  "com.br",
  "co.nz",
  "co.kr",
  "co.in",
]);

const LEGACY_PLACEHOLDER_EMAILS_RE = /editorial@(?:reviewhub|fintechlab|cloudbench-reviews)\.example/gi;

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const STRICT_HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function cleanHostname(rawHost: string | null | undefined): string {
  const stripped = (rawHost ?? "").trim().toLowerCase().split(":")[0]?.replace(/\.+$/, "") ?? "";
  return stripped.length <= 253 && STRICT_HOSTNAME_RE.test(stripped) ? stripped : "this-site.local";
}

function extractRootDomain(hostname: string): string {
  const parts = hostname.split(".").filter(Boolean);
  if (parts.length <= 2) return hostname;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

/** Derives domain-consistent legal identity from the incoming request Host header. */
export function resolveDomainLegalIdentity(
  rawHost: string | null | undefined,
  nowYear = new Date().getUTCFullYear(),
): DomainLegalIdentity {
  const domain = cleanHostname(rawHost);
  const rootDomain = extractRootDomain(domain);
  return {
    domain,
    rootDomain,
    siteName: domain,
    contactEmail: `contact@${rootDomain}`,
    year: String(nowYear),
  };
}

/** Expands domain legal macros and replaces legacy `.example` contact emails inside rendered HTML. */
export function applyDomainLegalMacros(
  html: string,
  rawHost: string | null | undefined,
  nowYear = new Date().getUTCFullYear(),
): string {
  if (!html) return html;
  const id = resolveDomainLegalIdentity(rawHost, nowYear);
  const domain = escapeHtml(id.domain);
  const rootDomain = escapeHtml(id.rootDomain);
  const siteName = escapeHtml(id.siteName);
  const contactEmail = escapeHtml(id.contactEmail);
  const year = escapeHtml(id.year);
  return html
    .replaceAll("{domain}", domain)
    .replaceAll("{root_domain}", rootDomain)
    .replaceAll("{site_name}", siteName)
    .replaceAll("{contact_email}", contactEmail)
    .replaceAll("{year}", year)
    .replace(LEGACY_PLACEHOLDER_EMAILS_RE, contactEmail);
}

interface LegalSection {
  heading: string;
  paragraphs: string[];
}

function buildPrivacyContent(id: DomainLegalIdentity): { title: string; sections: LegalSection[] } {
  const { domain, siteName, contactEmail } = id;
  return {
    title: "Privacy & Cookie Policy",
    sections: [
      {
        heading: "1. Overview",
        paragraphs: [
          `${siteName} (${domain}) respects your privacy and minimizes data collection. We do not sell, rent, or trade personally identifiable information to third parties.`,
        ],
      },
      {
        heading: "2. Cookies & Affiliate Referral Attribution",
        paragraphs: [
          `When you click an outbound partner link on ${domain}, an anonymous referral identifier or first-party session cookie may be used strictly to attribute referrals, prevent automated fraud, and measure site performance in compliance with GDPR, CCPA, and applicable privacy regulations.`,
        ],
      },
      {
        heading: "3. Third-Party Websites",
        paragraphs: [
          "Outbound links lead to independent third-party merchants and service providers whose own privacy policies govern any purchases or account registrations you complete on their websites.",
        ],
      },
      {
        heading: "4. Your Rights & Contact",
        paragraphs: [
          `You may request access, correction, or deletion of any inquiry data you have submitted by emailing ${contactEmail}.`,
        ],
      },
    ],
  };
}

function buildTermsContent(id: DomainLegalIdentity): { title: string; sections: LegalSection[] } {
  const { domain, siteName, contactEmail } = id;
  return {
    title: "Terms & Conditions",
    sections: [
      {
        heading: "1. Informational Purpose Only",
        paragraphs: [
          `All comparisons, benchmarks, product summaries, and pricing references published on ${siteName} (${domain}) are provided for general informational purposes only and do not constitute legal, financial, or professional advice.`,
        ],
      },
      {
        heading: "2. Pricing, Trials & Renewals",
        paragraphs: [
          "Promotional offers, trial windows, introductory discounts, and standard renewal rates are set by third-party providers and may change without notice. Always confirm final checkout totals, taxes, and renewal terms directly on the provider's official website before purchasing.",
        ],
      },
      {
        heading: "3. Trademarks & Independence",
        paragraphs: [
          `${siteName} is an independent editorial review and comparison site and is not an official website of any third-party brand mentioned. All product names, logos, and trademarks remain the property of their respective owners.`,
        ],
      },
      {
        heading: "4. Limitation of Liability",
        paragraphs: [
          `Use of ${domain} is at your own discretion. For corrections or inquiries regarding these Terms & Conditions, contact ${contactEmail}.`,
        ],
      },
    ],
  };
}

function buildDisclaimerContent(id: DomainLegalIdentity): { title: string; sections: LegalSection[] } {
  const { domain, siteName, contactEmail } = id;
  return {
    title: "FTC & Affiliate Material Connection Disclosure",
    sections: [
      {
        heading: "1. Advertiser & Affiliate Disclosure",
        paragraphs: [
          `${siteName} (${domain}) is an independent review and comparison publication. In accordance with FTC 16 CFR Part 255 and international advertising guidelines, we disclose that we may earn a referral commission when you click partner links and complete a purchase, at no additional cost to you.`,
        ],
      },
      {
        heading: "2. Editorial Independence",
        paragraphs: [
          "Partner compensation never guarantees placement, positive coverage, or exclusion of product limitations. Pricing, renewal rates, and refund terms are verified periodically against official merchant pages.",
        ],
      },
      {
        heading: "3. Questions & Corrections",
        paragraphs: [
          `To report an outdated rate, expired promotion, or factual error on ${domain}, email ${contactEmail}.`,
        ],
      },
    ],
  };
}

function buildContactContent(id: DomainLegalIdentity): { title: string; sections: LegalSection[] } {
  const { domain, siteName, contactEmail } = id;
  return {
    title: "About Us & Editorial Contact",
    sections: [
      {
        heading: "1. About This Publication",
        paragraphs: [
          `${siteName} (${domain}) is operated by an independent editorial team dedicated to transparent product comparisons, pricing breakdowns, and buyer guides. We are not an official brand website or merchant storefront.`,
        ],
      },
      {
        heading: "2. Editorial & Compliance Contact",
        paragraphs: [
          `For editorial corrections, pricing updates, privacy requests, or compliance inquiries related to ${domain}, please contact our team at ${contactEmail}.`,
          "We review all reader and compliance inquiries within 2 business days.",
        ],
      },
    ],
  };
}

function buildLegalContent(kind: LegalPageKind, id: DomainLegalIdentity): { title: string; sections: LegalSection[] } {
  if (kind === "privacy") return buildPrivacyContent(id);
  if (kind === "terms") return buildTermsContent(id);
  if (kind === "disclaimer") return buildDisclaimerContent(id);
  return buildContactContent(id);
}

const LEGAL_CSS =
  "*{box-sizing:border-box}body{margin:0;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.65}" +
  ".wrap{max-width:780px;margin:0 auto;padding:32px 20px 64px}" +
  ".nav{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding-bottom:16px;margin-bottom:24px;border-bottom:1px solid #e2e8f0}" +
  ".brand{font-weight:700;font-size:16px;color:#0f172a;text-decoration:none}" +
  ".links{display:flex;flex-wrap:wrap;gap:12px;font-size:13px}" +
  ".links a{color:#334155;text-decoration:none;padding:4px 8px;border-radius:6px}" +
  ".links a:hover,.links a[aria-current='page']{background:#e2e8f0;color:#0f172a;font-weight:600}" +
  ".card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:28px 24px}" +
  "h1{margin:0 0 8px;font-size:26px;line-height:1.25}" +
  ".meta{margin:0 0 24px;font-size:13px;color:#64748b}" +
  "h2{margin:22px 0 8px;font-size:17px;color:#0f172a}" +
  "p{margin:0 0 12px;font-size:15px;color:#334155}" +
  "footer{margin-top:28px;font-size:12px;color:#64748b;text-align:center}";

/** Renders a clean, standalone, ad-review-compliant legal HTML page tailored to the request domain. */
export function renderLegalPageHtml(kind: LegalPageKind, id: DomainLegalIdentity): string {
  const { title, sections } = buildLegalContent(kind, id);
  const navItems: Array<{ k: LegalPageKind; href: string; label: string }> = [
    { k: "privacy", href: "/privacy", label: "Privacy Policy" },
    { k: "terms", href: "/terms", label: "Terms & Conditions" },
    { k: "disclaimer", href: "/disclaimer", label: "Affiliate Disclosure" },
    { k: "contact", href: "/contact", label: "Contact" },
  ];
  const navHtml = navItems
    .map((n) => `<a href="${n.href}"${n.k === kind ? ' aria-current="page"' : ""}>${escapeHtml(n.label)}</a>`)
    .join("");
  const bodyHtml = sections
    .map((s) => `<h2>${escapeHtml(s.heading)}</h2>${s.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}`)
    .join("");
  const safeSite = escapeHtml(id.siteName);
  const safeTitle = escapeHtml(title);
  const safeEmail = escapeHtml(id.contactEmail);
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${safeTitle} — ${safeSite}</title><style>${LEGAL_CSS}</style></head><body><div class="wrap">` +
    `<header class="nav"><span class="brand">${safeSite}</span><nav class="links" aria-label="Legal">${navHtml}</nav></header>` +
    `<main class="card"><h1>${safeTitle}</h1><p class="meta">Applies to ${escapeHtml(id.domain)} · Updated ${escapeHtml(id.year)}</p>${bodyHtml}</main>` +
    `<footer>© ${escapeHtml(id.year)} ${safeSite}. All rights reserved. Contact: ${safeEmail}</footer></div></body></html>`
  );
}

/** Builds the HTTP Response for a standalone legal page. */
export function buildLegalPageResponse(kind: LegalPageKind, rawHost: string | null | undefined): Response {
  const id = resolveDomainLegalIdentity(rawHost);
  return new Response(renderLegalPageHtml(kind, id), {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
