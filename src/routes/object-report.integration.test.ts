import { afterEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const since = "2026-11-01T00:00:00Z";
const until = "2026-11-03T00:00:00Z";
const databases: Array<Awaited<ReturnType<typeof createTestD1>>> = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
async function fixture() {
  const db = await createTestD1();
  databases.push(db);
  db.exec("INSERT INTO networks (id, name) VALUES (1, 'Network A'), (2, 'Empty network')");
  db.exec(
    "INSERT INTO offers (id,name,url,network_id) VALUES (1,'Offer A','https://a.test','1'),(2,'Offer B','https://b.test','1')",
  );
  const add = (
    id: string,
    type: string,
    source = "s1",
    offer = "1",
    status = ["rejected", "trash"].includes(type) ? "rejected" : "approved",
    time = "2026-11-02T12:00:00Z",
  ) =>
    db
      .prepare(
        "INSERT INTO conversions (conversion_id,click_id,source_id,offer_id,campaign_id,conversion_type,status,revenue,payout,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(id, id, source, offer, "c1", type, status, 10, 2, time)
      .run();
  await add("sale", "sale");
  await add("lead", "lead");
  await add("deposit", "deposit");
  await add("reject", "rejected");
  await add("trash", "trash");
  await add("legacy", "approved");
  await add("only-conversion", "sale", "s2", "2");
  await add("outside", "sale", "s1", "1", "approved", until);
  return db;
}
const url = (path: string) => "/api/report/" + path + "&since_iso=" + since + "&until_iso=" + until;

describe("#140 object report real SQLite integration", () => {
  it("separates sale/lead/rejected from approved totals and keeps conversion-only sources", async () => {
    const db = await fixture();
    db.exec(
      "INSERT INTO conversions(conversion_id,click_id,source_id,campaign_id,conversion_type,status,revenue,created_at) VALUES ('other-campaign','c2','s1','c2','sale','approved',999,'2026-11-02T12:00:00Z')",
    );
    const query = vi.fn().mockResolvedValue({ data: [{ sourceId: "s1", clicks: 10, uniques: 4, cost: 5 }] });
    const res = await adminRequest(
      url("over?dim=sourceId&metrics=1&campaign_id=c1"),
      {},
      { DB: db, ANALYTICS_SQL: { query } },
    );
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.rows.find((r: any) => r.sourceId === "s1")).toMatchObject({
      conversions: 4,
      sales: 1,
      leads: 1,
      rejected: 2,
      revenue: 40,
      payout: 8,
      cpc: 0.5,
      cr: 0.4,
      roi: 7,
      epc: 4,
    });
    expect(body.rows.find((r: any) => r.sourceId === "s2")).toMatchObject({
      clicks: 0,
      sales: 1,
      revenue: 10,
      profit: 10,
    });
    expect(query.mock.calls[0][0].params).toMatchObject({ campaign: "c1" });
  });
  it("preserves a conversion-only time bucket", async () => {
    const db = await fixture();
    const res = await adminRequest(
      url("over?bucket=day&metrics=1"),
      {},
      { DB: db, ANALYTICS_SQL: { query: vi.fn().mockResolvedValue({ data: [] }) } },
    );
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(body.rows).toEqual([
      expect.objectContaining({
        bucket: "2026-11-02 00:00:00",
        clicks: 0,
        sales: 2,
        leads: 1,
        rejected: 2,
        conversions: 5,
        revenue: 50,
      }),
    ]);
  });
  it("paginates the union of clicks and conversions without dropping or repeating conversion-only groups", async () => {
    const db = await fixture();
    const query = vi.fn().mockResolvedValue({ data: [{ blob5: "s1", clicks: 10, uniques: 4, cost: 5 }] });
    const env = { DB: db, ANALYTICS_SQL: { query } };
    const first: any = await (await adminRequest(url("group?dims=sourceId&metrics=1&limit=1"), {}, env)).json();
    const second: any = await (
      await adminRequest(url("group?dims=sourceId&metrics=1&limit=1&offset=1"), {}, env)
    ).json();
    expect(first.rows).toEqual([expect.objectContaining({ values: ["s1"], sales: 1, leads: 1, rejected: 2 })]);
    expect(first.has_more).toBe(true);
    expect(second.rows).toEqual([expect.objectContaining({ values: ["s2"], clicks: 0, sales: 1 })]);
    expect(second.has_more).toBe(false);
  });
  it("networks use current D1 offer membership, all click groups and conversion-only offers", async () => {
    const db = await fixture();
    const clickRows = Array.from({ length: 202 }, (_, i) => ({
      blob2: String(i + 1),
      clicks: 1,
      uniques: 1,
      cost: 0.5,
    }));
    for (let i = 3; i <= 202; i++)
      db.exec(
        "INSERT INTO offers(id,name,url,network_id) VALUES (" + i + ",'o" + i + "','https://o" + i + ".test','1')",
      );
    const query = vi.fn().mockImplementation(async ({ query: sql }: { query: string }) => {
      const offset = Number(sql.match(/OFFSET (\d+)/)?.[1] ?? 0);
      const limit = Number(sql.match(/LIMIT (\d+)/)?.[1] ?? 200);
      return { data: clickRows.slice(offset, offset + limit) };
    });
    const response = await adminRequest(url("networks?metrics=1"), {}, { DB: db, ANALYTICS_SQL: { query } });
    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.attribution).toBe("current-offer-membership");
    expect(body.rows.find((r: any) => r.networkId === "1")).toMatchObject({
      clicks: 202,
      cost: 101,
      offers: 202,
      conversions: 5,
      sales: 2,
      leads: 1,
      rejected: 2,
      revenue: 50,
      profit: -51,
      cpc: 0.5,
    });
    expect(body.rows.find((r: any) => r.networkId === "2")).toMatchObject({
      clicks: 0,
      offers: 0,
      sales: 0,
      leads: 0,
      rejected: 0,
    });
    db.exec("UPDATE offers SET network_id='2' WHERE id=2");
    const moved: any = await (
      await adminRequest(url("networks?metrics=1"), {}, { DB: db, ANALYTICS_SQL: { query } })
    ).json();
    expect(moved.rows.find((r: any) => r.networkId === "2")).toMatchObject({
      clicks: 1,
      offers: 1,
      sales: 1,
      revenue: 10,
    });
  });
  it("networks reject malformed windows and fail visibly without D1", async () => {
    expect((await adminRequest("/api/report/networks?since_iso=oops", {}, {})).status).toBe(400);
    expect((await adminRequest(url("networks?metrics=1"), {}, {})).status).toBe(503);
  });

  it("#145 source traffic_loss：来源维度成本被 loss% 剔除，改变 cost/profit/roi", async () => {
    const db = await fixture();
    // sources 行 id=1 的 traffic_loss=12.5；AE sourceId 维度键与该来源 id 文本一致。
    db.exec("INSERT INTO sources (id, name, type, status, traffic_loss) VALUES (1, 's1', 'manual', 'active', 12.5)");
    const query = vi.fn().mockResolvedValue({ data: [{ blob5: "1", clicks: 10, uniques: 4, cost: 100 }] });
    const res = await adminRequest(url("over?dim=sourceId&metrics=1"), {}, { DB: db, ANALYTICS_SQL: { query } });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const row = body.rows.find((r: any) => r.sourceId === "1");
    // loss%=12.5 → 成本 100 → 87.5；revenue 来自 conversions（source_id='1' 无转化 → 0）。
    expect(row).toMatchObject({ clicks: 10, cost: 87.5, profit: -87.5 });
    // roi = profit/cost = -1（成本>0 时）
    expect(row.roi).toBeCloseTo(-1);
  });
});
