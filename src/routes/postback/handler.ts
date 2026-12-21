/**
 * Main Hono handler orchestrating inbound postback auth, input parsing, attribution, settlement, and persistence.
 *
 * @module routes/postback/handler
 */

import type { Context } from "hono";

import { sha256Hex } from "../../lib/network-postback-key";
import { postbackStatusMode } from "../../lib/postback-status";
import { loadRuntimeSettings } from "../../lib/runtime-settings";
import type { Env } from "../../types";
import { resolvePostbackClickAttribution } from "./attribution";
import { authenticatePostbackRequest } from "./auth";
import { parsePostbackInput } from "./input";
import { buildPostbackQueuePayload, isPostbackQueueModeEnabled, tryEnqueuePostbackIngest } from "./queue-producer";
import { createPostbackResponders } from "./responses";
import { settlePostbackConversion } from "./settlement";
import type { ParsedPostbackInput, PostbackEntityRef, PostbackResponders } from "./types";
import { persistPostbackAndScheduleEffects } from "./write-and-effects";

async function rejectUnrecognizedStatus(
  c: Context<{ Bindings: Env }>,
  env: Env,
  input: ParsedPostbackInput,
  rawClickId: string,
  campaignEntity: PostbackEntityRef | undefined,
  responders: PostbackResponders,
): Promise<Response | null> {
  const statusMode = postbackStatusMode(env.POSTBACK_STATUS_MODE);
  if (input.normalizedStatus.recognized || statusMode === "allow") return null;
  const reason = input.normalizedStatus.status === undefined ? "missing_status" : "unsupported_status";
  await responders.recordInboundLog({
    action: "ignored",
    status: 200,
    error: reason,
    entityType: campaignEntity?.entityType,
    entityId: campaignEntity?.entityId,
    metadataObj: {
      http_status: 200,
      logical_status: 202,
      recorded: false,
      retryable: false,
      reason,
      status_raw: input.normalizedStatus.statusRaw ?? null,
      mode: statusMode,
      conversion_id: input.body.conversionId,
      click_id: rawClickId.slice(0, 256),
      payout: input.payout,
      revenue: input.revenue,
      currency: input.currency,
    },
  });
  if (statusMode === "warn") {
    console.warn("[postback] ignored untrained status", {
      reason,
      statusRaw: input.normalizedStatus.statusRaw ?? null,
      conversionId: input.body.conversionId,
    });
  }
  return c.json(
    {
      ok: true,
      status: 200,
      ignored: reason,
      message:
        reason === "missing_status"
          ? "Postback received but ignored because status parameter is missing."
          : `Postback received but ignored because status '${input.normalizedStatus.statusRaw ?? ""}' is not configured.`,
    },
    200,
  );
}

/** 允许同一点击多次触发的非一次性转化类型：缺 tid 时生成唯一随机键，避免覆盖历史复购/续费/充值。 */
const REPEATABLE_MISSING_TID_TYPES = new Set(["rebill", "deposit", "upsell", "recurring", "subscription", "renewal"]);

export async function resolveConversionId(
  clickId: string,
  existingTid: string | undefined,
  status: string | undefined,
  conversionType?: string,
): Promise<string> {
  if (existingTid) return existingTid;
  const statusKey = (status ?? "unknown").trim().toLowerCase() || "unknown";
  const typeKey = (conversionType ?? "").trim().toLowerCase();
  const isRepeatable = REPEATABLE_MISSING_TID_TYPES.has(typeKey) || REPEATABLE_MISSING_TID_TYPES.has(statusKey);
  console.warn({
    event: "postback_missing_tid",
    clickId,
    status: statusKey,
    conversionType: typeKey || null,
    strategy: isRepeatable ? "uuid" : "deterministic",
  });
  if (isRepeatable) {
    const suffix = crypto.randomUUID();
    const derived = `auto:${clickId}:${statusKey}:${suffix}`;
    return derived.length <= 128
      ? derived
      : `auto:${(await sha256Hex(`${clickId}:${statusKey}`)).slice(0, 24)}:${suffix}`;
  }
  const derived = `auto:${clickId}:${statusKey}`;
  return derived.length <= 128 ? derived : `auto:${(await sha256Hex(`${clickId}:${statusKey}`)).slice(0, 40)}`;
}

