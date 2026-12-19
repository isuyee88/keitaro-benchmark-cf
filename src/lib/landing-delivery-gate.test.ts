// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
import { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Env } from "../types";
import { prepareDeliveryEntry } from "./landing-delivery-runtime";
import { canonicalJson, runtimeVersionDigest } from "./runtime-version-codec";

if (!("crypto" in globalThis)) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
}

async function createGateDeliveryEnv(targetUrl: string, gateEnabled: 0 | 1) {
  const landingPayload = {
    v: 2 as const,
    landingId: "3",
    delivery: {
      kind: "redirect" as const,
      url: targetUrl,
      redirectType: "302" as const,
      cta: { kind: "external_query" as const, parameter: "_cta" as const },
    },
  };
  const landingVersionId = await runtimeVersionDigest(canonicalJson(landingPayload));
  const flowPayload = {
    v: 2 as const,
    campaignId: "1",
    flowId: "2",
    schemaRevision: "rev-1",
    offerSelection: "after_click" as const,
    mode: "independent" as const,
    landingPool: [{ landingId: "3", landingVersionId, weight: 100, position: 0 }],
    offerPool: [{ offerId: "4", weight: 100, position: 0 }],
  };
  const flowVersionId = await runtimeVersionDigest(canonicalJson(flowPayload));

  const db = {
    prepare(sql: string) {
      const stmt = {
        bind() {
          return stmt;
        },
        async first() {
          if (sql.includes("FROM runtime_flow_versions")) {
            return {
              flow_id: "2",
              flow_version_id: flowVersionId,
              schema_revision: "rev-1",
              payload_json: canonicalJson(flowPayload),
            };
          }
          if (sql.includes("FROM runtime_landing_delivery_versions")) {
            return {
              landing_id: "3",
              delivery_version_id: landingVersionId,
              payload_json: canonicalJson(landingPayload),
              html: null,
            };
          }
          if (sql.includes("FROM flows f JOIN campaigns c")) {
            return {
              collect_clicks: 1,
              parameters: null,
              use_title_as_keyword: 0,
              privacy_key: null,
              privacy_value: null,
              main_key: null,
              main_value: null,
            };
          }
          if (sql.includes("SELECT type, gate_enabled")) {
            return {
              type: "redirect",
              gate_enabled: gateEnabled,
              gate_mode: "hmac_cookie",
              gate_ttl_seconds: 300,
            };
          }
          return null;
        },
        async all() {
          if (sql.includes("SELECT id FROM landings WHERE id IN")) {
            return { success: true, results: [{ id: "3" }] };
          }
          if (sql.includes("SELECT id FROM offers WHERE id IN")) {
            return { success: true, results: [{ id: "4" }] };
          }
          return { success: true, results: [] };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  const env = {
    DB: db,
    CLICK_TOKEN_SECRET: "phase3-gate-handoff-secret-32-chars!!",
  } as unknown as Env;

  return {
    env,
    version: { ...flowPayload, flowVersionId },
  };
}

describe("F-01: prepareDeliveryEntry wires buildGateHandoffResponse", () => {
  it("returns 200 cross-origin POST trampoline when redirect landing has gate_enabled=1", async () => {
    const { env, version } = await createGateDeliveryEnv("https://brand-lp.example/promo", 1);
    const res = await prepareDeliveryEntry(env, {
      audience: "https://trk.example",
      dimensions: { country: "US", device: "desktop", os: "Windows", browser: "Chrome" },
      captureGeneration: null,
      version,
      root: {
        clickId: "00000000-0000-4000-8000-000000000001",
        campaignId: "1",
        flowId: "2",
        landingId: "",
        offerId: "",
        sourceId: "",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      macros: {},
      privacy: true,
      collectClicks: true,
    });

    expect(res).toMatchObject({ ok: true });
    if (res.ok) {
      expect(res.response.status).toBe(200);
      const html = await res.response.text();
      expect(html).toContain('action="https://brand-lp.example/lp-gate/enter"');
      expect(html).toContain('name="_lp_gate"');
    }
  });

  it("falls back to standard 302 redirect when gate_enabled=0", async () => {
    const { env, version } = await createGateDeliveryEnv("https://brand-lp.example/promo", 0);
    const res = await prepareDeliveryEntry(env, {
      audience: "https://trk.example",
      dimensions: { country: "US", device: "desktop", os: "Windows", browser: "Chrome" },
      captureGeneration: null,
      version,
      root: {
        clickId: "00000000-0000-4000-8000-000000000002",
        campaignId: "1",
        flowId: "2",
        landingId: "",
        offerId: "",
        sourceId: "",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      macros: {},
      privacy: true,
      collectClicks: true,
    });

    expect(res).toMatchObject({ ok: true });
    if (res.ok) {
      expect(res.response.status).toBe(302);
      expect(res.response.headers.get("Set-Cookie")).toBeNull();
      expect(res.response.headers.get("Location")).toContain("https://brand-lp.example/promo");
    }
  });
});
