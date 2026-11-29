// simulate-dryrun-purity.test.ts —— ordinal11：模拟器 dry-run 无副作用。
// published V1/V2 × Offer/Landing 四条发布路径：归因 DO（idFromName/get/put）、progression AE、
// CLICK AE、unique、capture 读取全部为 0；Direct/legacy 负控与 4 输入用例见 simulate.test.ts。
// 另含受影响 runtime（independent-runtime / landing-delivery-runtime）的真实流量写入正控
// （dryRun=false 时 DO 与 progression 仍可写，证明短路不关断生产）。
// 环境承诺：仅本机 Node 桩 HTMLRewriter 变换；请求、published 图、签名与分析代码保持真实；无远端调用。
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

import type { Env } from "../types";
import { app } from "../app";
import { readTrustedCapture } from "../lib/progression-capture";
import { signJwt } from "../lib/jwt";
import { loadLiveClickConfig } from "../lib/live-click-config";
import { prepareIndependentEntry } from "../lib/independent-runtime";
import { prepareDeliveryEntry, type DeliveryEntryInput } from "../lib/landing-delivery-runtime";
import { saveFlowDeliveryVersion, saveLandingDeliveryVersion } from "../lib/runtime-delivery-versions";
import {
  independentFixture,
  independentInput,
  runtimeDimensions,
  runtimeHtml,
  runtimeNow,
  runtimeOrigin,
  runtimeRevision,
} from "../lib/testing/independent-runtime-fixture";
import { click } from "./click";
import { createCtaRouter, createLandingBridgeRouter } from "./cta";

vi.mock("../lib/progression-capture", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readTrustedCapture: vi.fn(async () => ({ generation: "business:local-probe" })),
}));
// Node 运行器无 workerd HTMLRewriter：仅桩 HTML 变换，发布图/CTA 签名/分析保持真实。
vi.mock("../lib/landing-cta", () => ({
  rewriteLandingCta: (html: string) => new Response(html, { headers: { "content-type": "text/html" } }),
}));

const SECRET = "dryrun-purity-local-jwt-secret-0123456789";
const fixtureIp = "203.0.113.41";

function instrument() {
  const attrPut = vi.fn(async () => "captured" as const);
  const ctxPut = vi.fn(async () => "captured" as const);
  const ctxGet = vi.fn(async () => ({ status: "miss" as const }));
  const attrGet = vi.fn(() => ({
    putAttribution: attrPut,
    getAttribution: vi.fn(async () => ({ status: "miss" as const })),
    putContext: ctxPut,
    getContext: ctxGet,
  }));
  const attrName = vi.fn((id: string) => id);
  return { attrPut, attrGet, attrName, ctxPut, ctxGet, shard: { idFromName: attrName, get: attrGet } };
}

async function authHeader(): Promise<string> {
  return "Bearer " + (await signJwt("admin", SECRET)).token;
}

async function simulateWithFixture(
  f: Awaited<ReturnType<typeof independentFixture>>,
  attr: ReturnType<typeof instrument>,
) {
  const response = await app.request(
    "/api/admin/simulate",
    {
      method: "POST",
      headers: { authorization: await authHeader(), "content-type": "application/json" },
      body: JSON.stringify({
        campaignId: "1",
        ip: fixtureIp,
        source: "1",
        keyword: "fixture",
        subId1: "sub-1",
        parameters: { cost: "1.2" },
      }),
    },
    {
      ...f.env,
      ENVIRONMENT: "preview",
      ADMIN_JWT_SECRET: SECRET,
      OUTBOUND_SUBID_MODE: "short",
      CLICK_CONTEXT_DO: attr.shard,
    } as never,
  );
  return response;
}

