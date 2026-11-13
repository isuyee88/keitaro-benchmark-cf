import { describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "./jwt";
import { createTestD1 } from "./testing/sqlite-d1";
import { defaultRuntimeSettings, putRuntimeSettings, runtimeSettingsKey } from "./runtime-settings";
import { repairRuntimeSnapshots } from "./runtime-snapshot-repair";
import type { Env } from "../types";

async function fixture() {
  const DB = await createTestD1();
  const values = new Map<string, string>();
  let unavailable = false;
  const put = vi.fn(async (key: string, value: string) => {
    if (unavailable) throw new Error("KV unavailable");
    values.set(key, value);
  });
  const kv = {
    get: async (key: string, type?: string) => {
      const value = values.get(key) ?? null;
      return type === "json" && value !== null ? JSON.parse(value) : value;
    },
    put,
    delete: async (key: string) => {
      if (unavailable) throw new Error("KV unavailable");
      values.delete(key);
    },
    list: async ({ prefix, limit, cursor }: { prefix: string; limit: number; cursor?: string }) => {
      const after = cursor?.replace(/^after:/, "") ?? "";
      const keys = [...values.keys()].filter((key) => key.startsWith(prefix) && key > after).sort();
      const page = keys.slice(0, limit);
      return {
        keys: page.map((name) => ({ name })),
        list_complete: keys.length <= limit,
        cursor: page.length ? `after:${page[page.length - 1]}` : "",
      };
    },
  };
  const secret = "runtime-reconciliation-test-secret";
  const env = { DB, DOMAIN_CONFIG_CACHE: kv, ENVIRONMENT: "test", ADMIN_JWT_SECRET: secret } as unknown as Env;
  const { token } = await signJwt("admin", secret);
  const request = (method: string, path: string, body?: unknown) =>
    app.request(
      path,
      {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );
  return {
    DB,
    env,
    values,
    put,
    request,
    failKv: (fail: boolean) => {
      unavailable = fail;
    },
  };
}

describe("D1 runtime reconciliation after publication failures", () => {
  it("repairs current Offer name and Values after failed updates and clears old Values on the next repair", async () => {
    const f = await fixture();
    try {
      const initial = {
        name: "Original",
        url: "https://offer.example",
        values_json: JSON.stringify([{ name: "brand", value: "old" }]),
      };
      const create = await f.request("POST", "/api/admin/offers", initial);
      expect(create.status).toBe(201);
      const { row } = (await create.json()) as { row: { id: string } };
      const snapshot = () => JSON.parse(f.values.get(`offer:${row.id}`)!);
      expect(snapshot()).toMatchObject({ offerName: "Original", offerValues: { brand: "old" } });
      f.failKv(true);
      const updated = { ...initial, name: "Renamed", values_json: JSON.stringify([{ name: "Brand", value: "new" }]) };
      expect((await f.request("PUT", `/api/admin/offers/${row.id}`, updated)).status).toBe(200);
      expect(snapshot()).toMatchObject({ offerName: "Original", offerValues: { brand: "old" } });
      f.failKv(false);
      expect(await repairRuntimeSnapshots(f.env, { kind: "offers", cursor: "" })).toMatchObject({
        repaired: 1,
        failed: 0,
      });
      expect(snapshot()).toMatchObject({ offerName: "Renamed", offerValues: { Brand: "new" } });
      expect(snapshot().offerValues).not.toHaveProperty("brand");
      f.failKv(true);
      expect(
        (await f.request("PUT", `/api/admin/offers/${row.id}`, { ...updated, name: "Cleared", values_json: null }))
          .status,
      ).toBe(200);
      f.failKv(false);
      expect(await repairRuntimeSnapshots(f.env, { kind: "offers", cursor: "" })).toMatchObject({
        repaired: 1,
        failed: 0,
      });
      expect(snapshot()).toMatchObject({ offerName: "Cleared", offerValues: {} });
      expect(await repairRuntimeSnapshots(f.env, { kind: "offers", cursor: "" })).toMatchObject({
        repaired: 0,
        failed: 0,
      });
    } finally {
      f.DB.close();
    }
  });
  it("repairs Network parameter changes and pause after immediate Offer publication fails", async () => {
    const f = await fixture();
    try {
      const initial = { name: "Affiliate", offer_parameters: JSON.stringify([{ name: "old", value: "{click_id}" }]) };
      const network = ((await (await f.request("POST", "/api/admin/networks", initial)).json()) as any).row;
      const offer = (
        (await (
          await f.request("POST", "/api/admin/offers", {
            name: "Offer",
            url: "https://offer.example",
            network_id: network.id,
          })
        ).json()) as any
      ).row;
      const snapshot = () => JSON.parse(f.values.get(`offer:${offer.id}`)!);
      const updated = { ...initial, offer_parameters: JSON.stringify([{ name: "new", value: "{click_id}" }]) };
      f.failKv(true);
      expect((await f.request("PUT", `/api/admin/networks/${network.id}`, updated)).status).toBe(200);
      expect(snapshot().networkOfferParameters).toEqual([{ name: "old", value: "{click_id}" }]);
      f.failKv(false);
      expect(await repairRuntimeSnapshots(f.env, { kind: "offers" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(snapshot().networkOfferParameters).toEqual([{ name: "new", value: "{click_id}" }]);
      f.failKv(true);
      expect(
        (await f.request("PUT", `/api/admin/networks/${network.id}`, { ...updated, status: "paused" })).status,
      ).toBe(200);
      f.failKv(false);
      expect(await repairRuntimeSnapshots(f.env, { kind: "offers", cursor: "" })).toMatchObject({
        repaired: 1,
        failed: 0,
      });
      expect(snapshot().networkOfferParameters).toEqual([]);
    } finally {
      f.DB.close();
    }
  });

  it.each([
    {
      kind: "offers",
      scan: "published_offers" as const,
      prefix: "offer",
      body: { name: "offer", url: "https://orphan.example" },
    },
    {
      kind: "landings",
      scan: "published_landings" as const,
      prefix: "landing",
      body: { name: "landing", html: "<p>Gone</p>" },
    },
    { kind: "sources", scan: "published_sources" as const, prefix: "source", body: { name: "source" } },
    { kind: "campaigns", scan: "campaign_tombstones" as const, prefix: "campaign", body: { name: "campaign" } },
  ])(
    "repairs $kind orphaned snapshots after archive and hard-delete publication both fail",
    async ({ kind, scan, prefix, body }) => {
      const f = await fixture();
      try {
        const created = await f.request("POST", `/api/admin/${kind}`, body);
        expect(created.status).toBe(201);
        const { row } = (await created.json()) as { row: { id: string } };
        const key = `${prefix}:${row.id}`;
        const active = f.values.get(key);
        f.failKv(true);
        expect((await f.request("DELETE", `/api/admin/${kind}/${row.id}`)).status).toBe(200);
        expect((await f.request("DELETE", `/api/admin/archive/${kind}/${row.id}`)).status).toBe(200);
        expect(f.values.get(key)).toBe(active);
        f.failKv(false);
        expect(await repairRuntimeSnapshots(f.env, { kind: scan })).toMatchObject({ repaired: 1, failed: 0 });
        if (kind === "campaigns") expect(JSON.parse(f.values.get(key)!).state).toBe("archived");
        else if (kind === "sources") expect(JSON.parse(f.values.get(key)!).status).toBe("archived");
        else expect(f.values.has(key)).toBe(false);
      } finally {
        f.DB.close();
      }
    },
  );
  it("recovers a privacy disable saved while every KV write fails, then leaves matching snapshots alone", async () => {
    const f = await fixture();
    try {
      await putRuntimeSettings(f.env, defaultRuntimeSettings());
      f.failKv(true);
      expect((await f.request("PUT", "/api/admin/settings/privacy", { allowCollectingData: false })).status).toBe(200);
      expect(JSON.parse(f.values.get(runtimeSettingsKey(f.env))!).privacy.allowCollectingData).toBe(true);
      f.failKv(false);
      expect(await repairRuntimeSnapshots(f.env, { kind: "settings" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(f.values.get(runtimeSettingsKey(f.env))!).privacy.allowCollectingData).toBe(false);
      f.put.mockClear();
      expect(await repairRuntimeSnapshots(f.env, { kind: "settings" })).toMatchObject({ repaired: 0, failed: 0 });
      expect(f.put.mock.calls.some(([key]) => key === runtimeSettingsKey(f.env))).toBe(false);
    } finally {
      f.DB.close();
    }
  });

  it.each([
    { kind: "campaigns" as const, prefix: "campaign", body: { name: "campaign" } },
    { kind: "offers" as const, prefix: "offer", body: { name: "offer", url: "https://offer.example" } },
    { kind: "sources" as const, prefix: "source", body: { name: "source" } },
    { kind: "landings" as const, prefix: "landing", body: { name: "landing", html: "<p>Landing</p>" } },
  ])(
    "reconciles $kind archive and restore even when publication and dirty writes are unavailable",
    async ({ kind, prefix, body }) => {
      const f = await fixture();
      try {
        const create = await f.request("POST", `/api/admin/${kind}`, body);
        expect(create.status).toBe(201);
        const { row } = (await create.json()) as { row: { id: string } };
        const key = `${prefix}:${row.id}`;
        const active = f.values.get(key);
        expect(active).toBeDefined();
        f.failKv(true);
        expect((await f.request("DELETE", `/api/admin/${kind}/${row.id}`)).status).toBe(200);
        expect(f.values.get(key)).toBe(active);
        f.failKv(false);
        expect(await repairRuntimeSnapshots(f.env, { kind })).toMatchObject({ repaired: 1, failed: 0 });
        if (kind === "campaigns") expect(JSON.parse(f.values.get(key)!).state).toBe("archived");
        else if (kind === "sources") expect(JSON.parse(f.values.get(key)!).status).toBe("archived");
        else expect(f.values.has(key)).toBe(false);
        f.failKv(true);
        expect((await f.request("POST", `/api/admin/archive/${kind}/${row.id}/restore`)).status).toBe(200);
        f.failKv(false);
        expect(await repairRuntimeSnapshots(f.env, { kind })).toMatchObject({ repaired: 1, failed: 0 });
        expect(f.values.get(key)).toBe(active);
        f.put.mockClear();
        expect(await repairRuntimeSnapshots(f.env, { kind })).toMatchObject({ repaired: 0, failed: 0 });
        expect(f.put.mock.calls.some(([written]) => written === key)).toBe(false);
      } finally {
        f.DB.close();
      }
    },
  );
});
