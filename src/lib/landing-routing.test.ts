// landing-routing.test.ts —— 着陆页内置 Flow 过滤规则 + A/B Test 变体池单测。
import { describe, expect, it } from "vitest";

import { parseLandingRoutingRules, pickWeightedVariant, landingRoutingRulesSchema } from "../../shared/landing-routing";
import { deliverLandingByAlias, simulateLandingByAlias, type LandingAliasRow } from "./landing-alias";
import { landingSchema } from "./entities";
import type { Env } from "../types";

describe("shared/landing-routing 规则契约与权重抽取", () => {
  it("校验规则与变体形状，非法过滤条件拒绝", () => {
    const valid = landingRoutingRulesSchema.parse([
      {
        id: "r1",
        name: "US Mobile AB",
        enabled: true,
        filters: JSON.stringify({
          version: 2,
          mode: "AND",
          rows: [{ type: "country", values: ["US"], mode: "IS", valueMode: "OR", match: "exact" }],
        }),
        variants: [
          { id: "a", name: "Page A", weight: 50, type: "local", html: "<h1>A</h1>" },
          { id: "b", name: "Page B", weight: 50, type: "local", html: "<h1>B</h1>" },
        ],
      },
    ]);
    expect(valid).toHaveLength(1);
    expect(parseLandingRoutingRules(JSON.stringify(valid))).toHaveLength(1);
    expect(parseLandingRoutingRules("{bad-json")).toEqual([]);

    expect(() =>
      landingRoutingRulesSchema.parse([
        {
          id: "r-bad",
          filters: "{not-valid-json",
          variants: [{ id: "a", type: "local" }],
        },
      ]),
    ).toThrow();
  });

  it("pickWeightedVariant 按权重准确分配，忽略 weight=0 变体", () => {
    const variants = [
      {
        id: "a",
        name: "A",
        weight: 25,
        type: "local" as const,
        html: "A",
        url: null,
        redirect_type: "302" as const,
        action_type: null,
        action_payload: null,
      },
      {
        id: "z",
        name: "Z",
        weight: 0,
        type: "local" as const,
        html: "Z",
        url: null,
        redirect_type: "302" as const,
        action_type: null,
        action_payload: null,
      },
      {
        id: "b",
        name: "B",
        weight: 75,
        type: "local" as const,
        html: "B",
        url: null,
        redirect_type: "302" as const,
        action_type: null,
        action_payload: null,
      },
    ];
    expect(pickWeightedVariant(variants, 0.1)?.id).toBe("a");
    expect(pickWeightedVariant(variants, 0.24)?.id).toBe("a");
    expect(pickWeightedVariant(variants, 0.26)?.id).toBe("b");
    expect(pickWeightedVariant(variants, 0.99)?.id).toBe("b");
  });

  it("landingSchema 持久化 routing_rules（接受数组或 JSON 串）", () => {
    const parsed = landingSchema.parse({
      name: "Split LP",
      routing_rules: [
        {
          id: "r1",
          name: "Block bots",
          enabled: true,
          filters: "",
          variants: [{ id: "v1", name: "404", weight: 100, type: "action", action_type: "show_404" }],
        },
      ],
    });
    expect(typeof parsed.routing_rules).toBe("string");
    expect(parseLandingRoutingRules(parsed.routing_rules)).toHaveLength(1);
  });
});

