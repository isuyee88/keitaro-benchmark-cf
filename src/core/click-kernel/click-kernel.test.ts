import { describe, expect, it } from "vitest";
import {
  CLICK_KERNEL_BUNDLE_VERSION,
  clickKernelBundleSchema,
  compileClickKernelBundle,
  evaluateClickKernel,
  compareShadowDecision,
  resolveClickKernelFlags,
  type ClickKernelBundle,
  type ClickKernelRuntimeFlags,
  type FlagshipProviderPort,
} from "./index";
import { normalizeClickInput, type NormalizedClickInput } from "../../lib/click-input";

function makeInput(opts: { country?: string; url?: string } = {}): NormalizedClickInput {
  return normalizeClickInput({
    url: new URL(opts.url ?? "https://p.isuyee.com/c/camp-1"),
    headers: new Headers({
      "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      "accept-language": "en-US,en;q=0.9",
    }),
    cf: opts.country !== undefined ? (opts.country ? { country: opts.country } : {}) : { country: "US" },
    ip: "203.0.113.10",
    now: Date.parse("2026-12-12T12:00:00.000Z"),
  });
}

function makeBundle(overrides: Partial<ClickKernelBundle> = {}): ClickKernelBundle {
  return clickKernelBundleSchema.parse({
    v: CLICK_KERNEL_BUNDLE_VERSION,
    campaignId: "camp-1",
    epoch: "ep-1",
    compiledAt: "2026-12-12T12:00:00.000Z",
    state: "active",
    flowRotation: "weighted",
    defaultOfferId: "offer-default",
    defaultSourceId: "src-1",
    offers: {
      "offer-default": {
        offerId: "offer-default",
        url: "https://merchant.example/default?subid={subid}",
        status: "active",
        redirectType: "302",
        capped: false,
      },
      "offer-us": {
        offerId: "offer-us",
        url: "https://merchant.example/us?subid={subid}",
        status: "active",
        redirectType: "302",
        capped: false,
      },
      "offer-eu": {
        offerId: "offer-eu",
        url: "https://merchant.example/eu?subid={subid}",
        status: "active",
        redirectType: "302",
        capped: false,
      },
    },
    flows: [
      {
        flowId: "flow-forced",
        isDefault: 2,
        state: "active",
        position: 0,
        weight: 100,
        filters: JSON.stringify({ version: 2, mode: "AND", rows: [{ type: "country", mode: "IS", values: ["DE"] }] }),
        offerId: "offer-eu",
        landingId: null,
        directUrl: null,
        actionType: null,
        actionPayload: null,
        collectClicks: true,
        rows: [],
      },
      {
        flowId: "flow-regular-us",
        isDefault: 0,
        state: "active",
        position: 1,
        weight: 100,
        filters: JSON.stringify({ version: 2, mode: "AND", rows: [{ type: "country", mode: "IS", values: ["US"] }] }),
        offerId: "offer-us",
        landingId: null,
        directUrl: null,
        actionType: null,
        actionPayload: null,
        collectClicks: true,
        rows: [],
      },
      {
        flowId: "flow-default",
        isDefault: 1,
        state: "active",
        position: 2,
        weight: 100,
        filters: null,
        offerId: "offer-default",
        landingId: null,
        directUrl: null,
        actionType: null,
        actionPayload: null,
        collectClicks: true,
        rows: [],
      },
    ],
    ...overrides,
  });
}

