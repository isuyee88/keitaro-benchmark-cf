import { describe, expect, it } from "vitest";
import {
  isAllowedOutboundPostbackDestination,
  isAllowedOutboundPostbackUrlTemplate,
  sanitizeLoggedUrl,
} from "./outbound-url";

describe("outbound postback URL policies", () => {
  it("keeps the 2048-character template limit separate from the expanded destination", () => {
    const origin = "https://partner.example/";
    const template = origin + "x".repeat(2048 - origin.length);
    const destination = `${template}?token=${"a".repeat(200)}`;

    expect(isAllowedOutboundPostbackUrlTemplate(template)).toBe(true);
    expect(isAllowedOutboundPostbackUrlTemplate(template + "x")).toBe(false);
    expect(isAllowedOutboundPostbackDestination(destination)).toBe(true);
  });

  it.each([
    "https://{click_id}.example/postback",
    "http://127.0.0.1/postback",
    "http://[::ffff:127.0.0.1]/postback",
    "https://partner.example:8443/postback",
    "https://user:secret@partner.example/postback",
    "https://service.internal/postback",
  ])("retains destination restrictions even on a long URL: %s", (destination) => {
    expect(isAllowedOutboundPostbackDestination(`${destination}?token=${"a".repeat(2200)}`)).toBe(false);
  });

  it.each(["https://8.8.8.8:443/postback", "http://[2606:4700:4700::1111]:80/postback"])(
    "allows a public IP destination on its standard port: %s",
    (destination) => {
      expect(isAllowedOutboundPostbackDestination(destination)).toBe(true);
    },
  );

  it("allows path and query placeholders without allowing a placeholder to choose the host", () => {
    expect(isAllowedOutboundPostbackUrlTemplate("https://partner.example/{click_id}?status={status}")).toBe(true);
    expect(isAllowedOutboundPostbackUrlTemplate("https://{click_id}.example/postback")).toBe(false);
  });

  it("keeps full path/query including traffic-source token while masking credentials and secret values", () => {
    expect(
      sanitizeLoggedUrl(
        "https://user:password@partner.example/cb/click-1?tid=conv-2&payout=12.5&token=click-token&key=postback-secret",
      ),
    ).toBe("https://partner.example/cb/click-1?tid=conv-2&payout=12.5&token=click-token&key=***");
    expect(sanitizeLoggedUrl("not-a-url")).toBe("[invalid-url]");
    expect(sanitizeLoggedUrl("javascript:alert(1)")).toBe("[invalid-url]");
  });
});
