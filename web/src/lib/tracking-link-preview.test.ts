import { describe, expect, it } from "vitest";
import { trackingOutboundPreview } from "./tracking-link-preview";

describe("tracking link outbound parameter preview", () => {
  it("uses a per-click signed credential rather than the public entry path", () => {
    const params = new URLSearchParams(trackingOutboundPreview({}));
    expect([...params]).toEqual([["subid", "{clickToken}"]]);
  });

  it("previews only enabled runtime parameters without a fabricated query flag", () => {
    const params = new URLSearchParams(
      trackingOutboundPreview({ send_se_referrer: 1, use_title_as_keyword: 1, send_query_params: 1 }),
    );
    expect([...params]).toEqual([
      ["subid", "{clickToken}"],
      ["se_referrer", "{referrer}"],
      ["keyword", "{keyword}"],
    ]);
    expect(params.has("token")).toBe(false);
    expect(params.has("q_params")).toBe(false);
  });

  it("does not treat disabled form values as enabled", () => {
    const params = new URLSearchParams(
      trackingOutboundPreview({ send_se_referrer: 0, use_title_as_keyword: 0, send_query_params: 0 }),
    );
    expect([...params]).toEqual([["subid", "{clickToken}"]]);
  });
});
