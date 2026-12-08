// phase2-security-finops.test.ts —— Phase 2 安全性、降本与模拟器单测：
// 1) /lp-go 托管中间页默认白名单防开放重定向（仅允许已登记 active Offer/Landing 域名或 middlewareAllowedHosts）；
// 2) Bot 前置零 DO 短路（已知爬虫在不启用 visitor 绑定时跳过 UniqueShard DO）；
// 3) simulateLandingByAlias 干跑返回命中规则与 A/B 变体（零 AE 写入）。
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

import { createHostedMiddlewareRouter } from "../routes/cta";
import { click } from "../routes/click";
import { simulateLandingByAlias, type LandingAliasRow } from "./landing-alias";
import { createTestD1 } from "./testing/sqlite-d1";
import type { Env } from "../types";

describe("Phase 2 /lp-go 默认安全白名单（防 Open Redirect）", () => {
  it("未配置 middlewareAllowedHosts 时，仅允许跳转 D1 中已登记的 active Offer/Landing 域名，拦截任意第三方域名", async () => {
    const db = await createTestD1();
    db.raw.exec(`
      INSERT INTO offers(id, name, url, status) VALUES (1, 'SafeOffer', 'https://safe-offer.example/go', 'active');
      INSERT INTO landings(id, name, type, url, state) VALUES (2, 'SafeLP', 'redirect', 'https://safe-lp.example/in', 'active');
    `);
    const app = new Hono<{ Bindings: Env }>();
    app.route("/lp-go", createHostedMiddlewareRouter());
    const env = { DB: db } as unknown as Env;

    const evil = await app.request("https://tracker.test/lp-go?url=https%3A%2F%2Fevil-phish.example%2F", {}, env);
    expect(evil.status).toBe(400);

    const safe = await app.request(
      "https://tracker.test/lp-go?url=https%3A%2F%2Fsafe-offer.example%2Flp%3Fcid%3D1",
      {},
      env,
    );
    expect(safe.status).toBe(200);
    expect(await safe.text()).toContain("https://safe-offer.example/lp?cid=1");
  });
});

describe("Phase 2 Bot 前置零 DO 短路（节省 Durable Objects 请求）", () => {
  it("已知爬虫 UA（如 curl）在未开 visitor 绑定时不触发 UNIQUE_DO", async () => {
    const uniqueGet = vi.fn();
    const env = {
      UNIQUE_DO: { idFromName: vi.fn(), get: uniqueGet },
      CLICK_TOKEN_SECRET: "secret",
    } as unknown as Env;

    const res = await click.request("https://tracker.test/c/1", { headers: { "user-agent": "curl/8.4.0" } }, env);
    expect(res.status).toBe(404); // 无 DB 兜底 404，关键验证未在路由前触碰 UNIQUE_DO
    expect(uniqueGet).not.toHaveBeenCalled();
  });
});

describe("Phase 2 simulateLandingByAlias 干跑模拟", () => {
  it("按国家/UA/SubID 返回命中的规则与 A/B 变体，不产生任何副作用", () => {
    const row: LandingAliasRow = {
      id: 88,
      name: "SimLP",
      type: "local",
      html: "<h1>Default</h1>",
      url: null,
      redirect_type: "302",
      action_type: null,
      action_payload: null,
      domain_id: null,
      alias: "promo",
      state: "active",
      routing_rules: JSON.stringify([
        {
          id: "r1",
          name: "PH Rule",
          enabled: true,
          filters: JSON.stringify({
            version: 2,
            mode: "AND",
            rows: [{ type: "country", values: ["PH"], mode: "IS", valueMode: "OR", match: "exact" }],
          }),
          variants: [
            {
              id: "v1",
              name: "PH Offer A",
              weight: 100,
              type: "redirect",
              url: "https://ph.example/",
              redirect_type: "302",
            },
          ],
        },
      ]),
    };

    const hit = simulateLandingByAlias(
      row,
      new Request("https://sim.invalid/promo", { headers: { "cf-ipcountry": "PH" } }),
    );
    expect(hit).toMatchObject({
      matchedRuleName: "PH Rule",
      variantName: "PH Offer A",
      deliveryType: "redirect",
      targetUrl: "https://ph.example/",
    });

    const miss = simulateLandingByAlias(
      row,
      new Request("https://sim.invalid/promo", { headers: { "cf-ipcountry": "US" } }),
    );
    expect(miss).toMatchObject({
      matchedRuleName: null,
      variantName: "default",
      deliveryType: "local",
    });
  });
});
