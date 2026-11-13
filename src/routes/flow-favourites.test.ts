import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("Flow favourites (#173)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  const del = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    vi.clearAllMocks();
    DB.raw.exec("INSERT INTO campaigns (id,name) VALUES (1,'Campaign'),(2,'Other')");
    DB.raw.exec(
      "INSERT INTO flows (id,campaign_id,name,schema_revision) VALUES (1,'1','First','revision-a'),(2,'1','Second','revision-b'),(3,'2','Other','revision-c')",
    );
  });
  afterEach(() => DB.close());
  const call = (method: string, path: string, body?: unknown) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { DB, DOMAIN_CONFIG_CACHE: { put, delete: del } },
    );
  const setFavourite = (id: string, value: boolean) =>
    call("PUT", `/api/admin/flows/${id}/favourite`, { is_favourite: value });

  it("persists an explicit star value and reads it back through the normal Flow detail", async () => {
    expect((await setFavourite("1", true)).status).toBe(200);
    expect(await (await call("GET", "/api/admin/flows/1")).json()).toMatchObject({
      row: { id: "1", is_favourite: 1, schema_revision: "revision-a" },
    });
    expect((await setFavourite("1", false)).status).toBe(200);
    expect(await (await call("GET", "/api/admin/flows/1")).json()).toMatchObject({ row: { is_favourite: 0 } });
  });

  it("is idempotent and preserves all runtime fields without publishing KV", async () => {
    const before = DB.raw.prepare("SELECT * FROM flows WHERE id = 1").get();
    for (const value of [true, true, false, false]) {
      expect((await setFavourite("1", value)).status).toBe(200);
      const after = DB.raw.prepare("SELECT * FROM flows WHERE id = 1").get();
      const { is_favourite: _beforeFavourite, ...runtimeBefore } = before;
      const { is_favourite: _afterFavourite, ...runtimeAfter } = after;
      expect(runtimeAfter).toEqual(runtimeBefore);
      expect(after.is_favourite).toBe(value ? 1 : 0);
    }
    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it("defaults existing and new Flow rows to unstarred and enforces the boolean storage constraint", async () => {
    expect(DB.raw.prepare("SELECT is_favourite FROM flows WHERE id = 1").get()).toEqual({ is_favourite: 0 });
    expect(() => DB.raw.exec("UPDATE flows SET is_favourite=2 WHERE id=1")).toThrow(/CHECK constraint/);
    expect((await setFavourite("1", true)).status).toBe(200);
    const created = await call("POST", "/api/admin/flows", {
      name: "Copy",
      campaign_id: "2",
      state: "inactive",
      is_favourite: 1,
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ row: { is_favourite: 0 } });
    expect(DB.raw.prepare("SELECT is_favourite FROM flows WHERE id = 1").get()).toEqual({ is_favourite: 1 });
  });

  it("preserves the saved star through a normal Flow edit", async () => {
    expect((await setFavourite("1", true)).status).toBe(200);
    const response = await call("PUT", "/api/admin/flows/1", { name: "Renamed", schema_revision: "revision-a" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      row: { name: "Renamed", is_favourite: 1, schema_revision: "revision-a" },
    });
  });

  it("excludes archived favourites from the filtered list and total", async () => {
    expect((await setFavourite("1", true)).status).toBe(200);
    DB.raw.exec("UPDATE flows SET archived_at='2026-11-10' WHERE id=1");
    expect(await (await call("GET", "/api/admin/flows?favourite=1")).json()).toMatchObject({ total: 0, rows: [] });
  });

  it("returns a safe error when D1 fails", async () => {
    const prepare = vi.spyOn(DB, "prepare").mockImplementationOnce(() => {
      throw new Error("D1 internal diagnostic: private SQL details");
    });
    const response = await setFavourite("1", true);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, status: 500, error: "Unable to save Flow favourite" });
    expect(put).not.toHaveBeenCalled();
    prepare.mockRestore();
  });

  it("filters favourites before pagination and counts within the requested campaign", async () => {
    // Without any starred Flow the filter must not silently return ordinary rows.
    const empty = await call("GET", "/api/admin/flows?favourite=1&campaign_id=1");
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ total: 0, rows: [] });
    for (const id of ["1", "2", "3"]) expect((await setFavourite(id, true)).status).toBe(200);
    const page = await call("GET", "/api/admin/flows?favourite=1&campaign_id=1&limit=1&sort=name&order=asc");
    expect(await page.json()).toMatchObject({ total: 2, rows: [{ id: "1", is_favourite: 1 }] });
    const second = await call("GET", "/api/admin/flows?favourite=1&campaign_id=1&limit=1&offset=1&sort=name&order=asc");
    expect(await second.json()).toMatchObject({ total: 2, rows: [{ id: "2" }] });
    expect((await setFavourite("1", false)).status).toBe(200);
    expect(await (await call("GET", "/api/admin/flows?favourite=0&campaign_id=1")).json()).toMatchObject({
      total: 1,
      rows: [{ id: "1" }],
    });
  });

  it.each(
    [{}, null, [], { is_favourite: 1 }, { is_favourite: "true" }, { is_favourite: true, state: "inactive" }].map(
      (body) => [body],
    ),
  )("rejects invalid payloads without changing the Flow: %j", async (body) => {
    const before = DB.raw.prepare("SELECT * FROM flows WHERE id = 1").get();
    expect((await call("PUT", "/api/admin/flows/1/favourite", body)).status).toBe(400);
    expect(DB.raw.prepare("SELECT * FROM flows WHERE id = 1").get()).toEqual(before);
    expect(put).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON", async () => {
    const response = await adminRequest(
      "/api/admin/flows/1/favourite",
      { method: "PUT", headers: { "content-type": "application/json" }, body: "{" },
      { DB },
    );
    expect(response.status).toBe(400);
  });

  it.each(["0", "-1", "01", "1%20OR%201=1", "x"])("rejects invalid Flow ids: %s", async (id) => {
    expect((await setFavourite(id, true)).status).toBe(400);
  });

  it("returns 404 for missing and archived Flow objects", async () => {
    expect((await setFavourite("999", true)).status).toBe(404);
    DB.raw.exec("UPDATE flows SET archived_at = '2026-11-10' WHERE id=1");
    expect((await setFavourite("1", true)).status).toBe(404);
    expect(put).not.toHaveBeenCalled();
  });

  it.each(["true", "", "2", "1 OR 1=1"])("rejects invalid favourite filters: %s", async (value) => {
    expect((await call("GET", `/api/admin/flows?favourite=${encodeURIComponent(value)}`)).status).toBe(400);
  });

  it("does not expose the Flow-only filter for unrelated entities", async () => {
    expect((await call("GET", "/api/admin/offers?favourite=1")).status).toBe(400);
  });

  it("requires admin authentication and keeps responses uncached", async () => {
    const response = await app.request(
      "/api/admin/flows/1/favourite",
      { method: "PUT", headers: { "content-type": "application/json" }, body: '{"is_favourite":true}' },
      { DB, ADMIN_JWT_SECRET: "favourite-auth-test-0123456789abcdef" } as never,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
