import { describe, expect, it, vi } from "vitest";
import { offerConfigKey, removeOfferConfig, syncOfferConfig } from "./offer-config";

function makeKv(existing: Record<string, unknown> | null = null) {
  const get = vi.fn().mockResolvedValue(existing);
  const put = vi.fn().mockResolvedValue(undefined);
  const del = vi.fn().mockResolvedValue(undefined);
  return { kv: { get, put, delete: del } as unknown as KVNamespace, get, put, del };
}

describe("Offer click configuration", () => {
  it("publishes bounded Offer name and Values, clearing stale metadata on update", async () => {
    const { kv, put } = makeKv({ offerName: "Old", offerValues: { stale: "old" } });
    await syncOfferConfig(kv, {
      id: "offer",
      url: "https://offer.example/",
      name: "Current",
      values_json: JSON.stringify([
        { name: "Brand", value: "first" },
        { name: "Brand", value: "last" },
        { name: "brand", value: "lower" },
      ]),
    });
    expect(JSON.parse(put.mock.calls[0][1])).toMatchObject({
      offerName: "Current",
      offerValues: { Brand: "last", brand: "lower" },
    });
    expect(JSON.parse(put.mock.calls[0][1]).offerValues).not.toHaveProperty("stale");
    await syncOfferConfig(kv, { id: "offer", url: "https://offer.example/", name: "Renamed", values_json: null });
    expect(JSON.parse(put.mock.calls[1][1])).toMatchObject({ offerName: "Renamed", offerValues: {} });
  });

  it.each([
    ["invalid JSON", "not-json"],
    ["invalid shape", JSON.stringify({ bad: "shape" })],
    ["oversize JSON", "x".repeat(20001)],
    ["oversize value", JSON.stringify([{ name: "bad", value: "x".repeat(2049) }])],
  ])("does not publish malformed or unbounded Values: %s", async (_label, values_json) => {
    const { kv, put } = makeKv({ offerValues: { stale: "old" } });
    await syncOfferConfig(kv, { id: "offer", url: "https://offer.example/", name: "Current", values_json });
    expect(JSON.parse(put.mock.calls[0][1]).offerValues).toEqual({});
  });

  it.each(["301", "302", "meta", "js"])(
    "publishes %s and preserves existing alias and campaign",
    async (redirectType) => {
      const existing = Object.freeze({ alias: "alias", campaignId: "campaign", status: "paused", redirectType: "302" });
      const { kv, get, put } = makeKv(existing);
      const row = Object.freeze({
        id: "offer",
        url: "https://offer.example/",
        status: "active",
        redirect_type: redirectType,
      });
      await syncOfferConfig(kv, row);
      expect(get).toHaveBeenCalledWith(offerConfigKey("offer"), "json");
      expect(put).toHaveBeenCalledOnce();
      expect(put).toHaveBeenCalledWith("offer:offer", expect.any(String));
      expect(JSON.parse(put.mock.calls[0][1])).toEqual({
        alias: "alias",
        campaignId: "campaign",
        offerId: "offer",
        url: row.url,
        status: "active",
        redirectType,
        offerName: "",
        offerValues: {},
      });
      expect(existing.redirectType).toBe("302");
      expect(existing.status).toBe("paused");
    },
  );

  it.each([undefined, null, "307", 301])(
    "publishes 302 for missing or invalid stored redirect_type %j",
    async (redirectType) => {
      const { kv, put } = makeKv({ redirectType: "meta", status: "active" });
      await syncOfferConfig(kv, { id: "offer", url: "https://offer.example/", redirect_type: redirectType });
      expect(JSON.parse(put.mock.calls[0][1]).redirectType).toBe("302");
      expect(JSON.parse(put.mock.calls[0][1]).status).toBe("active");
    },
  );

  it("publishes a new config without requiring an old KV record", async () => {
    const { kv, put } = makeKv();
    await syncOfferConfig(kv, { id: "new", url: "https://offer.example/", redirect_type: "301" });
    expect(JSON.parse(put.mock.calls[0][1])).toEqual({
      offerId: "new",
      url: "https://offer.example/",
      redirectType: "301",
      offerName: "",
      offerValues: {},
    });
  });

  it("ignores missing KV and incomplete source rows", async () => {
    await syncOfferConfig(undefined, { id: "offer", url: "https://offer.example/" });
    const { kv, get, put } = makeKv();
    await syncOfferConfig(kv, { url: "https://offer.example/" });
    await syncOfferConfig(kv, { id: "offer" });
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("propagates a KV write error so the caller can record snapshot failure", async () => {
    const { kv, put } = makeKv();
    put.mockRejectedValueOnce(new Error("KV unavailable"));
    await expect(syncOfferConfig(kv, { id: "offer", url: "https://offer.example/" })).rejects.toThrow("KV unavailable");
  });

  it("removes exactly the offer key and ignores an unavailable binding", async () => {
    const { kv, del } = makeKv();
    await removeOfferConfig(kv, "offer");
    expect(del).toHaveBeenCalledWith("offer:offer");
    await removeOfferConfig(undefined, "offer");
  });
});
