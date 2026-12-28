import { describe, expect, it } from "vitest";
import { evaluateClientBotSignals, mintCtaBeaconToken, verifyCtaBeaconToken } from "./cta-beacon-token";

const ENV = {
  CLICK_TOKEN_SECRET: "cta-secret-current-123456",
  CLICK_TOKEN_SECRET_PREVIOUS: "cta-secret-prev-654321",
};

describe("src/lib/cta-beacon-token", () => {
  it("mints and verifies signed CTA beacon tokens with secret rotation and rejects tampering/mismatch", async () => {
    const token = await mintCtaBeaconToken(ENV, {
      clickId: "a1b2c3d4e5.m1abc2def3xyz987654",
      campaignId: "59",
      landingId: "42",
      offerId: "77",
      fromC: false,
      nowSec: 1_700_000_000,
    });
    expect(token).toBeTruthy();

    const ok = await verifyCtaBeaconToken(ENV, token!, "a1b2c3d4e5.m1abc2def3xyz987654", 1_700_000_060);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.payload).toMatchObject({
        clk: "a1b2c3d4e5.m1abc2def3xyz987654",
        cid: "59",
        lid: "42",
        oid: "77",
        fromC: false,
      });
    }

    // Mismatched clickId must be rejected
    expect((await verifyCtaBeaconToken(ENV, token!, "other.clickid", 1_700_000_060)).ok).toBe(false);
    // Expired token must be rejected
    expect((await verifyCtaBeaconToken(ENV, token!, "a1b2c3d4e5.m1abc2def3xyz987654", 1_700_005_000)).ok).toBe(false);
    // Tampered signature must be rejected
    expect((await verifyCtaBeaconToken(ENV, `${token}x`, "a1b2c3d4e5.m1abc2def3xyz987654", 1_700_000_060)).ok).toBe(
      false,
    );

    // Rotation: signed with previous secret still verifies
    const prev = await mintCtaBeaconToken(
      { CLICK_TOKEN_SECRET: ENV.CLICK_TOKEN_SECRET_PREVIOUS },
      { clickId: "a1b2c3d4e5.m1abc2def3xyz987654", landingId: "42", nowSec: 1_700_000_000 },
    );
    expect((await verifyCtaBeaconToken(ENV, prev!, "a1b2c3d4e5.m1abc2def3xyz987654", 1_700_000_010)).ok).toBe(true);
  });

  it("scores mark-only client bot signals cleanly without blocking", () => {
    const human = evaluateClientBotSignals(
      {
        wd: false,
        hl: false,
        tz: "America/New_York",
        vp: "1440x900",
        dwellMs: 4200,
        scrollPct: 45,
        hasPointer: true,
        fastClick: false,
      },
      "America/New_York",
    );
    expect(human.flags).toEqual([]);
    expect(human.score).toBe(0);

    const bot = evaluateClientBotSignals(
      { wd: true, hl: true, tz: "UTC", vp: "0x0", dwellMs: 40, scrollPct: 0, hasPointer: false, fastClick: true },
      "America/New_York",
    );
    expect(bot.flags).toContain("webdriver");
    expect(bot.flags).toContain("headless");
    expect(bot.flags).toContain("fast_click");
    expect(bot.flags).toContain("no_pointer");
    expect(bot.flags).toContain("tz_mismatch");
    expect(bot.score).toBeGreaterThanOrEqual(80);
  });
});
