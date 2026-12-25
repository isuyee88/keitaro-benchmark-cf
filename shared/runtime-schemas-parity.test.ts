import { describe, expect, it } from "vitest";
import {
  emptyOfferMetadata,
  offerMetadataSchema,
  offerProbeStatusSchema,
  parseOfferMetadata,
  parseOfferProbeStatus,
  serializeOfferMetadata,
} from "./offer-metadata";
import { landingRoutingRulesSchema, parseLandingRoutingRules } from "./landing-routing";
import { modularContentSchema, parseModularContent, sanitizeRichHtml } from "./landing-modular";
import { DEFAULT_SMART_FORM_CONFIG, normalizeSmartFormProps, smartFormConfigSchema } from "./smart-form-schema";

describe("Zero-Zod runtime parsers parity with Zod schemas (#1899 Stage 2)", () => {
  it("offer-metadata runtime parser matches offerMetadataSchema & offerProbeStatusSchema", () => {
    const valid = {
      productTitle: "  Pro Plan  ",
      price: "$49",
      rating: 4.8,
      specs: [{ key: "Speed", value: "10 Gbps" }],
      manualLockedFields: ["price"],
    };
    expect(parseOfferMetadata(JSON.stringify(valid))).toEqual(offerMetadataSchema.parse(valid));
    expect(parseOfferMetadata({ rating: 99 })).toEqual(emptyOfferMetadata());
    expect(serializeOfferMetadata(parseOfferMetadata(valid))).toBeTruthy();
    expect(serializeOfferMetadata(emptyOfferMetadata())).toBeNull();

    const probe = {
      ok: true,
      statusCode: 200,
      hopCount: 2,
      domains: ["a.example", "b.example"],
      firstHopDomain: "a.example",
      lastHopDomain: "b.example",
      finalUrl: "https://b.example/out",
      checkedAt: "2026-12-25T00:00:00Z",
    };
    expect(parseOfferProbeStatus(JSON.stringify(probe))).toEqual(offerProbeStatusSchema.parse(probe));
    expect(parseOfferProbeStatus({ ok: true, statusCode: 1200 })).toBeNull();
  });

  it("landing-routing runtime parser matches landingRoutingRulesSchema", () => {
    const rules = [
      {
        id: "r1",
        name: " US Mobile ",
        enabled: true,
        filters: JSON.stringify({ version: 2, mode: "AND", rows: [{ type: "country", values: ["US"], mode: "IS" }] }),
        variants: [{ id: "v1", name: " A ", weight: 70, type: "local", html: "<h1>Hi</h1>" }],
      },
    ];
    expect(parseLandingRoutingRules(JSON.stringify(rules))).toEqual(landingRoutingRulesSchema.parse(rules));
    expect(parseLandingRoutingRules([{ id: "bad", variants: [] }])).toEqual([]);
    expect(parseLandingRoutingRules("not json")).toEqual([]);
  });

  it("landing-modular runtime parser matches modularContentSchema and sanitizes HTML", () => {
    const sample = {
      theme: "dark-fintech",
      title: "  Best VPNs  ",
      items: [{ rank: 1, title: "Alpha" }],
      blocks: [{ id: "b1", type: "hero", props: { headline: "Hi" } }],
      floating: { stickyBarEnabled: true, countdownMinutes: 30 },
      tracking: { subIdParams: { s1: "abc" }, metaPixelId: "12345" },
    };
    expect(parseModularContent(JSON.stringify(sample))).toEqual(modularContentSchema.parse(sample));
    expect(parseModularContent({ theme: "invalid-theme" })).toBeNull();
    expect(sanitizeRichHtml('<p onclick="alert(1)">ok</p><script>bad()</script>')).toBe("<p>ok</p>");
  });

  it("smart-form runtime normalizer matches smartFormConfigSchema", () => {
    const normalized = normalizeSmartFormProps({
      title: "  Quote Form  ",
      steps: DEFAULT_SMART_FORM_CONFIG.steps,
      rules: DEFAULT_SMART_FORM_CONFIG.rules,
    });
    expect(normalized).toEqual(
      smartFormConfigSchema.parse({
        ...DEFAULT_SMART_FORM_CONFIG,
        title: "  Quote Form  ",
      }),
    );
    expect(normalizeSmartFormProps({ steps: [{ id: "bad", title: "x", fields: [] }] })).toEqual(
      DEFAULT_SMART_FORM_CONFIG,
    );
  });
});
