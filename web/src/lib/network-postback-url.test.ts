import { describe, expect, it } from "vitest";
import { BUILTIN_NETWORK_TEMPLATES } from "../../../src/lib/builtin-templates";
import { buildNetworkPostbackUrl, getNetworkTemplateExtraMacros } from "./network-postback-url";

describe("buildNetworkPostbackUrl", () => {
  it("uses PartnerBoost double-bracket macros from the built-in template", () => {
    const pbTemplate = BUILTIN_NETWORK_TEMPLATES.find((t) => t.id === "partnerboost");
    expect(pbTemplate).toBeDefined();

    const result = buildNetworkPostbackUrl({
      origin: "https://p.isuyee.com",
      key: "pbk_live_123",
      aliases: { subid: ["subid"], tid: ["transaction_id"], status: ["status"], payout: ["payout"], date: ["date"] },
      template: pbTemplate,
      extra: ["sale_amount=[[sale_amount]]"],
    });

    expect(result.usesTemplateMacros).toBe(true);
    expect(result.templateName).toBe("PartnerBoost");
    expect(result.setupHint).toContain("PartnerBoost");
    expect(result.url).toBe(
      "https://p.isuyee.com/api/postback?key=pbk_live_123&subid=[[uid]]&transaction_id=[[order_id]]&status=[[status]]&payout=[[sale_comm]]&sale_amount=[[sale_amount]]",
    );
  });

  it("uses Impact native macros including currency and event", () => {
    const impactTemplate = BUILTIN_NETWORK_TEMPLATES.find((t) => t.id === "impact");
    expect(impactTemplate).toBeDefined();

    const result = buildNetworkPostbackUrl({
      origin: "https://p.isuyee.com",
      key: "pbk_impact",
      aliases: undefined,
      template: impactTemplate,
      extra: [],
    });

    expect(result.usesTemplateMacros).toBe(true);
    expect(result.url).toContain("subid={SubId1}");
    expect(result.url).toContain("payout={Payout}");
    expect(result.url).toContain("currency={Currency}");
    expect(result.url).toContain("event={EventTypeName}");
  });

  it("falls back to generic tracker tokens when no template is selected", () => {
    const result = buildNetworkPostbackUrl({
      origin: "https://p.isuyee.com",
      key: "<POSTBACK_KEY>",
      aliases: undefined,
      template: undefined,
      extra: [],
    });

    expect(result.usesTemplateMacros).toBe(false);
    expect(result.templateName).toBeNull();
    expect(result.setupHint).toBeNull();
    expect(result.url).toBe(
      "https://p.isuyee.com/api/postback?key=%3CPOSTBACK_KEY%3E&subid={click_id}&transaction_id={transaction_id}&status={status}&payout={payout}&date={date}",
    );
  });

  it("returns PartnerBoost-specific extra macro chips", () => {
    const chips = getNetworkTemplateExtraMacros("partnerboost");
    expect(chips.map((c) => c.token)).toContain("[[sale_amount]]");
    expect(chips.map((c) => c.token)).toContain("[[merchant_name]]");
    expect(getNetworkTemplateExtraMacros("unknown")).toEqual([]);
  });
});
