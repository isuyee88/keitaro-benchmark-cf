// F-03: POST /cta/beacon 非阻塞写入 PROGRESSION_AE
import type { Context } from "hono";
import type { Env } from "../types";
import { PROGRESSION_SCHEMA } from "../../shared/progression-contract";
import { extractDimensions } from "./dimensions";
import { encodeProgressionEvent } from "./progression-ae";

export interface BeaconPayload {
  click_id?: unknown;
  offer_id?: unknown;
  campaign_id?: unknown;
  landing_id?: unknown;
  flow_id?: unknown;
}

function trimField(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 64) : "";
}

export function buildBeaconDataPoint(
  c: Context<{ Bindings: Env }>,
  clickId: string,
  parsed: BeaconPayload,
): AnalyticsEngineDataPoint {
  const campaignId = trimField(parsed.campaign_id);
  const flowId = trimField(parsed.flow_id);
  const landingId = trimField(parsed.landing_id);
  const offerId = trimField(parsed.offer_id);
  const dimensions = extractDimensions(
    c.req.header("user-agent") || "",
    (c.req.raw as Request & { cf?: { country?: string } }).cf?.country,
    new URL(c.req.url),
    "",
  );
  const device = dimensions.device === "other" ? "unknown" : dimensions.device;
  const occurredAt = new Date().toISOString();
  const eventId = crypto.randomUUID();
  const fromLanding = landingId !== "";
  try {
    return encodeProgressionEvent({
      schema: PROGRESSION_SCHEMA,
      kind: "offer_visit",
      eventId,
      clickId,
      campaignId,
      flowId,
      landingId,
      actualOfferId: offerId,
      sourceId: "",
      occurredAt,
      flowSchemaRevision: "legacy",
      selectionStage: "after",
      captureGeneration: "beacon:direct-v1",
      responseKind: "js",
      country: dimensions.country,
      device,
      os: dimensions.os,
      browser: dimensions.browser,
      fromLanding,
    });
  } catch {
    // 直跳 beacon 可能不含 flow_id 或使用浏览器兜底 click_id，按 PROGRESSION_AE 同槽位格式兜底落盘
    return {
      indexes: [campaignId],
      blobs: [
        PROGRESSION_SCHEMA,
        "offer_visit",
        eventId,
        clickId,
        flowId,
        landingId,
        offerId,
        "",
        occurredAt,
        "legacy",
        "after",
        "beacon:direct-v1",
        "js",
        dimensions.country,
        device,
        dimensions.os,
        dimensions.browser,
      ],
      doubles: [1, fromLanding ? 1 : 0],
    };
  }
}

export async function handleCtaBeacon(c: Context<{ Bindings: Env }>) {
  try {
    const raw = await c.req.text();
    if (raw && raw.length <= 2048) {
      const parsed = JSON.parse(raw) as BeaconPayload;
      const clickId = typeof parsed.click_id === "string" ? parsed.click_id.trim() : "";
      if (clickId.length > 0 && clickId.length <= 128) {
        // 仅做轻量合法性校验与非阻塞接收，避免阻塞客户端直跳出站
        c.header("X-Beacon-Accepted", "1");
        const aeDataset = c.env?.PROGRESSION_AE;
        if (typeof aeDataset?.writeDataPoint === "function") {
          const datapoint = buildBeaconDataPoint(c, clickId, parsed);
          const writeTask = Promise.resolve().then(() => {
            try {
              aeDataset.writeDataPoint(datapoint);
            } catch {
              /* PROGRESSION_AE 异步落盘异常绝不影响客户端直跳 */
            }
          });
          try {
            c.executionCtx.waitUntil(writeTask);
          } catch {
            /* app.request 测试环境无 executionCtx，异步任务仍独立执行 */
          }
        }
      }
    }
  } catch {
    /* sendBeacon 容错：畸形载荷不阻塞、不报错 */
  }
  return c.body(null, 204);
}
