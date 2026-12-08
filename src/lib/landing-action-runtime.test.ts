// landing-action-runtime.test.ts —— Landing type='action' 运行时接线与版本契约单测。
import { describe, expect, it } from "vitest";

import { prepareDeliveryEntry } from "./landing-delivery-runtime";
import {
  loadLandingDeliveryVersion,
  saveFlowDeliveryVersion,
  saveLandingDeliveryVersion,
} from "./runtime-delivery-versions";
import { attachRuntimeVersions } from "./runtime-publication";
import {
  independentFixture,
  runtimeDimensions,
  runtimeNow,
  runtimeOrigin,
} from "./testing/independent-runtime-fixture";
import type { Env } from "../types";

describe("Landing type='action' 版本契约与运行时执行", () => {
  it("saveLandingDeliveryVersion / loadLandingDeliveryVersion 支持 action 类型往返", async () => {
    const f = await independentFixture();

    const saved = await saveLandingDeliveryVersion(f.DB, {
      v: 2,
      landingId: "41",
      delivery: { kind: "action", actionType: "show_404", actionPayload: null },
    });
    expect(saved.delivery.kind).toBe("action");
    expect(await loadLandingDeliveryVersion(f.DB, "41", saved.landingVersionId)).toEqual(saved);
  });

  it("attachRuntimeVersions 为含 action 着陆页的 Flow 签发 v2 版本并可被 prepareDeliveryEntry 执行", async () => {
    const f = await independentFixture();

    f.DB.raw.exec(
      "INSERT INTO landings(id,name,type,action_type,action_payload,state) VALUES(51,'Block404','action','show_404',NULL,'active'),(52,'SafeHtml','action','show_html','<h1>Safe Page</h1>','active'),(53,'PlainText','action','show_text','maintenance','active')",
    );

    const makeFlow = (id: string, landingId: string) => ({
      flowId: id,
      campaignId: "1",
      schemaRevision: "rev-1",
      state: "active" as const,
      landingOfferMode: "independent" as const,
      offerSelection: "before_click" as const,
      landingPool: [{ landingId, weight: 100, position: 0 }],
      offerPool: [{ offerId: "2", weight: 100, position: 0 }],
    });

    const landings = [
      {
        id: "51",
        html: null,
        type: "action",
        url: null,
        redirect_type: "302",
        action_type: "show_404",
        action_payload: null,
      },
      {
        id: "52",
        html: null,
        type: "action",
        url: null,
        redirect_type: "302",
        action_type: "show_html",
        action_payload: "<h1>Safe Page</h1>",
      },
      {
        id: "53",
        html: null,
        type: "action",
        url: null,
        redirect_type: "302",
        action_type: "show_text",
        action_payload: "maintenance",
      },
    ];
    const [f404, fHtml, fText] = await attachRuntimeVersions(
      f.DB,
      [makeFlow("101", "51"), makeFlow("102", "52"), makeFlow("103", "53")] as never,
      landings,
      "2",
      { LANDING_DELIVERY_PUBLISHER: "2" },
    );

    expect(f404.flowDeliveryVersion).toBe(2);
    expect(fHtml.flowDeliveryVersion).toBe(2);
    expect(fText.flowDeliveryVersion).toBe(2);

    const runEntry = async (
      flowId: string,
      landingId: string,
      actionType: "show_404" | "show_html" | "show_text",
      actionPayload: string | null,
    ) => {
      f.DB.raw
        .prepare(
          "INSERT OR REPLACE INTO flows(id,campaign_id,name,state,landing_offer_mode,offer_selection,schema_revision,collect_clicks) VALUES(?,1,'ActionFlow','active','independent','before_click','rev-1',1)",
        )
        .run(Number(flowId));
      const lv = await saveLandingDeliveryVersion(f.DB, {
        v: 2,
        landingId,
        delivery: { kind: "action", actionType, actionPayload },
      });
      const version = await saveFlowDeliveryVersion(f.DB, {
        v: 2,
        campaignId: "1",
        flowId,
        schemaRevision: "rev-1",
        offerSelection: "before_click",
        mode: "independent",
        landingPool: [{ landingId, landingVersionId: lv.landingVersionId, weight: 100, position: 0 }],
        offerPool: [{ offerId: "4", weight: 100, position: 0 }],
      });
      return prepareDeliveryEntry(f.env as Env, {
        version,
        audience: runtimeOrigin,
        root: { ...f.root, flowId },
        macros: {},
        privacy: true,
        collectClicks: true,
        captureGeneration: null,
        dimensions: runtimeDimensions,
        nowMs: runtimeNow,
      });
    };

    const r404 = await runEntry("101", "51", "show_404", null);
    expect(r404.ok).toBe(true);
    if (r404.ok) {
      expect(r404.response.status).toBe(404);
      expect(r404.deliveryControls.observe).toBe(false);
    }

    const rHtml = await runEntry("102", "52", "show_html", "<h1>Safe Page</h1>");
    expect(rHtml.ok).toBe(true);
    if (rHtml.ok) {
      expect(rHtml.response.status).toBe(200);
      expect(rHtml.response.headers.get("content-type")).toContain("text/html");
      expect(await rHtml.response.text()).toBe("<h1>Safe Page</h1>");
      expect(rHtml.deliveryControls.observe).toBe(true);
    }

    const rText = await runEntry("103", "53", "show_text", "maintenance");
    expect(rText.ok).toBe(true);
    if (rText.ok) {
      expect(rText.response.status).toBe(200);
      expect(rText.response.headers.get("content-type")).toContain("text/plain");
      expect(await rText.response.text()).toBe("maintenance");
    }
  });
});
