import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { adminRequest } from "../lib/testing/admin-request";

describe("active Campaign route preservation", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec(
      "INSERT INTO campaigns(id,name,state) VALUES(1,'Live','active'),(2,'Draft','inactive'); INSERT INTO offers(id,name,url) VALUES(1,'Offer','https://offer.test'); INSERT INTO flows(id,campaign_id,name,direct_url) VALUES(1,'1','Only','https://direct.test')",
    );
  });
  afterEach(() => DB.close());
  const call = (body?: unknown) =>
    adminRequest(
      "/api/admin/flows/1",
      {
        method: body ? "PUT" : "DELETE",
        headers: { "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      { DB, DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn(), delete: vi.fn() } },
    );

  it("rejects archiving a flow referenced by any campaign", async () => {
    DB.raw.exec("INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('2',1)");
    const response = await call();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("referenced by Campaigns"),
      referencedBy: ["2"],
    });
  });

  it("rejects archiving a Flow with an explicit association even when its legacy mirror matches", async () => {
    DB.raw.exec(
      "UPDATE campaigns SET state='inactive' WHERE id=1; INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('1',1)",
    );
    const response = await call();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ referencedBy: ["1"] });
    expect(DB.raw.prepare("SELECT archived_at FROM flows WHERE id=1").get()).toEqual({ archived_at: null });
    expect(DB.raw.prepare("SELECT count(*) AS n FROM campaign_flows WHERE flow_id=1").get()).toEqual({ n: 1 });
  });

  it("rejects archiving when a Campaign attaches after the preflight", async () => {
    DB.raw.exec("UPDATE campaigns SET state='inactive' WHERE id=1");
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("UPDATE flows SET archived_at")) {
        injected = true;
        DB.raw.exec("INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('1',1)");
      }
      return prepare(sql);
    }) as typeof DB.prepare;
    const response = await call();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ referencedBy: ["1"] });
    expect(DB.raw.prepare("SELECT archived_at FROM flows WHERE id=1").get()).toEqual({ archived_at: null });
  });

  it.each(["pause", "archive", "move", "filter", "weight"])(
    "rejects removing the only executable route through %s",
    async (kind) => {
      const body =
        kind === "pause"
          ? { state: "inactive" }
          : kind === "move"
            ? { campaign_id: "2" }
            : kind === "filter"
              ? {
                  filters: JSON.stringify({
                    version: 2,
                    mode: "AND",
                    rows: [{ type: "country", mode: "IS", valueMode: "OR", values: ["US"] }],
                  }),
                }
              : kind === "weight"
                ? { weight: 0 }
                : undefined;
      const response = await call(body);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining("Campaign 1") });
      expect(DB.raw.prepare("SELECT state,campaign_id,archived_at FROM flows WHERE id=1").get()).toEqual({
        state: "active",
        campaign_id: "1",
        archived_at: null,
      });
    },
  );

  it("allows removal with a real fallback, another executable Flow, or an inactive Campaign", async () => {
    DB.raw.exec("UPDATE campaigns SET default_offer_id='1' WHERE id=1");
    expect((await call({ state: "inactive" })).status).toBe(200);
    DB.raw.exec(
      "UPDATE flows SET state='active' WHERE id=1; UPDATE campaigns SET default_offer_id=NULL WHERE id=1; INSERT INTO flows(id,campaign_id,name,direct_url) VALUES(2,'1','Other','https://other.test')",
    );
    expect((await call({ campaign_id: "2" })).status).toBe(200);
    DB.raw.exec(
      "UPDATE flows SET campaign_id='1' WHERE id=1; DELETE FROM campaign_flows WHERE flow_id=1; UPDATE campaigns SET state='inactive' WHERE id=1",
    );
    expect((await call()).status).toBe(200);
  });

  it("guards concurrent loss of the checked fallback", async () => {
    DB.raw.exec("UPDATE campaigns SET default_offer_id='1' WHERE id=1");
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("UPDATE flows SET")) {
        injected = true;
        DB.raw.exec("UPDATE campaigns SET default_offer_id=NULL WHERE id=1");
      }
      return prepare(sql);
    }) as typeof DB.prepare;
    expect((await call({ state: "inactive" })).status).toBe(409);
  });

  it("permits metadata edits to an existing invalid legacy Flow", async () => {
    DB.raw.exec("UPDATE flows SET direct_url=NULL,offer_id='999' WHERE id=1");
    expect((await call({ name: "Renamed legacy" })).status).toBe(200);
  });

  it("rejects turning the only Default Flow into a filtered Regular Flow", async () => {
    const filters = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", mode: "IS", values: ["US"] }],
    });
    DB.raw.exec("UPDATE flows SET is_default=1 WHERE id=1");
    expect((await call({ is_default: 0, filters })).status).toBe(409);
    expect(DB.raw.prepare("SELECT is_default FROM flows WHERE id=1").get()).toEqual({ is_default: 1 });
  });

  it("does not archive a Flow activated after the archive preflight", async () => {
    DB.raw.exec("UPDATE flows SET state='inactive' WHERE id=1");
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("UPDATE flows SET archived_at")) {
        injected = true;
        DB.raw.exec("UPDATE flows SET state='active',runtime_revision='concurrent-activation' WHERE id=1");
      }
      return prepare(sql);
    }) as typeof DB.prepare;
    expect((await call()).status).toBe(409);
    expect(DB.raw.prepare("SELECT state,archived_at FROM flows WHERE id=1").get()).toEqual({
      state: "active",
      archived_at: null,
    });
  });

  it("names the dead Campaign default Offer when removing its Flow (even with another route intent)", async () => {
    // 复现线上困惑：active Campaign 的 default_offer_id 指向已死 offer，删除该 flow 时守卫
    // 必须点明「Campaign 默认 offer」而非笼统 offer，用户才能一键定位。
    DB.raw.exec(
      "UPDATE campaigns SET default_offer_id='2' WHERE id=1; INSERT INTO offers(id,name,url,status) VALUES(2,'Dead','https://dead.test','paused')",
    );
    const response = await call();
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("Campaign default Offer 2");
    expect(body.error).toContain("inactive or archived");
    // 附可执行修复提示，用户无需查库即可解（2026-12-06 反馈）。
    expect(body.error).toContain("set this Campaign's default Offer to an active Offer");
    // flow 未被归档（守卫拦截）
    expect(DB.raw.prepare("SELECT archived_at FROM flows WHERE id=1").get()).toEqual({ archived_at: null });
  });
});
