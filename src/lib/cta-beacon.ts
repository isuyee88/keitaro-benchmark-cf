// F-03: POST /cta/beacon 非阻塞写入 PROGRESSION_AE；验签通过时同步写入 CLICK_AE (outbound_click) 与 CLICK_CONTEXT_DO。
import type { Context } from "hono";
import type { Env } from "../types";
import { PROGRESSION_SCHEMA } from "../../shared/progression-contract";
import { extractDimensions } from "./dimensions";
import { encodeProgressionEvent } from "./progression-ae";
import { writeClickDataPoint } from "./ae";
import {
  evaluateClientBotSignals,
  verifyCtaBeaconToken,
  type ClientBotSignals,
  type CtaBeaconTokenPayload,
} from "./cta-beacon-token";
import { readVisitorAttrCookie, readVisitorIdCookie, type VisitorAttrPayload } from "./visitor-session-cookie";
import {
  acquireClickAttributionStub,
  buildClickContext,
  captureClickContext,
  writeClickAttribution,
} from "./click-context-store";
import { loadRuntimeSettings } from "./runtime-settings";
import { buildClickAttribution } from "../../shared/click-attribution";

export interface BeaconPayload {
  click_id?: unknown;
  offer_id?: unknown;
  campaign_id?: unknown;
  landing_id?: unknown;
  flow_id?: unknown;
  sig?: unknown;
  bot?: ClientBotSignals;
  cta_tag?: unknown;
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

interface ResolvedBeaconContext {
  clickId: string;
  campaignId: string;
  landingId: string;
  offerId: string;
  sourceId: string;
  subIds: string[];
  vid: string | null;
  trail: string[];
  nowIso: string;
  entry: VisitorAttrPayload["entry"];
  fromC: boolean;
}

function entrySubIds(entry: VisitorAttrPayload["entry"]): string[] {
  return [entry.sub1, entry.sub2, entry.sub3, entry.sub4, entry.sub5].map((v) => v ?? "");
}

function resolveBeaconContext(
  clickId: string,
  parsed: BeaconPayload,
  token: CtaBeaconTokenPayload,
  vid: string | null,
  attr: VisitorAttrPayload | null,
): ResolvedBeaconContext {
  const entry = attr?.entry ?? {};
  return {
    clickId,
    campaignId: token.cid || entry.campaignId || trimField(parsed.campaign_id) || "0",
    landingId: token.lid || trimField(parsed.landing_id),
    offerId: token.oid || trimField(parsed.offer_id),
    sourceId: entry.sourceId || "",
    subIds: entrySubIds(entry),
    vid,
    trail: (attr?.trail ?? []).map((h) => h.lid),
    nowIso: new Date().toISOString(),
    entry,
    fromC: Boolean(token.fromC),
  };
}

function writeBeaconClickAe(
  c: Context<{ Bindings: Env }>,
  ctx: ResolvedBeaconContext,
  botInput: ClientBotSignals | undefined,
): void {
  if (ctx.fromC || !c.env.CLICK_AE) return;
  const cf = (c.req.raw as Request & { cf?: Record<string, unknown> }).cf;
  const dims = extractDimensions(
    c.req.header("user-agent") || "",
    cf?.country as string | undefined,
    new URL(c.req.url),
    "",
  );
  const clientBot = evaluateClientBotSignals(botInput, cf?.timezone as string | undefined);
  writeClickDataPoint(c.env.CLICK_AE, {
    campaignId: ctx.campaignId,
    clickId: ctx.clickId,
    offerId: ctx.offerId,
    flowId: "",
    landingId: ctx.landingId,
    sourceId: ctx.sourceId,
    subId: ctx.subIds[0],
    country: dims.country,
    device: dims.device,
    os: dims.os,
    browser: dims.browser,
    isBot: clientBot.score >= 60 ? "1" : "0",
    referrer: c.req.header("referer") ?? "",
    ts: ctx.nowIso,
    isUnique: 0,
    cost: 0,
    revenue: 0,
    subIds: ctx.subIds,
    outboundAction: "outbound_click",
    botScore: clientBot.score > 0 ? clientBot.score : undefined,
    context: {
      eventType: "outbound_click",
      ...(ctx.vid ? { vid: ctx.vid } : {}),
      ...(ctx.trail.length ? { trail: ctx.trail } : {}),
      ...(clientBot.flags.length ? { clientBotFlags: clientBot.flags, clientBotScore: clientBot.score } : {}),
    },
    requestContext: { path: new URL(c.req.url).pathname },
  });
}

async function writeBeaconDoRecords(c: Context<{ Bindings: Env }>, ctx: ResolvedBeaconContext): Promise<void> {
  if (!c.env.CLICK_CONTEXT_DO || !ctx.campaignId || ctx.campaignId === "0") return;
  if (!ctx.fromC) {
    const stub = await acquireClickAttributionStub(c.env, ctx.clickId);
    const record = buildClickAttribution({
      clickId: ctx.clickId,
      campaignId: ctx.campaignId,
      offerId: ctx.offerId,
      landingId: ctx.landingId,
      sourceId: ctx.sourceId,
      capturedAt: ctx.nowIso,
    });
    if (record) await writeClickAttribution(stub, record);
  }
  const client: Record<string, unknown> = {};
  if (ctx.entry.gclid) client.gclid = ctx.entry.gclid;
  if (ctx.entry.fbclid) client.fbclid = ctx.entry.fbclid;
  if (ctx.entry.ttclid) client.ttclid = ctx.entry.ttclid;
  if (ctx.entry.externalId) client.externalId = ctx.entry.externalId;
  if (ctx.vid) client.visitorId = ctx.vid;
  if (ctx.trail.length) client.journeyTrail = ctx.trail.join(">");
  const context = await buildClickContext({
    clickId: ctx.clickId,
    campaignIds: [ctx.campaignId],
    capturedAt: ctx.nowIso,
    network: {},
    client,
    dimensions: { landingId: ctx.landingId, offerId: ctx.offerId, sourceId: ctx.sourceId },
    subIds: ctx.subIds,
  });
  await captureClickContext(c.env, context);
}

async function persistAuthenticatedBeacon(
  c: Context<{ Bindings: Env }>,
  clickId: string,
  parsed: BeaconPayload,
  token: CtaBeaconTokenPayload,
  vid: string | null,
  attr: VisitorAttrPayload | null,
): Promise<void> {
  const runtime = c.env.DOMAIN_CONFIG_CACHE ? await loadRuntimeSettings(c.env).catch(() => null) : null;
  if (runtime?.privacy.allowCollectingData === false) return;
  const ctx = resolveBeaconContext(clickId, parsed, token, vid, attr);
  writeBeaconClickAe(c, ctx, parsed.bot);
  await writeBeaconDoRecords(c, ctx);
}

export async function handleCtaBeacon(c: Context<{ Bindings: Env }>) {
  try {
    const raw = await c.req.text();
    if (raw && raw.length <= 4096) {
      const parsed = JSON.parse(raw) as BeaconPayload;
      const clickId = typeof parsed.click_id === "string" ? parsed.click_id.trim() : "";
      if (clickId.length > 0 && clickId.length <= 128) {
        c.header("X-Beacon-Accepted", "1");
        const tasks: Array<Promise<unknown>> = [];
        const aeDataset = c.env?.PROGRESSION_AE;
        if (typeof aeDataset?.writeDataPoint === "function") {
          const datapoint = buildBeaconDataPoint(c, clickId, parsed);
          tasks.push(
            Promise.resolve().then(() => {
              try {
                aeDataset.writeDataPoint(datapoint);
              } catch {
                /* PROGRESSION_AE 异步落盘异常绝不影响客户端直跳 */
              }
            }),
          );
        }
        const sig = typeof parsed.sig === "string" ? parsed.sig.trim() : "";
        if (sig) {
          const verified = await verifyCtaBeaconToken(c.env, sig, clickId);
          if (verified.ok) {
            const vid = readVisitorIdCookie(c.req.raw);
            const attr = await readVisitorAttrCookie(c.env, c.req.raw);
            tasks.push(
              persistAuthenticatedBeacon(c, clickId, parsed, verified.payload, vid, attr).catch(() => undefined),
            );
          }
        }
        if (tasks.length > 0) {
          const all = Promise.all(tasks);
          try {
            c.executionCtx.waitUntil(all);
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