describe("deliverLandingByAlias 动态规则与 A/B 交付", () => {
  const baseRow: LandingAliasRow = {
    id: 1,
    name: "AB Landing",
    type: "local",
    html: "<h1>Default Page</h1>",
    url: null,
    redirect_type: "302",
    action_type: null,
    action_payload: null,
    domain_id: "1",
    alias: "promo",
    state: "active",
    routing_rules: JSON.stringify([
      {
        id: "r-ph",
        name: "PH AB Test",
        enabled: true,
        filters: JSON.stringify({
          version: 2,
          mode: "AND",
          rows: [{ type: "country", values: ["PH"], mode: "IS", valueMode: "OR", match: "exact" }],
        }),
        variants: [
          { id: "va", name: "Page A", weight: 50, type: "local", html: "<h1>Variant A</h1>" },
          { id: "vb", name: "Page B", weight: 50, type: "local", html: "<h1>Variant B</h1>" },
        ],
      },
      {
        id: "r-bot",
        name: "Block JP with 404",
        enabled: true,
        filters: JSON.stringify({
          version: 2,
          mode: "AND",
          rows: [{ type: "country", values: ["JP"], mode: "IS", valueMode: "OR", match: "exact" }],
        }),
        variants: [{ id: "v404", name: "404", weight: 100, type: "action", action_type: "show_404" }],
      },
    ]),
  };

  it("PH 流量在同一 URL 下按权重分别展示 A 页和 B 页", async () => {
    const req = new Request("https://diy.isuyee.com/promo", { headers: { "cf-ipcountry": "PH" } });

    const resA = await deliverLandingByAlias({} as Env, baseRow, req, 0.1);
    expect(resA.status).toBe(200);
    expect(await resA.text()).toBe("<h1>Variant A</h1>");

    const resB = await deliverLandingByAlias({} as Env, baseRow, req, 0.9);
    expect(resB.status).toBe(200);
    expect(await resB.text()).toBe("<h1>Variant B</h1>");
  });

  it("JP 流量在同一 URL 下直接触发 404 动作", async () => {
    const req = new Request("https://diy.isuyee.com/promo", { headers: { "cf-ipcountry": "JP" } });

    const res = await deliverLandingByAlias({} as Env, baseRow, req, 0.5);
    expect(res.status).toBe(404);
  });

  it("未命中任何规则的 US 流量回落默认着陆页 HTML", async () => {
    const req = new Request("https://diy.isuyee.com/promo", { headers: { "cf-ipcountry": "US" } });

    const res = await deliverLandingByAlias({} as Env, baseRow, req, 0.5);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>Default Page</h1>");
  });

  it("simulateLandingByAlias 复用实际选路结果，跳过全 weight=0 规则 (#1194)", () => {
    const zeroWeightRow: LandingAliasRow = {
      ...baseRow,
      routing_rules: JSON.stringify([
        {
          id: "r-zero",
          name: "Zero Weight Rule",
          enabled: true,
          filters: "",
          variants: [{ id: "vz", name: "Disabled", weight: 0, type: "local", html: "<h1>Never</h1>" }],
        },
        {
          id: "r-live",
          name: "Active Fallback Rule",
          enabled: true,
          filters: "",
          variants: [{ id: "vl", name: "Live", weight: 100, type: "local", html: "<h1>Live</h1>" }],
        },
      ]),
    };

    const req = new Request("https://diy.isuyee.com/promo", { headers: { "cf-ipcountry": "US" } });
    const sim = simulateLandingByAlias(zeroWeightRow, req, 0.2);
    expect(sim.matchedRuleName).toBe("Active Fallback Rule");
    expect(sim.variantName).toBe("Live");
    expect(sim.htmlPreview).toBe("<h1>Live</h1>");

    const onlyZeroRow: LandingAliasRow = {
      ...baseRow,
      routing_rules: JSON.stringify([
        {
          id: "r-zero",
          name: "Zero Weight Rule",
          enabled: true,
          filters: "",
          variants: [{ id: "vz", name: "Disabled", weight: 0, type: "local", html: "<h1>Never</h1>" }],
        },
      ]),
    };
    const simDefault = simulateLandingByAlias(onlyZeroRow, req, 0.2);
    expect(simDefault.matchedRuleName).toBeNull();
    expect(simDefault.variantName).toBe("default");
    expect(simDefault.htmlPreview).toBe("<h1>Default Page</h1>");
  });
});
