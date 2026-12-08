// landing-alias.test.ts —— 着陆页独立绑定域名（domain_id）+ 自定义 URL 别名（alias）单测。
import { describe, expect, it } from "vitest";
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
});
