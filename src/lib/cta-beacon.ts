// F-03: POST /cta/beacon 非阻塞写入 PROGRESSION_AE；验签通过时同步写入 CLICK_AE (outbound_click) 与 CLICK_CONTEXT_DO。
import type { Context } from "hono";
import type { Env } from "../types";
import { PROGRESSION_SCHEMA } from "../../shared/progression-contract";
import { extractDimensions, isLikelyBot } from "./dimensions";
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

export interface BeaconEngagementInput {
  dwellMs?: unknown;
  scrollPct?: unknown;
  eventCount?: unknown;
  microActions?: unknown;
}

export interface BeaconPayload {
  event_type?: unknown;
  click_id?: unknown;
  offer_id?: unknown;
  campaign_id?: unknown;
  landing_id?: unknown;
  flow_id?: unknown;
  sig?: unknown;
  bot?: ClientBotSignals;
  engagement?: BeaconEngagementInput;
  cta_tag?: unknown;
}

interface NormalizedEngagement {
  dwellMs?: number;
  scrollPct?: number;
  eventCount?: number;
  microActions?: string[];
}

function clampInt(value: unknown, min: number, max: number): number | undefined {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return undefined;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return undefined;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function normalizeEngagement(
  eng: BeaconEngagementInput | undefined,
  bot: ClientBotSignals | undefined,
): NormalizedEngagement {
  const dwellMs = clampInt(eng?.dwellMs ?? bot?.dwellMs, 0, 86_400_000);
  const scrollPct = clampInt(eng?.scrollPct ?? bot?.scrollPct, 0, 100);
  const eventCount = clampInt(eng?.eventCount, 0, 1000);
  const microActions = Array.isArray(eng?.microActions)
    ? eng.microActions
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim().slice(0, 32))
        .slice(0, 12)
    : [];
  return {
    ...(dwellMs !== undefined ? { dwellMs } : {}),
    ...(scrollPct !== undefined ? { scrollPct } : {}),
    ...(eventCount !== undefined ? { eventCount } : {}),
    ...(microActions.length ? { microActions } : {}),
  };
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
  _parsed: BeaconPayload,
  token: CtaBeaconTokenPayload,
  vid: string | null,
  attr: VisitorAttrPayload | null,
): ResolvedBeaconContext {
  const entry = attr?.entry ?? {};
  return {
    clickId,
    // 严格只信已签名令牌与签名 _tc_attr Cookie，绝不信任客户端未签名 campaign_id/offer_id 防伪造
    campaignId: token.cid || entry.campaignId || "0",
    landingId: token.lid || "",
    offerId: token.oid || "",
    sourceId: entry.sourceId || "",
    subIds: entrySubIds(entry),
    vid,
    trail: (attr?.trail ?? []).map((h) => h.lid),
    nowIso: new Date().toISOString(),
    entry,
    fromC: Boolean(token.fromC),
  };
}

function writeBeaconEngagementProgression(
  c: Context<{ Bindings: Env }>,
  ctx: ResolvedBeaconContext,
  parsed: BeaconPayload,
): void {
  const aeDataset = c.env?.PROGRESSION_AE;
  if (typeof aeDataset?.writeDataPoint !== "function") return;
  const cf = (c.req.raw as Request & { cf?: Record<string, unknown> }).cf;
  const ua = c.req.header("user-agent") || "";
  const dims = extractDimensions(ua, cf?.country as string | undefined, new URL(c.req.url), "");
  const device = dims.device === "other" ? "unknown" : dims.device;
  const clientBot = evaluateClientBotSignals(parsed.bot, cf?.timezone as string | undefined);
  const engagement = normalizeEngagement(parsed.engagement, parsed.bot);
  const payloadJson = JSON.stringify({
    ...engagement,
    ...(ctx.vid ? { vid: ctx.vid } : {}),
    ...(ctx.trail.length ? { trail: ctx.trail } : {}),
    ...(clientBot.flags.length ? { clientBotFlags: clientBot.flags, clientBotScore: clientBot.score } : {}),
  }).slice(0, 2048);

  // 写入 PROGRESSION_AE（独立于 CLICK_AE，绝不污染 clicks 计数、CR/EPC 或 I3 对账）
  aeDataset.writeDataPoint({
    indexes: [ctx.campaignId],
    blobs: [
      PROGRESSION_SCHEMA,
      "lp_engagement",
      crypto.randomUUID(),
      ctx.clickId,
      "",
      ctx.landingId,
      "",
      ctx.sourceId,
      ctx.nowIso,
      "legacy",
      "after",
      "beacon:engagement-v1",
      "js",
      dims.country,
      device,
      dims.os,
      dims.browser,
      payloadJson,
    ],
    doubles: [engagement.dwellMs ?? 0, engagement.scrollPct ?? 0, engagement.eventCount ?? 0],
  });
}