// V1：independentFixture 发布 runtime_flow_versions v1 图（Offer-only 或 Landing+Offer）。
async function v1Fixture(noLanding: boolean) {
  const f = await independentFixture("before_click", noLanding);
  await f.DB.batch([
    f.DB.prepare("UPDATE flows SET offer_selection='before_click',is_default=0 WHERE id=2"),
    f.DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('privacy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).bind(JSON.stringify({ allowCollectingData: true })),
    f.DB.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id,weight,position) VALUES(2,4,100,0)"),
    ...(noLanding
      ? []
      : [f.DB.prepare("INSERT INTO flow_landing_pool(flow_id,landing_id,weight,position) VALUES(2,3,100,0)")]),
  ]);
  const config = await loadLiveClickConfig(f.DB, "1");
  expect(config?.flows[0]?.flowVersionId).toBe(f.version.flowVersionId);
  return f;
}

// V2：发布 runtime *_delivery_versions v2 图（independent mode），入口直接走 prepareDeliveryEntry。
async function v2Fixture(noLanding: boolean) {
  const f = await independentFixture("before_click", noLanding);
  f.DB.exec(
    "UPDATE flows SET landing_offer_mode='independent',offer_selection='before_click' WHERE id=2;" +
      "INSERT INTO app_settings(key,value) VALUES('privacy','{\"allowCollectingData\":true}');",
  );
  const landing = (await saveLandingDeliveryVersion(f.DB, {
    v: 2,
    landingId: "3",
    delivery: { kind: "local", html: runtimeHtml, cta: { kind: "anchor_href", placeholder: "{offer}" } },
  }))!;
  const version = (await saveFlowDeliveryVersion(f.DB, {
    v: 2,
    mode: "independent",
    campaignId: "1",
    flowId: "2",
    schemaRevision: runtimeRevision,
    offerSelection: "before_click",
    landingPool: noLanding
      ? []
      : [{ landingId: "3", landingVersionId: landing.landingVersionId, weight: 100, position: 0 }],
    offerPool: [{ offerId: "4", weight: 100, position: 0 }],
  }))!;
  return { ...f, version, landing };
}

// V2 入口输入：保留 FlowDeliveryVersion/LandingDeliveryVersion 真实类型，不用 any 掩盖。
function v2Input(f: Awaited<ReturnType<typeof v2Fixture>>, dryRun?: boolean): DeliveryEntryInput {
  return {
    version: f.version,
    root: f.root,
    audience: runtimeOrigin,
    macros: { source: "root-source", cost: "1.25", keyword: "root-keyword" },
    privacy: true,
    collectClicks: true,
    dimensions: runtimeDimensions,
    captureGeneration: "business:runtime-v1",
    nowMs: runtimeNow,
    ...(dryRun ? { dryRun: true } : {}),
  };
}

describe("published V1 dry-run purity", () => {
  it.each([
    ["v1-offer", true, 302],
    ["v1-landing", false, 200],
  ] as const)("%s：DO/progression/CLICK_AE/unique/capture 全 0", async (_name, noLanding, expectedStatus) => {
    const f = await v1Fixture(noLanding);
    try {
      const attr = instrument();
      const captureBefore = vi.mocked(readTrustedCapture).mock.calls.length;
      const response = await simulateWithFixture(f, attr);
      expect(response.status).toBe(200);
      const body = (await response.json()) as any;
      expect(body.result.httpStatus).toBe(expectedStatus);
      await Promise.resolve();
      expect(attr.attrName).not.toHaveBeenCalled();
      expect(attr.attrGet).not.toHaveBeenCalled();
      expect(attr.attrPut).not.toHaveBeenCalled();
      expect(f.writeClick).not.toHaveBeenCalled();
      expect(f.writeProgression).not.toHaveBeenCalled();
      expect(f.unique).not.toHaveBeenCalled();
      expect(vi.mocked(readTrustedCapture).mock.calls.length).toBe(captureBefore);
    } finally {
      f.DB.close();
    }
  });
});