describe("Phase 3 Click Kernel (0-D1 compiled snapshot & shadow evaluation)", () => {
  it("evaluates Forced > Regular > Default precedence deterministically without I/O", () => {
    const bundle = makeBundle();

    const de = evaluateClickKernel(bundle, {
      clickId: "clk-de-1",
      input: makeInput({ country: "DE" }),
    });
    expect(de.outcome).toBe("offer");
    expect(de.flowId).toBe("flow-forced");
    expect(de.offerId).toBe("offer-eu");

    const us = evaluateClickKernel(bundle, {
      clickId: "clk-us-1",
      input: makeInput({ country: "US" }),
    });
    expect(us.outcome).toBe("offer");
    expect(us.flowId).toBe("flow-regular-us");
    expect(us.offerId).toBe("offer-us");

    const jp = evaluateClickKernel(bundle, {
      clickId: "clk-jp-1",
      input: makeInput({ country: "JP" }),
    });
    expect(jp.outcome).toBe("offer");
    expect(jp.flowId).toBe("flow-default");
    expect(jp.offerId).toBe("offer-default");
  });

  it("blocks inactive campaigns and emergency Flagship blockedOfferIds with fail-closed 404", () => {
    const inactive = evaluateClickKernel(makeBundle({ state: "inactive" }), {
      clickId: "clk-1",
      input: makeInput(),
    });
    expect(inactive.outcome).toBe("not_found");
    expect(inactive.reason).toBe("campaign_inactive");

    const blocked = evaluateClickKernel(makeBundle(), {
      clickId: "clk-2",
      input: makeInput({ country: "US" }),
      blockedOfferIds: new Set(["offer-us"]),
    });
    expect(blocked.outcome).toBe("not_found");
    expect(blocked.reason).toBe("offer_blocked");
  });

  it("honors three-valued filter semantics (IS_NOT does not invert unavailable)", () => {
    const bundle = makeBundle({
      flows: [
        {
          flowId: "flow-strict-not-us",
          isDefault: 0,
          state: "active",
          position: 0,
          weight: 100,
          filters: JSON.stringify({
            version: 2,
            mode: "AND",
            rows: [{ type: "country", mode: "IS_NOT", values: ["US"] }],
          }),
          offerId: "offer-eu",
          landingId: null,
          directUrl: null,
          actionType: null,
          actionPayload: null,
          collectClicks: true,
          rows: [],
        },
        {
          flowId: "flow-default",
          isDefault: 1,
          state: "active",
          position: 1,
          weight: 100,
          filters: null,
          offerId: "offer-default",
          landingId: null,
          directUrl: null,
          actionType: null,
          actionPayload: null,
          collectClicks: true,
          rows: [],
        },
      ],
    });

    const missingCountry = evaluateClickKernel(bundle, {
      clickId: "clk-missing",
      input: makeInput({ country: "" }),
    });
    expect(missingCountry.flowId).toBe("flow-default");
    expect(missingCountry.offerId).toBe("offer-default");
  });

  it("compiles from existing live-config shape and diffs shadow decisions accurately", () => {
    const compiled = compileClickKernelBundle({
      campaignId: "camp-9",
      epoch: "ep-9",
      state: "active",
      flowRotation: "sequential",
      defaultOfferId: "offer-a",
      defaultSourceId: "src-9",
      flows: [
        {
          flowId: "f-1",
          campaignId: "camp-9",
          offerId: "offer-a",
          landingId: null,
          isDefault: 0,
          state: "active",
          filters: null,
          weight: 100,
          position: 0,
        },
      ],
      offers: [
        {
          offerId: "offer-a",
          url: "https://merchant.example/a?subid={subid}",
          status: "active",
          redirectType: "302",
        },
      ],
      nowIso: "2026-12-12T12:00:00.000Z",
    });

    const shadow = evaluateClickKernel(compiled, { clickId: "clk-9", input: makeInput() });
    const matchDiff = compareShadowDecision(
      { outcome: "offer", flowId: "f-1", offerId: "offer-a", landingId: null, directUrl: null, actionType: null },
      shadow,
    );
    expect(matchDiff.matched).toBe(true);
    expect(matchDiff.mismatchedFields).toEqual([]);

    const mismatchDiff = compareShadowDecision(
      { outcome: "offer", flowId: "f-2", offerId: "offer-b", landingId: null, directUrl: null, actionType: null },
      shadow,
    );
    expect(mismatchDiff.matched).toBe(false);
    expect(mismatchDiff.mismatchedFields).toEqual(["flowId", "offerId"]);
  });

  it("resolves Flagship flags with single-flag evaluation and safe fallback to env defaults", async () => {
    const provider: FlagshipProviderPort = {
      async getJsonFlag<T extends object>(): Promise<{ found: true; value: T } | { found: false }> {
        return {
          found: true,
          value: {
            mode: "shadow",
            canaryCampaignIds: ["camp-1"],
            blockedOfferIds: ["offer-bad"],
          } as T,
        };
      },
    };

    const resolved = await resolveClickKernelFlags({
      provider,
      envFallback: { mode: "off", canaryCampaignIds: [], blockedOfferIds: [] },
      context: { campaignId: "camp-1", host: "p.isuyee.com", country: "US" },
    });
    expect(resolved.source).toBe("flagship");
    expect(resolved.flags.mode).toBe("shadow");
    expect(resolved.flags.canaryCampaignIds).toEqual(["camp-1"]);
    expect(resolved.flags.blockedOfferIds).toEqual(["offer-bad"]);

    const missingProvider: FlagshipProviderPort = {
      async getJsonFlag<T extends object>(): Promise<{ found: true; value: T } | { found: false }> {
        return { found: false }; // flag 缺失 → 诚实回退，绝不误标 flagship
      },
    };
    const missing = await resolveClickKernelFlags({
      provider: missingProvider,
      envFallback: { mode: "off", canaryCampaignIds: ["camp-env"], blockedOfferIds: [] },
      context: { campaignId: "camp-1", host: "p.isuyee.com", country: "US" },
    });
    expect(missing.source).toBe("fallback");
    expect(missing.flags.canaryCampaignIds).toEqual(["camp-env"]);

    const failingProvider: FlagshipProviderPort = {
      async getJsonFlag<T extends object>(): Promise<{ found: true; value: T } | { found: false }> {
        throw new Error("flagship unavailable");
      },
    };
    const fallback: ClickKernelRuntimeFlags = {
      mode: "off",
      canaryCampaignIds: ["camp-env"],
      blockedOfferIds: [],
    };
    const degraded = await resolveClickKernelFlags({
      provider: failingProvider,
      envFallback: fallback,
      context: { campaignId: "camp-1", host: "p.isuyee.com", country: "US" },
    });
    expect(degraded.source).toBe("fallback");
    expect(degraded.flags).toEqual(fallback);
  });
});
