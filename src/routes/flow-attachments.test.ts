import { beforeEach, describe, expect, it, vi } from "vitest";

import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("shared Flow attachment API", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let put: ReturnType<typeof vi.fn>;
  let remove: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    DB = await createTestD1();
    put = vi.fn(async () => undefined);
    remove = vi.fn(async () => undefined);
    DB.raw.exec(
      `INSERT INTO campaigns(id,name,state) VALUES(1,'One','inactive'),(2,'Two','inactive');
       INSERT INTO flows(id,campaign_id,name) VALUES(10,NULL,'Shared'),(11,NULL,'Other');`,
    );
  });

  const env = () => ({
    DB,
    DOMAIN_CONFIG_CACHE: {
      get: vi.fn(async (key) => (key === "livecfg:v1:version" ? "current" : null)),
      put,
      delete: remove,
    } as unknown as KVNamespace,
  });
  const call = (method: string, path: string, body?: unknown) =>
    adminRequest(
      path,
      { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) },
      env(),
    );

  it("attaches, lists, updates and detaches a shared flow", async () => {
    const attached = await call("POST", "/api/admin/flows/10/attach", { campaign_ids: ["1", "2"] });
    expect(attached.status).toBe(201);
    expect(await attached.json()).toEqual({ ok: true, attached: 2, skipped: 0 });
    expect(put.mock.calls.map(([key]) => key).sort()).toEqual([
      "flows:1",
      "flows:2",
      "livecfg:v1:epoch:1",
      "livecfg:v1:epoch:2",
    ]);
    const epochByCampaign = new Map(
      put.mock.calls
        .filter(([key]) => String(key).startsWith("livecfg:v1:epoch:"))
        .map(([key, value]) => [String(key).slice("livecfg:v1:epoch:".length), value]),
    );
    expect([...epochByCampaign.keys()].sort()).toEqual(["1", "2"]);
    expect([...epochByCampaign.values()].every((value) => typeof value === "string" && value.length > 0)).toBe(true);

    expect(await (await call("GET", "/api/admin/flows/10/attach")).json()).toEqual({
      ok: true,
      campaigns: ["1", "2"],
    });
    put.mockClear();
    expect((await call("PATCH", "/api/admin/flows/10/attach/2", { weight: 25, is_default: 1 })).status).toBe(200);
    expect(
      DB.raw.prepare("SELECT weight,is_default FROM campaign_flows WHERE flow_id=10 AND campaign_id='2'").get(),
    ).toEqual({
      weight: 25,
      is_default: 1,
    });
    expect(put.mock.calls.map(([key]) => key).sort()).toEqual(["flows:2", "livecfg:v1:epoch:2"]);
    const patchedEpoch = put.mock.calls.find(([key]) => key === "livecfg:v1:epoch:2")?.[1];
    const initialCampaign2Epoch = epochByCampaign.get("2");
    expect(typeof patchedEpoch).toBe("string");
    expect(patchedEpoch).not.toBe("");
    expect(patchedEpoch).not.toBe(initialCampaign2Epoch);

    put.mockClear();
    remove.mockClear();
    expect((await call("DELETE", "/api/admin/flows/10/attach/2")).status).toBe(200);
    expect(put.mock.calls.map(([key]) => key)).toEqual(["livecfg:v1:epoch:2"]);
    const detachedEpoch = put.mock.calls[0]?.[1];
    expect(typeof detachedEpoch).toBe("string");
    expect(detachedEpoch).not.toBe("");
    expect(detachedEpoch).not.toBe(patchedEpoch);
    expect(remove.mock.calls).toEqual([["flows:2"], ["livecfg:v2:current:2"]]);
    expect(await (await call("GET", "/api/admin/flows/10/attach")).json()).toEqual({ ok: true, campaigns: ["1"] });
    expect((await call("DELETE", "/api/admin/flows/10/attach/2")).status).toBe(404);
  });

  it("rejects a second Default in the same Campaign", async () => {
    await call("POST", "/api/admin/flows/10/attach", { campaign_ids: ["1"] });
    await call("POST", "/api/admin/flows/11/attach", { campaign_ids: ["1"] });
    expect((await call("PATCH", "/api/admin/flows/10/attach/1", { is_default: 1 })).status).toBe(200);
    const conflict = await call("PATCH", "/api/admin/flows/11/attach/1", { is_default: 1 });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ status: 409, error: expect.stringContaining("default") });
  });

  it("validates ids and association fields", async () => {
    expect((await call("POST", "/api/admin/flows/10/attach", { campaign_ids: [] })).status).toBe(400);
    expect((await call("POST", "/api/admin/flows/bad/attach", { campaign_ids: ["1"] })).status).toBe(400);
    expect((await call("PATCH", "/api/admin/flows/10/attach/1", { weight: -1 })).status).toBe(400);
    expect((await call("PATCH", "/api/admin/flows/10/attach/1", { unknown: 1 })).status).toBe(400);
  });

  // A shared Flow's routing fields are edited through the Flow editor (`PUT /api/admin/flows/:id`),
  // which mirrors the change onto every association still holding the pre-edit value. The source
  // guard protecting the Campaigns that keep the Flow re-keyed its Flow-row CAS on the loop
  // Campaign's id instead of the Flow row's own. For any Campaign other than the mirror owner that
  // `EXISTS (... preserved.campaign_id IS ? ...)` can never be true, so a shared Flow was refused
  // with 409 and nothing was written — the central shared-Flow workflow was unusable.
  it("edits routing fields on a Flow shared by several Campaigns", async () => {
    DB.raw.exec("INSERT INTO offers(id,name,url) VALUES(1,'O1','https://offer.test')");
    DB.raw.exec("UPDATE flows SET offer_id='1',state='active' WHERE id=10");
    await call("POST", "/api/admin/flows/10/attach", { campaign_ids: ["1", "2"] });
    const before = DB.raw.prepare("SELECT schema_revision FROM flows WHERE id=10").get() as { schema_revision: string };

    const response = await call("PUT", "/api/admin/flows/10", {
      name: "Shared",
      campaign_id: "1",
      state: "active",
      weight: 50,
      schema_revision: before.schema_revision,
    });
    expect(response.status).toBe(200);

    expect(DB.raw.prepare("SELECT weight FROM flows WHERE id=10").get()).toEqual({ weight: 50 });
    // Both associations still holding the pre-edit weight follow the Flow row.
    expect(
      DB.raw.prepare("SELECT campaign_id,weight FROM campaign_flows WHERE flow_id=10 ORDER BY campaign_id").all(),
    ).toEqual([
      { campaign_id: "1", weight: 50 },
      { campaign_id: "2", weight: 50 },
    ]);
  });
});