describe("published V2 dry-run purity（prepareDeliveryEntry）", () => {
  it.each([
    ["v2-offer", true],
    ["v2-landing", false],
  ] as const)("%s：DO/progression/CLICK_AE 全 0", async (_name, noLanding) => {
    const f = await v2Fixture(noLanding);
    try {
      const attr = instrument();
      const env = {
        ...f.env,
        OUTBOUND_SUBID_MODE: "short",
        CLICK_CONTEXT_DO: attr.shard,
      } as unknown as Env;
      const result = await prepareDeliveryEntry(env, v2Input(f, true));
      expect(result.ok).toBe(true);
      await Promise.resolve();
      expect(attr.attrName).not.toHaveBeenCalled();
      expect(attr.attrGet).not.toHaveBeenCalled();
      expect(attr.attrPut).not.toHaveBeenCalled();
      expect(f.writeClick).not.toHaveBeenCalled();
      expect(f.writeProgression).not.toHaveBeenCalled();
    } finally {
      f.DB.close();
    }
  });
});

describe("real-traffic write positive control（dryRun=false 不受短路）", () => {
  it("V2 offer 分支：prepareDeliveryEntry dryRun=false 时归因 DO 与 progression 仍可写", async () => {
    const f = await v2Fixture(true);
    try {
      const attr = instrument();
      const env = {
        ...f.env,
        OUTBOUND_SUBID_MODE: "short",
        CLICK_CONTEXT_DO: attr.shard,
      } as unknown as Env;
      const result = await prepareDeliveryEntry(env, v2Input(f));
      expect(result.ok).toBe(true);
      await Promise.resolve();
      expect(attr.attrPut).toHaveBeenCalled();
      expect(f.writeProgression).toHaveBeenCalled();
    } finally {
      f.DB.close();
    }
  });

  it("V2 landing 分支：prepareDeliveryEntry dryRun=false 时 progression 仍可写、DO 不参与", async () => {
    const f = await v2Fixture(false);
    try {
      const attr = instrument();
      const env = {
        ...f.env,
        OUTBOUND_SUBID_MODE: "short",
        CLICK_CONTEXT_DO: attr.shard,
      } as unknown as Env;
      const result = await prepareDeliveryEntry(env, v2Input(f));
      expect(result.ok).toBe(true);
      await Promise.resolve();
      expect(f.writeProgression).toHaveBeenCalled();
      expect(attr.attrPut).not.toHaveBeenCalled();
    } finally {
      f.DB.close();
    }
  });

  it("V1 offer 分支：prepareIndependentEntry dryRun=false 时归因 DO 与 progression 仍可写", async () => {
    const f = await v1Fixture(true);
    try {
      const attr = instrument();
      const result = await prepareIndependentEntry(
        { ...f.env, OUTBOUND_SUBID_MODE: "short", CLICK_CONTEXT_DO: attr.shard } as any,
        independentInput(f) as any,
      );
      expect(result.ok).toBe(true);
      await Promise.resolve();
      expect(attr.attrPut).toHaveBeenCalled();
      expect(f.writeProgression).toHaveBeenCalled();
    } finally {
      f.DB.close();
    }
  });
});

// #530：V2 经真实 POST /api/admin/simulate 的 published 路径（不降级为只调 prepare helper）。
async function v2OnlyDb(noLanding: boolean) {
  const f = await v2Fixture(noLanding);
  // 保留不可变 v1 发布历史（0042 不可变 trigger 禁止删除）；补齐 live 池与 Campaign-Flow 关联，
  // 使 loadLiveClickConfig 的 currentDeliveryVersionSql 精确匹配 published V2 deliverable。
  await f.DB.batch([
    f.DB.prepare("INSERT INTO campaign_flows(flow_id, campaign_id, state) VALUES(2,1,'active')"),
    f.DB.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id,weight,position) VALUES(2,4,100,0)"),
    ...(noLanding
      ? []
      : [f.DB.prepare("INSERT INTO flow_landing_pool(flow_id,landing_id,weight,position) VALUES(2,3,100,0)")]),
    f.DB.prepare("UPDATE flows SET is_default=1, collect_clicks=1 WHERE id=2"),
  ]);
  const config = await loadLiveClickConfig(f.DB, "1");
  const flow = config?.flows.find((entry) => entry.flowId === "2");
  expect(flow?.flowDeliveryVersion).toBe(2);
  expect(flow?.flowVersionId).toBe(f.version.flowVersionId);
  return f;
}

