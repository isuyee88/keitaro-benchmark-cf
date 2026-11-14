import { describe, expect, it, vi } from "vitest";
import type { IndependentTargetChoice } from "./independent-runtime";

const modulePath = "./independent-visitor-binding";
const adapter = async () => (await import(modulePath)).independentVisitorBinding;
const context = {
  visitorKey: "a".repeat(64),
  generation: "policy-1",
  flowId: "flow-1",
  policy: "slo",
  ttlSeconds: 30,
  privacy: true,
  trackingCookies: true,
};
const choice: IndependentTargetChoice = {
  flowVersionId: "b".repeat(64),
  stage: "entry",
  selectionStage: "before",
  eligibleLandingIds: ["L1"],
  eligibleOfferIds: ["O1"],
  proposedLandingId: "L1",
  proposedOfferId: "O1",
};

describe("independent visitor bundle adapter", () => {
  it("preserves authorized paired rows and seed without forwarding extra target authority", async () => {
    const stub = { selectVisitorBundle: vi.fn().mockResolvedValue({ landingId: "L1", offerId: "O1" }) };
    const binding = (await adapter())(stub, context);
    const pairedRows = [
      { landingId: "L1", offerId: "O1", weight: 40 },
      { landingId: "L2", offerId: "O2", weight: 60 },
    ];
    await binding({ ...choice, pairedRows, rowSeed: 0.5, visitorKey: "forged", destination: "https://evil.example" });
    expect(stub.selectVisitorBundle.mock.calls[0][0]).toEqual({
      ...choice,
      pairedRows,
      rowSeed: 0.5,
      visitorKey: context.visitorKey,
      generation: context.generation,
      flowId: context.flowId,
      policy: context.policy,
      ttlSeconds: context.ttlSeconds,
    });
  });
  it("forwards only authenticated identity, policy and IDs and preserves the runtime's snapshot version", async () => {
    const stub = { selectVisitorBundle: vi.fn().mockResolvedValue({ landingId: "L1", offerId: "O1" }) };
    const binding = (await adapter())(stub, context);
    expect(await binding(choice)).toEqual({ landingId: "L1", offerId: "O1" });
    expect(stub.selectVisitorBundle).toHaveBeenCalledWith({
      visitorKey: context.visitorKey,
      generation: "policy-1",
      flowId: "flow-1",
      policy: "slo",
      ttlSeconds: 30,
      ...choice,
    });
  });

  it.each([{ privacy: false }, { trackingCookies: false }, { policy: "s" }, { policy: null }, { policy: "unknown" }])(
    "does not access affinity storage when authorization or target policy is absent: %j",
    async (over) => {
      const stub = { selectVisitorBundle: vi.fn() };
      expect((await adapter())(stub, { ...context, ...over })).toBeUndefined();
      expect(stub.selectVisitorBundle).not.toHaveBeenCalled();
    },
  );

  it("uses the existing default seconds TTL and lets storage failures stop runtime preparation", async () => {
    const stub = { selectVisitorBundle: vi.fn().mockRejectedValue(new Error("unavailable")) };
    const binding = (await adapter())(stub, { ...context, policy: "sl", ttlSeconds: null });
    await expect(binding(choice)).rejects.toThrow("unavailable");
    expect(stub.selectVisitorBundle.mock.calls[0][0]).toMatchObject({ ttlSeconds: 86400, policy: "sl" });
  });

  it("does not let additional runtime choice fields override trusted visitor authority", async () => {
    const stub = { selectVisitorBundle: vi.fn().mockResolvedValue({ landingId: "L1", offerId: "O1" }) };
    const binding = (await adapter())(stub, context);
    await binding({
      ...choice,
      visitorKey: "forged-browser",
      generation: "stale-policy",
      flowId: "other-flow",
      policy: "s",
      ttlSeconds: 31_536_000,
      destinationUrl: "https://outside.example/",
    });
    expect(stub.selectVisitorBundle.mock.calls[0][0]).toEqual({
      ...choice,
      visitorKey: context.visitorKey,
      generation: context.generation,
      flowId: context.flowId,
      policy: context.policy,
      ttlSeconds: context.ttlSeconds,
    });
  });
});
