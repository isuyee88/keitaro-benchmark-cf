import { afterEach, describe, expect, it, vi } from "vitest";
import { pairedRows, pairedVisitorBinding, pickPairedRow } from "./paired-visitor-binding";
import { toFlowConfig } from "./flow-config";
import type { VisitorBundleBindingRequest } from "./visitor-binding";

const flow = toFlowConfig({ id: "F", campaign_id: "C", offer_id: "O", landing_id: "L" });
const context = {
  visitorKey: "a".repeat(64),
  generation: "epoch-1",
  flowId: "F",
  policy: "slo",
  ttlSeconds: 10,
  privacy: true,
  trackingCookies: true,
};
afterEach(() => vi.restoreAllMocks());

describe("paired target visitor adapter", () => {
  it("preserves positive complete pairs and resolves legacy fallbacks without inventing combinations", () => {
    expect(
      pairedRows(
        {
          ...flow,
          rows: [
            { landingId: null, offerId: "O2", weight: 3, position: 0 },
            { landingId: "L2", offerId: null, weight: 1, position: 1 },
            { landingId: "unused", offerId: "unused", weight: 0, position: 2 },
          ],
        },
        "token",
      ),
    ).toEqual([
      { landingId: "L", offerId: "O2", weight: 3 },
      { landingId: "L2", offerId: "O", weight: 1 },
    ]);
    expect(pairedRows({ ...flow, offerId: null, landingId: null }, "token")).toEqual([
      { landingId: "", offerId: "token", weight: 1 },
    ]);
  });

  it("weights complete rows consistently and wraps the stable seed", () => {
    const rows = [
      { landingId: "L1", offerId: "O1", weight: 3 },
      { landingId: "L2", offerId: "O2", weight: 1 },
    ];
    expect([0, 1, 2, 3, 4].map((seed) => pickPairedRow(rows, seed).offerId)).toEqual(["O1", "O1", "O1", "O2", "O1"]);
    expect(() => pickPairedRow([{ landingId: "L1", offerId: "O1", weight: 0 }], 0)).toThrow(
      "No eligible paired targets",
    );
  });

  it.each([{ privacy: false }, { trackingCookies: false }, { policy: "s" }, { policy: "unknown" }])(
    "leaves binding disabled under %j",
    async (disabled) => {
      const stub = { selectVisitorBundle: vi.fn() };
      expect(await pairedVisitorBinding(stub, { ...context, ...disabled }, flow, "", 0)).toMatchObject({
        landingId: "L",
        offerId: "O",
      });
      expect(stub.selectVisitorBundle).not.toHaveBeenCalled();
    },
  );

  it("sends only original pairs with a content version, stable seed and normalized TTL", async () => {
    const stub = {
      selectVisitorBundle: vi.fn<
        (input: VisitorBundleBindingRequest) => Promise<{ landingId: string; offerId: string }>
      >(async () => ({ landingId: "L", offerId: "O" })),
    };
    await pairedVisitorBinding(stub, { ...context, policy: "sl", ttlSeconds: null }, flow, "", 3);
    expect(stub.selectVisitorBundle.mock.calls[0][0]).toMatchObject({
      visitorKey: context.visitorKey,
      generation: "epoch-1",
      flowId: "F",
      flowVersionId: expect.stringMatching(/^[a-f0-9]{64}$/),
      stage: "entry",
      selectionStage: "before",
      policy: "sl",
      ttlSeconds: 86400,
      pairedRows: [{ landingId: "L", offerId: "O", weight: 1 }],
      rowSeed: 3,
    });
  });

  it("versions effective fallback targets and schema/runtime revisions but not unrelated names", async () => {
    const stub = {
      selectVisitorBundle: vi.fn<
        (input: VisitorBundleBindingRequest) => Promise<{ landingId: string; offerId: string }>
      >(async () => ({ landingId: "L", offerId: "O" })),
    };
    const unbound = { ...flow, offerId: null };
    for (const [target, token] of [
      [unbound, "O1"],
      [unbound, "O1"],
      [unbound, "O2"],
      [{ ...unbound, schemaRevision: "new" }, "O1"],
      [{ ...unbound, runtimeRevision: "new" }, "O1"],
    ] as const)
      await pairedVisitorBinding(stub, context, target, token, 0);
    const versions = stub.selectVisitorBundle.mock.calls.map(([request]) => request.flowVersionId);
    expect(versions[0]).toBe(versions[1]);
    expect(new Set(versions).size).toBe(4);
  });
});
