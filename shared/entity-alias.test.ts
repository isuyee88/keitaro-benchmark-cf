import { describe, expect, it } from "vitest";
import {
  applyCampaignAliasToUrl,
  buildCampaignEntryUrl,
  buildLandingAccessUrl,
  normalizeEntityAlias,
} from "./entity-alias";

describe("shared/entity-alias", () => {
  it("normalizes valid aliases and rejects invalid characters or blank strings", () => {
    expect(normalizeEntityAlias("  roborock-us_2026.a  ")).toBe("roborock-us_2026.a");
    expect(normalizeEntityAlias("")).toBe("");
    expect(normalizeEntityAlias("bad/slash")).toBe("");
    expect(normalizeEntityAlias("bad space")).toBe("");
  });

  it("prioritizes Campaign alias over numeric ID in buildCampaignEntryUrl", () => {
    expect(
      buildCampaignEntryUrl({
        origin: "https://p.isuyee.com",
        campaignId: "83",
        alias: "roborock-us",
      }),
    ).toBe("https://p.isuyee.com/c/roborock-us");

    expect(
      buildCampaignEntryUrl({
        origin: "https://p.isuyee.com",
        campaignId: "83",
        alias: "",
        boundHost: "go.brand.com",
      }),
    ).toBe("https://go.brand.com/c/83");
  });

  it("rewrites plain /c/<id> URLs to /c/<alias> while preserving query params and signed ct3 tokens", () => {
    expect(applyCampaignAliasToUrl("https://p.isuyee.com/c/83?sub_id_1={site}", "roborock-us", "go.brand.com")).toBe(
      "https://go.brand.com/c/roborock-us?sub_id_1={site}",
    );
    expect(applyCampaignAliasToUrl("https://p.isuyee.com/c/ct3.signedToken123?a=1", "roborock-us")).toBe(
      "https://p.isuyee.com/c/ct3.signedToken123?a=1",
    );
  });

  it("builds Landing access URL with alias priority and safe fallback when domain host is unresolved", () => {
    expect(
      buildLandingAccessUrl({
        origin: "https://p.isuyee.com",
        landingId: "37",
        alias: "roborock-review",
        boundHost: "go.brand.com",
      }),
    ).toBe("https://go.brand.com/roborock-review");

    // When boundHost is not yet resolved, MUST use /lp/<alias> instead of broken https://p.isuyee.com/<alias>
    expect(
      buildLandingAccessUrl({
        origin: "https://p.isuyee.com",
        landingId: "37",
        alias: "roborock-review",
        boundHost: "",
      }),
    ).toBe("https://p.isuyee.com/lp/roborock-review");

    expect(
      buildLandingAccessUrl({
        origin: "https://p.isuyee.com",
        landingId: "37",
        alias: "",
      }),
    ).toBe("https://p.isuyee.com/lp/site/37");
  });
});