function simulateEnv(f: Awaited<ReturnType<typeof v2OnlyDb>>, attr: ReturnType<typeof instrument>) {
  return {
    ...f.env,
    ENVIRONMENT: "preview",
    ADMIN_JWT_SECRET: SECRET,
    OUTBOUND_SUBID_MODE: "short",
    CLICK_CONTEXT_DO: attr.shard,
    DOMAIN_CONFIG_CACHE: { get: async () => null } as never,
  } as unknown as Env;
}

describe("published V2 dry-run via real POST /api/admin/simulate", () => {
  it.each([
    ["v2-offer", true, 302],
    ["v2-landing", false, 200],
  ] as const)("%s：DO/progression/CLICK_AE/unique/capture 全 0", async (_name, noLanding, expectedStatus) => {
    const f = await v2OnlyDb(noLanding);
    try {
      const attr = instrument();
      const captureBefore = vi.mocked(readTrustedCapture).mock.calls.length;
      const response = await app.request(
        "/api/admin/simulate",
        {
          method: "POST",
          headers: { authorization: await authHeader(), "content-type": "application/json" },
          body: JSON.stringify({
            campaignId: "1",
            ip: fixtureIp,
            source: "1",
            keyword: "fixture",
            subId1: "sub-1",
            parameters: { cost: "1.2" },
          }),
        },
        simulateEnv(f, attr),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { ok: boolean; result: { httpStatus: number } };
      expect(body.result.httpStatus).toBe(expectedStatus);
      await Promise.resolve();
      expect(attr.attrName).not.toHaveBeenCalled();
      expect(attr.attrGet).not.toHaveBeenCalled();
      expect(attr.attrPut).not.toHaveBeenCalled();
      expect(attr.ctxPut).not.toHaveBeenCalled();
      expect(f.writeClick).not.toHaveBeenCalled();
      expect(f.writeProgression).not.toHaveBeenCalled();
      expect(f.unique).not.toHaveBeenCalled();
      expect(vi.mocked(readTrustedCapture).mock.calls.length).toBe(captureBefore);
    } finally {
      f.DB.close();
    }
  });
});

describe("normal V2 public click positive control（真实 /c dryRun=false 仍写）", () => {
  it("published V2 Offer 公开点击：DO put ≥1、progression ≥1、CLICK_AE ≥1", async () => {
    const f = await v2OnlyDb(true);
    try {
      const attr = instrument();
      const uniqueGet = vi.fn().mockResolvedValue({ isUnique: true });
      const env = {
        ...f.env,
        ENVIRONMENT: "prod",
        OUTBOUND_SUBID_MODE: "short",
        CLICK_CONTEXT_DO: attr.shard,
        DOMAIN_CONFIG_CACHE: { get: async () => null } as never,
        UNIQUE_DO: {
          idFromName: () => "campaign",
          get: () => ({
            isUnique: uniqueGet,
            selectVisitorFlow: vi.fn().mockResolvedValue({ flowId: "2" }),
            selectVisitorBundle: vi.fn(async (choice: { proposedLandingId: string; proposedOfferId: string }) => ({
              landingId: choice.proposedLandingId,
              offerId: choice.proposedOfferId,
            })),
          }),
        } as never,
      } as unknown as Env;
      const router = new Hono<{ Bindings: Env }>()
        .route("/c", click)
        .route("/cta", createCtaRouter())
        .route("/lp-redirect", createLandingBridgeRouter());
      const res = await router.request(
        "https://tracker.example/c/1",
        {
          headers: {
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
            "cf-connecting-ip": fixtureIp,
          },
        },
        env,
      );
      expect(res.status).toBe(302);
      const location = res.headers.get("location") ?? "";
      expect(location).toMatch(/^https:\/\/offer\.example\//);
      await Promise.resolve();
      expect(uniqueGet).toHaveBeenCalled();
      expect(f.writeClick).toHaveBeenCalled();
      expect(f.writeProgression).toHaveBeenCalled();
      expect(attr.attrPut).toHaveBeenCalled();
    } finally {
      f.DB.close();
    }
  });
});
