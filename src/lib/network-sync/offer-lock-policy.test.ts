import { describe, expect, it } from "vitest";
import { hasZeroOfferCircuitTrip, parseOfferLockedFields, resolveSyncedOfferFields } from "./offer-lock-policy";

describe("offer-lock-policy SSOT (#1871 Phase 2)", () => {
  it("merges sync_locked_fields JSON and status_source='manual' symmetrically", () => {
    const merged = parseOfferLockedFields('["url","payout"]', "manual");
    expect([...merged].sort()).toEqual(["payout", "status", "url"]);

    expect([...parseOfferLockedFields(null, "manual")]).toEqual(["status"]);
    expect([...parseOfferLockedFields("not-json", "manual")]).toEqual(["status"]);
    expect(parseOfferLockedFields(null, "synced").size).toBe(0);
  });

  it("preserves locked fields and skips redundant writes when only locked fields differ", () => {
    const existing = { url: "https://old.example/1", status: "paused", payout: 5, currency: "USD" };
    const incoming = { url: "https://new.example/1", status: "active", payout: 8, currency: "USD" };

    const allLocked = resolveSyncedOfferFields(existing, incoming, new Set(["url", "status", "payout"]));
    expect(allLocked).toMatchObject({
      url: "https://old.example/1",
      status: "paused",
      payout: 5,
      currency: "USD",
      statusLocked: true,
      hasLockedFieldPreserved: true,
      hasWriteChanges: false,
    });

    const partialLocked = resolveSyncedOfferFields(existing, incoming, new Set(["status"]));
    expect(partialLocked).toMatchObject({
      url: "https://new.example/1",
      status: "paused",
      payout: 8,
      currency: "USD",
      statusLocked: true,
      hasLockedFieldPreserved: true,
      hasWriteChanges: true,
    });
  });

  it("triggers zero-offer circuit breaker only when upstream returns 0 and active offers exist", () => {
    expect(hasZeroOfferCircuitTrip(0, true)).toBe(true);
    expect(hasZeroOfferCircuitTrip(0, false)).toBe(false);
    expect(hasZeroOfferCircuitTrip(1, true)).toBe(false);
  });
});
