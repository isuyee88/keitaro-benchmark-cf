// landing-alias.test.ts —— 着陆页独立绑定域名（domain_id）+ 自定义 URL 别名（alias）单测。
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

import { landingSchema } from "./entities";
import { deliverLandingByAlias, isValidLandingAlias, resolveLandingByAlias } from "./landing-alias";
import { createLandingSiteRouter } from "../modules/landings/site-routes";
import { createHostPolicyMiddleware } from "./host-policy";
import { createTestD1 } from "./testing/sqlite-d1";
import type { Env } from "../types";

describe("landingSchema domain_id & alias", () => {
  it("接受合法的 domain_id 与 alias，空串 alias 归一为 null，非法字符拒绝", () => {
    const ok = landingSchema.parse({ name: "LP1", domain_id: "7", alias: "promo-a_1.html" });
    expect(ok.domain_id).toBe("7");
    expect(ok.alias).toBe("promo-a_1.html");

    const emptyAlias = landingSchema.parse({ name: "LP2", alias: "   " });
    expect(emptyAlias.alias).toBeNull();

    expect(() => landingSchema.parse({ name: "Bad", alias: "bad/slash" })).toThrow();
    expect(() => landingSchema.parse({ name: "Bad2", alias: "has space" })).toThrow();
  });

  it("isValidLandingAlias 校验边界", () => {
    expect(isValidLandingAlias("offer-page")).toBe(true);
    expect(isValidLandingAlias("")).toBe(false);
    expect(isValidLandingAlias("a/b")).toBe(false);
  });
});

describe("resolveLandingByAlias & 域名/别名路由交付", () => {
  async function setupDb() {
    const db = await createTestD1();
    db.raw.exec(`
      DELETE FROM domains;
      DELETE FROM landings;
      INSERT INTO domains(id, hostname, status, cf_status) VALUES (1, 'go.trk.example', 'active', 'attached'), (2, 'other.example', 'active', 'attached');
      INSERT INTO landings(id, name, type, html, state, domain_id, alias) VALUES
        (10, 'BoundA', 'local', '<h1>Bound A</h1>', 'active', '1', 'promo'),
        (11, 'GlobalB', 'local', '<h1>Global B</h1>', 'active', NULL, 'promo'),
        (12, 'Action404', 'action', NULL, 'active', '1', 'gone');
      UPDATE landings SET action_type = 'show_404' WHERE id = 12;
    `);
    return db;
  }

  it("绑定当前域名的着陆页优先于全局 alias 命中", async () => {
    const db = await setupDb();
    const bound = await resolveLandingByAlias(db, "promo", "go.trk.example");
    expect(bound?.name).toBe("BoundA");

    const fallback = await resolveLandingByAlias(db, "promo", "other.example");
    expect(fallback?.name).toBe("GlobalB");
  });

  it("GET /lp/:alias 与已绑定域名根路径 GET /:alias 均能直接交付对应着陆页", async () => {
    const db = await setupDb();
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", createHostPolicyMiddleware());
    app.route("/lp", createLandingSiteRouter({ resolveOffer: async () => null }));
    const env = { DB: db } as unknown as Env;

    const r1 = await app.request("https://go.trk.example/promo", {}, env);
    expect(r1.status).toBe(200);
    expect(await r1.text()).toBe("<h1>Bound A</h1>");

    const r2 = await app.request("https://other.example/lp/promo", {}, env);
    expect(r2.status).toBe(200);
    expect(await r2.text()).toBe("<h1>Global B</h1>");

    const r3 = await app.request("https://go.trk.example/gone", {}, env);
    expect(r3.status).toBe(404);
  });

  it("deliverLandingByAlias 支持 redirect 与 local 响应", async () => {
    const res = await deliverLandingByAlias({} as Env, {
      id: 99,
      name: "Redir",
      type: "redirect",
      html: null,
      url: "https://dest.example/path",
      redirect_type: "302",
      action_type: null,
      action_payload: null,
      domain_id: null,
      alias: "out",
      state: "active",
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://dest.example/path");
  });

  it("privacy.allowCollectingData=false 时别名直访不写 CLICK_AE", async () => {
    const db = await setupDb();
    db.raw.exec(`INSERT OR REPLACE INTO app_settings(key, value) VALUES ('privacy', '{"allowCollectingData":false}')`);
    const writeDataPoint = vi.fn();
    const row = await resolveLandingByAlias(db, "promo", "go.trk.example");
    expect(row).not.toBeNull();
    const res = await deliverLandingByAlias(
      { DB: db, CLICK_AE: { writeDataPoint } } as unknown as Env,
      row!,
      new Request("https://go.trk.example/promo?sub_id_1=a"),
    );
    expect(res.status).toBe(200);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("Bot UA 命中时标记 isBot='1' 与 device='bot'，且不伪造 isUnique=1", async () => {
    const db = await setupDb();
    db.raw.exec(`INSERT OR REPLACE INTO app_settings(key, value) VALUES ('privacy', '{"allowCollectingData":true}')`);
    const writeDataPoint = vi.fn();
    const row = await resolveLandingByAlias(db, "promo", "go.trk.example");
    expect(row).not.toBeNull();

    const botRes = await deliverLandingByAlias(
      { DB: db, CLICK_AE: { writeDataPoint } } as unknown as Env,
      row!,
      new Request("https://go.trk.example/promo?sub_id_1=z1", {
        headers: { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" },
      }),
    );
    expect(botRes.status).toBe(200);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const botPoint = writeDataPoint.mock.calls[0]![0] as { blobs: string[]; doubles: number[] };
    expect(botPoint.blobs[6]).toBe("bot"); // device
    expect(botPoint.blobs[9]).toBe("1"); // isBot
    expect(botPoint.doubles[0]).toBe(0); // isUnique: 0（不伪造唯一）

    const humanRes = await deliverLandingByAlias(
      { DB: db, CLICK_AE: { writeDataPoint } } as unknown as Env,
      row!,
      new Request("https://go.trk.example/promo?sub_id_1=z2", {
        headers: {
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        },
      }),
    );
    expect(humanRes.status).toBe(200);
    expect(writeDataPoint).toHaveBeenCalledTimes(2);
    const humanPoint = writeDataPoint.mock.calls[1]![0] as { blobs: string[]; doubles: number[] };
    expect(humanPoint.blobs[6]).toBe("desktop");
    expect(humanPoint.blobs[9]).toBe("0");
    expect(humanPoint.doubles[0]).toBe(0);
  });

  it("action show_404 / do_nothing 不写 CLICK_AE", async () => {
    const db = await setupDb();
    db.raw.exec(`INSERT OR REPLACE INTO app_settings(key, value) VALUES ('privacy', '{"allowCollectingData":true}')`);
    const writeDataPoint = vi.fn();
    const row = await resolveLandingByAlias(db, "gone", "go.trk.example");
    expect(row).not.toBeNull();
    const res = await deliverLandingByAlias(
      { DB: db, CLICK_AE: { writeDataPoint } } as unknown as Env,
      row!,
      new Request("https://go.trk.example/gone"),
    );
    expect(res.status).toBe(404);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });
});
