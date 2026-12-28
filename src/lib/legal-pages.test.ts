import { describe, expect, it } from "vitest";
import { isLegalPagePath, isReservedLegalAlias, resolveLegalPageKind } from "../../shared/legal-paths";
import { applyDomainLegalMacros, renderLegalPageHtml, resolveDomainLegalIdentity } from "./legal-pages";
import { isServicePath } from "./host-policy";
import { landingSchema } from "./entities/schemas-infra";
import { campaignSchema } from "./entities/schemas-traffic";
import { app } from "../app";
import { clickApp } from "../app-click";
import { renderSmartOfferDemoLanding } from "../modules/landings/smart-demo";
import type { Env } from "../types";

describe("domain-adaptive standalone legal pages", () => {
  it("recognizes all standard legal paths and excludes them from host-policy catch/SPA fallback", () => {
    for (const p of [
      "/privacy",
      "/privacy-policy",
      "/terms",
      "/terms-of-use",
      "/terms-of-service",
      "/tc",
      "/disclaimer",
      "/disclosure",
      "/affiliate-disclosure",
      "/contact",
      "/about",
    ]) {
      expect(isLegalPagePath(p)).toBe(true);
      expect(resolveLegalPageKind(p)).not.toBeNull();
      expect(isServicePath(p)).toBe(true);
    }
    expect(isLegalPagePath("/")).toBe(false);
    expect(isLegalPagePath("/lp/smart-offer-demo")).toBe(false);
  });

  it("derives root domain, siteName, and contactEmail accurately across subdomains and multi-part TLDs", () => {
    expect(resolveDomainLegalIdentity("p.isuyee.com:443", 2026)).toEqual({
      domain: "p.isuyee.com",
      rootDomain: "isuyee.com",
      siteName: "p.isuyee.com",
      contactEmail: "contact@isuyee.com",
      year: "2026",
    });
    expect(resolveDomainLegalIdentity("deals.shop.co.uk", 2026)).toEqual({
      domain: "deals.shop.co.uk",
      rootDomain: "shop.co.uk",
      siteName: "deals.shop.co.uk",
      contactEmail: "contact@shop.co.uk",
      year: "2026",
    });
  });

  it("applies domain legal macros and replaces legacy .example emails safely", () => {
    const raw =
      "© {year} {site_name} ({domain}) · {contact_email} · old: editorial@reviewhub.example / editorial@fintechlab.example";
    const out = applyDomainLegalMacros(raw, "reviews.mybrand.io", 2026);
    expect(out).toBe(
      "© 2026 reviews.mybrand.io (reviews.mybrand.io) · contact@mybrand.io · old: contact@mybrand.io / contact@mybrand.io",
    );
  });

  it("renders clean standalone HTML with domain consistency and no tracker SPA markup", () => {
    const id = resolveDomainLegalIdentity("deals.cloudguide.net", 2026);
    const html = renderLegalPageHtml("terms", id);
    expect(html).toContain("Terms &amp; Conditions");
    expect(html).toContain("deals.cloudguide.net");
    expect(html).toContain("contact@cloudguide.net");
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/disclaimer"');
    expect(html).toContain('href="/contact"');
    expect(html).not.toContain('<div id="root">');
  });

  it("serves 200 standalone legal pages on app without falling back to SPA ASSETS", async () => {
    const env = {
      ASSETS: { fetch: async () => new Response('<div id="root">SPA</div>', { status: 200 }) },
    } as unknown as Env;

    const res = await app.request("https://deals.alpha-review.com/privacy", {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain("deals.alpha-review.com");
    expect(body).toContain("contact@alpha-review.com");
    expect(body).not.toContain('<div id="root">');

    const tc = await app.request("https://deals.alpha-review.com/tc", {}, env);
    expect(tc.status).toBe(200);
    expect(await tc.text()).toContain("Terms &amp; Conditions");

    const clickRes = await clickApp.request("https://deals.alpha-review.com/disclaimer", {}, env);
    expect(clickRes.status).toBe(200);
    expect(await clickRes.text()).toContain("FTC &amp; Affiliate Material Connection Disclosure");

    // Trailing slash & uppercase variants must also resolve to 200 standalone legal pages (never SPA fallback)
    for (const variant of ["/privacy/", "/Privacy", "/TC/"]) {
      const r1 = await app.request(`https://deals.alpha-review.com${variant}`, {}, env);
      expect(r1.status).toBe(200);
      expect(await r1.text()).not.toContain('<div id="root">');
      const r2 = await clickApp.request(`https://deals.alpha-review.com${variant}`, {}, env);
      expect(r2.status).toBe(200);
      expect(await r2.text()).not.toContain('<div id="root">');
    }

    // Malformed Host headers must fall back cleanly to safe default
    expect(resolveDomainLegalIdentity("..", 2026).domain).toBe("this-site.local");
    expect(resolveDomainLegalIdentity("-.example", 2026).domain).toBe("this-site.local");
  });

  it("renders demo landing with domain-adapted TC/copyright and new-tab standalone legal links", async () => {
    const res = await renderSmartOfferDemoLanding("https://p.isuyee.com/lp/smart-offer-demo");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("p.isuyee.com");
    expect(html).toContain("contact@isuyee.com");
    expect(html).not.toContain("editorial@cloudbench-reviews.example");
    expect(html).toContain('href="/privacy" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('href="/terms" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('href="/disclaimer" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('href="/contact" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('href="#top-picks">Top Picks</a>');
  });

  it("rejects reserved legal paths as Landing or Campaign aliases (case-insensitive)", () => {
    for (const bad of ["privacy", "Privacy", "terms", "TC", "disclaimer", "contact", "about"]) {
      expect(isReservedLegalAlias(bad)).toBe(true);
      const lpRes = landingSchema.safeParse({ name: "LP", alias: bad });
      expect(lpRes.success).toBe(false);
      const campRes = campaignSchema.safeParse({ name: "Camp", alias: bad });
      expect(campRes.success).toBe(false);
    }
    expect(isReservedLegalAlias("spring-promo")).toBe(false);
    expect(landingSchema.parse({ name: "LP", alias: "spring-promo" }).alias).toBe("spring-promo");
    expect(campaignSchema.parse({ name: "Camp", alias: "spring-promo" }).alias).toBe("spring-promo");
  });
});
