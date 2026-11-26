import { beforeEach, describe, expect, it, vi } from "vitest";

import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("shared Flow attachment API", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let put: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    DB = await createTestD1();
    put = vi.fn(async () => undefined);
    DB.raw.exec(
      `INSERT INTO campaigns(id,name) VALUES(1,'One'),(2,'Two');
       INSERT INTO flows(id,campaign_id,name) VALUES(10,NULL,'Shared'),(11,NULL,'Other');`,
    );
  });

  const env = () => ({
    DB,
    DOMAIN_CONFIG_CACHE: { get: vi.fn(), put, delete: vi.fn() } as unknown as KVNamespace,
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
    expect(put.mock.calls.map((callArgs) => callArgs[0]).sort()).toEqual(["flows:1", "flows:2"]);

    expect(await (await call("GET", "/api/admin/flows/10/attach")).json()).toEqual({
      ok: true,
      campaigns: ["1", "2"],
    });
    expect((await call("PATCH", "/api/admin/flows/10/attach/2", { weight: 25, is_default: 1 })).status).toBe(200);
    expect(
      DB.raw.prepare("SELECT weight,is_default FROM campaign_flows WHERE flow_id=10 AND campaign_id='2'").get(),
    ).toEqual({
      weight: 25,
      is_default: 1,
    });

    expect((await call("DELETE", "/api/admin/flows/10/attach/2")).status).toBe(200);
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
});
