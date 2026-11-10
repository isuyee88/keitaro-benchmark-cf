import { describe, expect, it } from "vitest";
import {
  flowModeUnavailable,
  inspectFlowSchema,
  resolveFlowTarget,
  validFlowDirectUrl,
} from "../../shared/flow-schema";

describe("shared Flow Schema contract", () => {
  it("derives modes from targets, independently of the legacy schema_type", () => {
    expect(inspectFlowSchema({})).toEqual({ mode: "landings", conflicts: false });
    expect(inspectFlowSchema({ directUrl: "https://target.test" }).mode).toBe("direct");
    expect(inspectFlowSchema({ actionType: "show_text" }).mode).toBe("action");
    expect(inspectFlowSchema({ directUrl: "https://target.test", offerId: "1", landingId: "2" }).conflicts).toBe(false);
  });

  it.each([
    { directUrl: "https://target.test", actionType: "show_text" },
    { directUrl: "https://target.test", rows: [{}] },
    { actionType: "show_text", rows: [{}] },
  ])("reports conflicting persisted targets without dropping them: %j", (input) => {
    expect(inspectFlowSchema(input).conflicts).toBe(true);
  });

  it.each([
    { landingOfferMode: "independent", rows: [{}] },
    { landingOfferMode: "independent", offerId: "1" },
    { landingOfferMode: "independent", landingId: "1" },
    { landingOfferMode: "independent", directUrl: "https://target.test" },
    { landingOfferMode: "independent", actionType: "do_nothing" },
    { landingOfferMode: "paired", landingPool: [{}] },
    { offerPool: [{}] },
  ])("rejects cross-mode targets: %j", (input) => {
    expect(inspectFlowSchema(input).conflicts).toBe(true);
  });

  it("allows independent draft pools without inventing legacy row correlations", () => {
    expect(inspectFlowSchema({ landingOfferMode: "independent", landingPool: [{}], offerPool: [{}] })).toEqual({
      mode: "landings",
      conflicts: false,
    });
  });

  it("recognizes both runtime modes and historical missing mode", () => {
    for (const mode of [undefined, "paired", "independent"]) expect(flowModeUnavailable(mode)).toBe(false);
    for (const mode of [null, "", "unknown", 0]) expect(flowModeUnavailable(mode)).toBe(true);
  });

  it("preserves legacy runtime priority: valid Direct, legal Action, then rows", () => {
    const input = { directUrl: "https://target.test/a", actionType: "show_text", rows: [{}] };
    expect(resolveFlowTarget(input, "https://tracker.test/c/token")).toEqual({
      mode: "direct",
      directUrl: input.directUrl,
    });
    expect(
      resolveFlowTarget({ ...input, directUrl: "https://tracker.test/loop" }, "https://tracker.test/c/token"),
    ).toEqual({ mode: "action", actionType: "show_text" });
    expect(
      resolveFlowTarget({ ...input, directUrl: "bad", actionType: "unknown" }, "https://tracker.test/c/token"),
    ).toEqual({ mode: "landings" });
  });

  it.each(["http://target.test", "https://", "https://user:password@target.test", "javascript:alert(1)"])(
    "rejects unsafe or malformed Direct targets %s",
    (url) => {
      expect(validFlowDirectUrl(url)).toBe(false);
    },
  );

  it("uses the actual request URL for loop prevention even without a Host header", () => {
    expect(validFlowDirectUrl("https://TRACKER.test/loop", "https://tracker.test/api/tracking-links")).toBe(false);
    expect(validFlowDirectUrl("https://tracker.test./loop", "https://tracker.test/api/tracking-links")).toBe(false);
    expect(validFlowDirectUrl("https://target.test/a?q=1#part", "https://tracker.test/c/t")).toBe(true);
  });
});