function writeBeaconClickAe(c: Context<{ Bindings: Env }>, ctx: ResolvedBeaconContext, parsed: BeaconPayload): void {
  if (ctx.fromC || !c.env.CLICK_AE) return;
  const cf = (c.req.raw as Request & { cf?: Record<string, unknown> }).cf;
  const ua = c.req.header("user-agent") || "";
  const dims = extractDimensions(ua, cf?.country as string | undefined, new URL(c.req.url), "");
  const clientBot = evaluateClientBotSignals(parsed.bot, cf?.timezone as string | undefined);
  const engagement = normalizeEngagement(parsed.engagement, parsed.bot);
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
    // 客户端探针严格纯打标（不翻转规范 isBot，防止伪造与误杀）
    isBot: isLikelyBot(ua) ? "1" : "0",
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
      outboundAction: "outbound_click",
      ...engagement,
      ...(ctx.vid ? { vid: ctx.vid } : {}),
      ...(ctx.trail.length ? { trail: ctx.trail } : {}),
      ...(clientBot.flags.length ? { clientBotFlags: clientBot.flags, clientBotScore: clientBot.score } : {}),
    },
    requestContext: { path: new URL(c.req.url).pathname },
  });
}

async function writeBeaconDoRecords(c: Context<{ Bindings: Env }>, ctx: ResolvedBeaconContext): Promise<void> {
  if (ctx.fromC || !c.env.CLICK_CONTEXT_DO || !ctx.campaignId || ctx.campaignId === "0") return;
  const stub = await acquireClickAttributionStub(c.env, ctx.clickId);
  const record = buildClickAttribution({
    clickId: ctx.clickId,
    campaignId: ctx.campaignId,
    offerId: ctx.offerId,
    landingId: ctx.landingId,
    sourceId: ctx.sourceId,
    capturedAt: ctx.nowIso,
  });
  await writeClickAttribution(stub, record);
  const client: Record<string, unknown> = {
    userAgent: c.req.header("user-agent") ?? "",
    eventSourceUrl: c.req.header("referer") ?? "",
  };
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
    network: { ip: c.req.header("cf-connecting-ip") ?? "" },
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
  isEngagementOnly: boolean,
): Promise<void> {
  const runtime = c.env.DOMAIN_CONFIG_CACHE ? await loadRuntimeSettings(c.env).catch(() => null) : null;
  if (runtime?.privacy.allowCollectingData === false) return;
  const ctx = resolveBeaconContext(clickId, parsed, token, vid, attr);
  if (isEngagementOnly) {
    writeBeaconEngagementProgression(c, ctx, parsed);
    return;
  }
  writeBeaconClickAe(c, ctx, parsed);
  await writeBeaconDoRecords(c, ctx);
}

function buildProgressionTask(
  c: Context<{ Bindings: Env }>,
  clickId: string,
  parsed: BeaconPayload,
  isEngagementOnly: boolean,
): Promise<unknown> | null {
  const aeDataset = c.env?.PROGRESSION_AE;
  if (isEngagementOnly || typeof aeDataset?.writeDataPoint !== "function") return null;
  const datapoint = buildBeaconDataPoint(c, clickId, parsed);
  return Promise.resolve().then(() => {
    try {
      aeDataset.writeDataPoint(datapoint);
    } catch {
      /* PROGRESSION_AE 异步落盘异常绝不影响客户端直跳 */
    }
  });
}

export async function handleCtaBeacon(c: Context<{ Bindings: Env }>) {
  try {
    const raw = await c.req.text();
    if (raw && raw.length <= 4096) {
      const parsed = JSON.parse(raw) as BeaconPayload;
      const clickId = typeof parsed.click_id === "string" ? parsed.click_id.trim() : "";
      if (clickId.length > 0 && clickId.length <= 128) {
        c.header("X-Beacon-Accepted", "1");
        const isEngagementOnly = parsed.event_type === "lp_engagement";
        const tasks: Array<Promise<unknown>> = [];
        const progTask = buildProgressionTask(c, clickId, parsed, isEngagementOnly);
        if (progTask) tasks.push(progTask);
        const sig = typeof parsed.sig === "string" ? parsed.sig.trim() : "";
        if (sig) {
          const verified = await verifyCtaBeaconToken(c.env, sig, clickId);
          if (verified.ok) {
            const vid = readVisitorIdCookie(c.req.raw);
            const attr = await readVisitorAttrCookie(c.env, c.req.raw);
            tasks.push(
              persistAuthenticatedBeacon(c, clickId, parsed, verified.payload, vid, attr, isEngagementOnly).catch(
                () => undefined,
              ),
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
