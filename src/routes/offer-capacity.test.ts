import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { writePostbackConversion } from "../lib/conversions";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "offer-capacity-test-secret-0123456789";

describe("Offer capacity administration", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let headers: Record<string, string>;
  beforeEach(async () => {
    DB = await createTestD1();
    headers = { authorization: `Bearer ${(await signJwt("admin", SECRET)).token}`, "content-type": "application/json" };
    await DB.prepare(
      "INSERT INTO offers(id,name,url,conversion_cap_enabled,total_cap) VALUES(1,'Capped','https://cap.example/',1,2),(2,'Unlimited','https://open.example/',0,NULL)",
    ).run();
  });
  afterEach(() => DB.close());
  const call = (path: string, method = "GET", body?: unknown) =>
    app.request(
      `/api/admin/offers${path}`,
      {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { DB, ADMIN_JWT_SECRET: SECRET } as never,
    );

  it("persists total capacity through save and independent GET", async () => {
    const saved = await call("/1", "PUT", {
      name: "Capped",
      url: "https://cap.example/",
      conversion_cap_enabled: 1,
      daily_cap: 3,
      total_cap: 4,
      conversion_timezone: "America/Argentina/Buenos_Aires",
    });
    expect(saved.status).toBe(200);
    expect(((await (await call("/1")).json()) as any).row).toMatchObject({
      total_cap: 4,
      daily_cap: 3,
      conversion_timezone: "America/Argentina/Buenos_Aires",
    });
  });

  it("shows fresh lifetime usage after a postback and rejection in detail and list", async () => {
    await writePostbackConversion(DB, {
      conversionId: "cap-one",
      clickId: "one",
      offerId: "1",
      campaignId: "A",
      status: "sale",
    });
    await writePostbackConversion(DB, {
      conversionId: "cap-two",
      clickId: "two",
      offerId: "1",
      campaignId: "B",
      status: "lead",
    });
    const detail = await call("/1/capacity");
    expect(detail.status).toBe(200);
    expect(detail.headers.get("cache-control")).toBe("no-store");
    expect(await detail.json()).toMatchObject({
      ok: true,
      capacity: { enabled: true, exhausted: true, total: { used: 2, limit: 2, remaining: 0 } },
    });
    const list = await call("?include_capacity=1");
    expect(((await list.json()) as any).rows.find((row: any) => row.id === "1").capacity).toMatchObject({
      status: "available",
      value: { exhausted: true, total: { remaining: 0 } },
    });
    await writePostbackConversion(DB, { conversionId: "cap-two", clickId: "two", offerId: "1", status: "rejected" });
    expect(await (await call("/1/capacity")).json()).toMatchObject({
      capacity: { exhausted: false, total: { used: 1, remaining: 1 } },
    });
  });

  it("keeps capacity available for list pages with more than five Offers", async () => {
    await DB.prepare(
      "INSERT INTO offers(id,name,url,conversion_cap_enabled,total_cap) VALUES(3,'Offer 3','https://offer-3.example/',0,NULL),(4,'Offer 4','https://offer-4.example/',0,NULL),(5,'Offer 5','https://offer-5.example/',0,NULL),(6,'Offer 6','https://offer-6.example/',0,NULL),(7,'Offer 7','https://offer-7.example/',0,NULL),(8,'Offer 8','https://offer-8.example/',0,NULL)",
    ).run();

    const list = await call("?include_capacity=1&limit=20");
    expect(list.status).toBe(200);
    const body = (await list.json()) as any;
    expect(body.rows).toHaveLength(8);
    expect(body.rows.every((row: any) => row.capacity.status === "available")).toBe(true);
  });

  it("does not expose archived or unknown Offers or bypass authentication", async () => {
    await DB.prepare("UPDATE offers SET archived_at='2026-11-10' WHERE id=1").run();
    expect((await call("/1/capacity")).status).toBe(404);
    expect((await call("/999/capacity")).status).toBe(404);
    const unauthenticated = await app.request("/api/admin/offers/2/capacity", {}, {
      DB,
      ADMIN_JWT_SECRET: SECRET,
    } as never);
    expect(unauthenticated.status).toBe(401);
  });

  it("marks unavailable usage explicitly while keeping the list readable", async () => {
    DB.exec("ALTER TABLE conversions RENAME COLUMN capacity_counted TO unavailable_capacity");
    const list = await call("?include_capacity=1");
    expect(list.status).toBe(200);
    expect(((await list.json()) as any).rows.every((row: any) => row.capacity.status === "unavailable")).toBe(true);
    expect((await call("/1/capacity")).status).toBe(503);
  });

  it("rejects invalid capacity query values and never accepts derived usage from a save", async () => {
    expect((await call("?include_capacity=truthy")).status).toBe(400);
    const saved = await call("/2", "PUT", {
      name: "Unlimited",
      url: "https://open.example/",
      total_cap: 3,
      capacity: { total: { used: 999, remaining: 0 } },
    });
    expect(saved.status).toBe(200);
    expect(await (await call("/2/capacity")).json()).toMatchObject({
      capacity: { total: { used: 0, limit: 3, remaining: 3 } },
    });
  });
});
