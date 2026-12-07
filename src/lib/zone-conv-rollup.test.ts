import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { readZoneOptimizerInputs, upsertZoneConvHourly } from "./zone-conv-rollup";

const SECRET = "test-admin-secret-0123456789abcdef";

describe("zone_conv_hourly materialization (#986)", () => {
  let DB: any;

  beforeEach(async () => {
    DB = await createTestD1();
  });

  afterEach(() => DB.close());

  it("idempotently upserts hourly zone×conv metrics and feeds optimizer proposals", async () => {
    const hour = new Date().toISOString().slice(0, 13) + ":00:00.000Z";
    await upsertZoneConvHourly(DB, [
      {
        hourUtc: hour,
        campaignId: "64",
        sourceId: "2",
        zoneId: "z-loss",
        clicks: 120,
        conversions: 0,
        spend: 15,
        revenue: 0,
      },
      {
        hourUtc: hour,
        campaignId: "64",
        sourceId: "2",
        zoneId: "z-win",
        clicks: 80,
        conversions: 5,
        spend: 10,
        revenue: 25,
      },
    ]);
    // Re-upsert same hour overwrites cleanly without doubling
    await upsertZoneConvHourly(DB, [
      {
        hourUtc: hour,
        campaignId: "64",
        sourceId: "2",
        zoneId: "z-loss",
        clicks: 125,
        conversions: 0,
        spend: 16,
        revenue: 0,
      },
    ]);

    const inputs = await readZoneOptimizerInputs(DB, { sinceHourUtc: "2020-01-01T00:00:00.000Z", defaultPayout: 5 });
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toMatchObject({ campaignId: "64", targetId: "z-loss", clicks: 125, spend: 16 });

    const { token } = await signJwt("admin", SECRET);
    const res = await app.request(
      "/api/admin/proposals/evaluate-zones",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ hours: 24, campaignId: "64", defaultPayout: 5, persist: false }),
      },
      { DB, ADMIN_JWT_SECRET: SECRET } as any,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scannedZones: number; proposals: Array<{ targetId: string; action: string }> };
    expect(body.scannedZones).toBe(2);
    expect(body.proposals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetId: "z-loss", action: "blacklist" }),
        expect.objectContaining({ targetId: "z-win", action: "scale_up" }),
      ]),
    );
  });
});