async function maybeEnqueuePostback(
  c: Context<{ Bindings: Env }>,
  env: Env,
  input: ParsedPostbackInput,
  rawClickId: string,
  authNetworkId: string | undefined,
  sourceIp: string,
  requestUrl: URL,
  delaySecondsOverride?: number,
): Promise<Response | null> {
  if (!rawClickId.trim() || !isPostbackQueueModeEnabled(env)) return null;
  const payload = buildPostbackQueuePayload({
    clickId: rawClickId,
    conversionId: input.body.conversionId,
    status: input.normalizedStatus.status ?? input.body.status,
    payout: input.payout,
    revenue: input.revenue,
    currency: input.currency,
    authNetworkId,
    sourceIp,
    rawQuery: requestUrl.search ? requestUrl.search.slice(1) : undefined,
  });
  const result = await tryEnqueuePostbackIngest(env, payload, { delaySeconds: delaySecondsOverride });
  if (!result.enqueued) return null;
  return c.json(
    {
      ok: true,
      status: 200,
      queued: true,
      messageId: result.messageId,
      delaySeconds: result.delaySeconds,
    },
    200,
  );
}

function extractSourceIp(c: Context<{ Bindings: Env }>): string {
  return c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/** Handles `GET`, `POST`, and `HEAD` requests on `/api/postback`. */
export async function handlePostback(c: Context<{ Bindings: Env }>): Promise<Response> {
  const env = c.env;
  const method = c.req.method;
  if (method === "HEAD" || method === "OPTIONS") return c.body(null, 200);

  const requestUrl = new URL(c.req.url);
  const sourceIp = extractSourceIp(c);
  const responders = createPostbackResponders(c, method, requestUrl, sourceIp);

  const auth = await authenticatePostbackRequest(c, requestUrl, sourceIp, responders);
  if (!auth.ok) return auth.response;

  const runtime = await loadRuntimeSettings(env);
  const parsed = await parsePostbackInput(c, method, requestUrl, runtime, auth.authEntity, responders);
  if (!parsed.ok) return parsed.response;

  const { body, normalizedStatus } = parsed.data;
  const rawClickId = body.clickId ?? "";
  const queuedResponse = await maybeEnqueuePostback(
    c,
    env,
    parsed.data,
    rawClickId,
    auth.authNetworkId ?? undefined,
    sourceIp,
    requestUrl,
    runtime?.system?.postbackQueueDelaySeconds,
  );
  if (queuedResponse) return queuedResponse;

  const attributionResult = await resolvePostbackClickAttribution(
    env,
    rawClickId,
    body.conversionId ?? "",
    auth.authEntity,
    responders,
  );
  if (!attributionResult.ok) return attributionResult.response;

  const { clickPayload } = attributionResult;
  const campaignEntity = clickPayload.campaignId
    ? { entityType: "campaign_id", entityId: clickPayload.campaignId }
    : auth.authEntity;

  const ignoredResponse = await rejectUnrecognizedStatus(c, env, parsed.data, rawClickId, campaignEntity, responders);
  if (ignoredResponse) return ignoredResponse;

  body.conversionId = await resolveConversionId(
    clickPayload.clickId,
    body.conversionId,
    normalizedStatus.status,
    body.conversionType,
  );

  const settledResult = await settlePostbackConversion(
    env,
    parsed.data,
    clickPayload,
    auth.authNetworkId,
    campaignEntity,
    runtime,
    responders,
  );
  if (!settledResult.ok) return settledResult.response;

  return persistPostbackAndScheduleEffects(
    c,
    settledResult.settled,
    body.conversionId,
    clickPayload,
    auth.authEntity,
    campaignEntity,
    runtime,
    responders,
  );
}
