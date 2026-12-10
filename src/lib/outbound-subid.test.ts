import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { decodeOutboundSubIdToUuid } from "./crockford-base32";
import { emitOutboundSubId } from "./outbound-subid";

const attr = {
  clickId: "019a3f2c-7d1e-7abc-8def-0123456789ab",
  campaignId: "12",
  offerId: "34",
  flowId: "5",
  landingId: "",
  sourceId: "fb-ads",
};

function envWith(
  ctx: { putAttribution: (record: unknown) => Promise<string> },
  mode?: string,
  clickIdFormat?: string,
): Env {
  return {
    CLICK_CONTEXT_DO: { idFromName: () => "shard", get: () => ({ putAttribution: ctx.putAttribution }) },
    ...(mode === undefined ? {} : { OUTBOUND_SUBID_MODE: mode }),
    ...(clickIdFormat === undefined ? {} : { CLICK_ID_FORMAT: clickIdFormat }),
  } as unknown as Env;
}

describe("emitOutboundSubId", () => {
  it("returns a 26-char subid and persists the attribution record", async () => {
    const put = vi.fn().mockResolvedValue("captured");
    const scheduled: Promise<unknown>[] = [];
    const value = await emitOutboundSubId(
      envWith({ putAttribution: put }),
      {
        clickId: "019a3f2c-7d1e-7abc-8def-0123456789ab",
        campaignId: "12",
        offerId: "34",
        flowId: "5",
        landingId: "",
        sourceId: "fb-ads",
      },
      "ct3-token",
      (task) => scheduled.push(task),
    );
    expect(value).toHaveLength(26);
    expect(decodeOutboundSubIdToUuid(value)).toBe("019a3f2c-7d1e-7abc-8def-0123456789ab");
    await Promise.all(scheduled);
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ offerId: "34", sourceId: "fb-ads" }));
  });

  it("returns the legacy token and skips the write when mode is ct3", async () => {
    const put = vi.fn();
    expect(await emitOutboundSubId(envWith({ putAttribution: put }, "ct3"), attr, "legacy", () => undefined)).toBe(
      "legacy",
    );
    expect(put).not.toHaveBeenCalled();
  });

  // #UnifiedClickId：CLICK_ID_FORMAT=unified 时出站 subid = clickId 原样（一套 ID），归因记录仍异步写。
  it("returns the unified click id unchanged and persists the attribution record", async () => {
    const unifiedId = "a1b2c3d4e5.nh0r8kqlt0123456789";
    const put = vi.fn().mockResolvedValue("captured");
    const scheduled: Promise<unknown>[] = [];
    const value = await emitOutboundSubId(
      envWith({ putAttribution: put }, undefined, "unified"),
      { ...attr, clickId: unifiedId },
      "ct3-token",
      (task) => scheduled.push(task),
    );
    expect(value).toBe(unifiedId);
    expect(value).toHaveLength(30);
    await Promise.all(scheduled);
    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({ clickId: unifiedId, offerId: "34", sourceId: "fb-ads" }),
    );
  });

  it("does not touch the DO in unified dry-run mode", async () => {
    const put = vi.fn();
    const unifiedId = "a1b2c3d4e5.nh0r8kqlt0123456789";
    const value = await emitOutboundSubId(
      envWith({ putAttribution: put }, undefined, "unified"),
      { ...attr, clickId: unifiedId },
      "ct3-token",
      () => undefined,
      true,
    );
    expect(value).toBe(unifiedId);
    expect(put).not.toHaveBeenCalled();
  });

  it("defers the attribution write so a slow shard never delays the response", async () => {
    const put = vi.fn(() => new Promise<string>((resolve) => setTimeout(() => resolve("captured"), 300)));
    const scheduled: Promise<unknown>[] = [];
    const started = performance.now();
    const value = await emitOutboundSubId(envWith({ putAttribution: put }), attr, "legacy", (task) =>
      scheduled.push(task),
    );
    expect(value).toHaveLength(26);
    expect(performance.now() - started).toBeLessThan(100);
    expect(scheduled).toHaveLength(1);
    await Promise.all(scheduled);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("still returns the short subid when the write fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const put = vi.fn().mockResolvedValue("capacity");
      const scheduled: Promise<unknown>[] = [];
      const value = await emitOutboundSubId(envWith({ putAttribution: put }), attr, "legacy", (task) =>
        scheduled.push(task),
      );
      await Promise.all(scheduled);
      expect(value).toHaveLength(26);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith({ event: "attribution_capture_failed", status: "capacity" });
    } finally {
      warn.mockRestore();
    }
  });

  it("defers shard lookup (idFromName/get) when OUTBOUND_ATTRIBUTION_MODE=defer (default)", async () => {
    const put = vi.fn().mockResolvedValue("captured");
    const slowIdFromName = vi.fn(() => {
      // Simulate slow synchronous or async lookup tracking: must not be called before emitOutboundSubId resolves in defer mode
      return "shard";
    });
    const get = vi.fn(() => ({ putAttribution: put }));
    const env = {
      CLICK_CONTEXT_DO: { idFromName: slowIdFromName, get },
      CLICK_ID_FORMAT: "unified",
    } as unknown as Env;
    const scheduled: Promise<unknown>[] = [];
    const subId = await emitOutboundSubId(env, attr, "legacy", (task) => scheduled.push(task));
    expect(subId).toBe(attr.clickId);
    // In defer mode, acquireClickAttributionStub is inside waitUntil, so idFromName/get have NOT run yet before await Promise.all(scheduled)
    expect(slowIdFromName).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    await Promise.all(scheduled);
    expect(slowIdFromName).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("acquires DO stub synchronously before returning when OUTBOUND_ATTRIBUTION_MODE=sync", async () => {
    const put = vi.fn().mockResolvedValue("captured");
    const idFromName = vi.fn(() => "shard");
    const get = vi.fn(() => ({ putAttribution: put }));
    const env = {
      CLICK_CONTEXT_DO: { idFromName, get },
      CLICK_ID_FORMAT: "unified",
      OUTBOUND_ATTRIBUTION_MODE: "sync",
    } as unknown as Env;
    const scheduled: Promise<unknown>[] = [];
    const subId = await emitOutboundSubId(env, attr, "legacy", (task) => scheduled.push(task));
    expect(subId).toBe(attr.clickId);
    expect(idFromName).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    await Promise.all(scheduled);
    expect(put).toHaveBeenCalledTimes(1);
  });
});
