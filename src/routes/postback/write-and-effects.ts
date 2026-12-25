/**
 * Atomic conversion persistence, capacity cache writeback, and `waitUntil` outbound/context effects.
 *
 * @module routes/postback/write-and-effects
 */

import type { Context } from "hono";

import { batchInsertAdminLogs, postbackResultsToLogs } from "../../lib/admin-logs";
import { buildCapacityWritebackFromDb, writeCapacityCache } from "../../lib/capacity-cache-writeback";
import { drainConversionContexts } from "../../lib/conversion-context";
import { backfillConversionDimensions } from "../../lib/conversion-dimensions-backfill";
import { AttributionConflictError, writePostbackConversion, type ConversionRecord } from "../../lib/conversions";
import { clickRawContextMode } from "../../lib/env-tuning";
import { configuredCapiSecretEnv } from "../../lib/postback-outbox-capi";
import { drainPostbackOutbox } from "../../lib/postback-outbox";
import { createAeMacroContextResolver } from "../../lib/click-macro-context-ae";
import type { Ct3TokenPayload, Env } from "../../types";
import type { SettledPostbackPayload } from "./settlement";
import type { PostbackEntityRef, PostbackResponders, PostbackRuntimeSettings } from "./types";

async function scheduleCapacityWriteback(
  c: Context<{ Bindings: Env }>,
  env: Env,
  rec: ConversionRecord,
  inserted: boolean,
  changes: number,
): Promise<void> {
  if ((!inserted && changes <= 0) || !rec.offerId) return;
  try {
    const snap = await buildCapacityWritebackFromDb(env.DB, rec.offerId, rec);
    if (!snap) return;
    const task = writeCapacityCache(env, rec.offerId, snap, new URL(c.req.url).origin).catch(() => {});
    try {
      c.executionCtx.waitUntil(task);
    } catch {
      /* app.request 测试无 executionCtx */
    }
  } catch {
    /* 写回不影响转化提交 */
  }
}

/**
 * 单路径转化上下文水合：优先从 CLICK_CONTEXT_DO 拉取并同步维度；
 * 仅在 DO 未能解析（resolved === 0 或抛错）时才回退至 AE 维度回填，避免并行重复查 AE 与写 D1。
 */
export async function hydrateConversionContext(
  env: Env,
  rec: Pick<ConversionRecord, "campaignId" | "clickId" | "conversionId">,
  runtime: Pick<PostbackRuntimeSettings, "privacy" | "privacySnapshotConfirmed">,
  deps: {
    drainContexts?: typeof drainConversionContexts;
    backfillDimensions?: typeof backfillConversionDimensions;
  } = {},
): Promise<"do" | "ae"> {
  const drain = deps.drainContexts ?? drainConversionContexts;
  const backfill = deps.backfillDimensions ?? backfillConversionDimensions;
  const skipDo = clickRawContextMode(env) === "off" || (!deps.drainContexts && !env.CLICK_CONTEXT_DO);
  if (!skipDo) {
    try {
      const summary = await drain(env, {
        limit: 1,
        campaignId: rec.campaignId,
        clickId: rec.clickId,
        allowCollectingData: runtime.privacy.allowCollectingData && runtime.privacySnapshotConfirmed === true,
      });
      if (summary.resolved > 0) return "do";
    } catch {
      console.warn({ event: "conversion-context", error: "resolution-unavailable" });
    }
  }
  try {
    await backfill(env, { conversionId: rec.conversionId });
  } catch (error: unknown) {
    console.warn({ event: "conversion-dimensions-backfill", error: String(error) });
  }
  return "ae";
}

function schedulePostbackWaitUntilTasks(
  c: Context<{ Bindings: Env }>,
  env: Env,
  rec: ConversionRecord,
  runtime: PostbackRuntimeSettings,
): void {
  const deliver = async () => {
    try {
      const capiEnv = configuredCapiSecretEnv(env);
      const drained = await drainPostbackOutbox(env.DB, {
        conversionId: rec.conversionId,
        maxItems: 3,
        timeoutMs: Math.min(runtime.main.s2sTimeoutSeconds * 1000, 5000),
        budgetMs: 10000,
        macroContextFallback: createAeMacroContextResolver(env),
        ...(capiEnv ? { capiEnv } : {}),
      });
      const logs = postbackResultsToLogs(drained.results);
      if (logs.length > 0) await batchInsertAdminLogs(env.DB, logs);
    } catch {
      console.warn({ event: "postback_async_delivery_failed" });
    }
  };
  try {
    c.executionCtx.waitUntil(deliver());
    c.executionCtx.waitUntil(hydrateConversionContext(env, rec, runtime));
  } catch {
    /* Unit/non-Worker adapter: Cron owns delivery. */
  }
}

async function logInboundAccepted(
  responders: PostbackResponders,
  rec: ConversionRecord,
  rawConversionId: string,
  clickPayload: Ct3TokenPayload,
  authEntity: PostbackEntityRef | undefined,
  destinationUrls: string[],
  writeResult: { inserted: boolean; changes: number; attribution: string },
): Promise<void> {
  await responders.recordInboundLog({
    action: "inbound_ok",
    status: 200,
    entityType: rec.campaignId ? "campaign_id" : authEntity?.entityType,
    entityId: rec.campaignId || authEntity?.entityId,
    metadataObj: {
      http_status: 200,
      logical_status: 200,
      recorded: true,
      retryable: false,
      click_id: clickPayload.clickId,
      conversion_id: rawConversionId,
      destination_urls: destinationUrls,
      status: rec.status ?? null,
      status_raw: rec.statusRaw ?? null,
      payout: rec.payout ?? null,
      revenue: rec.revenue ?? null,
      currency: rec.currency ?? null,
      inserted: writeResult.inserted,
      changes: writeResult.changes,
      attribution: writeResult.attribution,
    },
  });
}

/** Writes the settled conversion atomically to D1, schedules async side effects, and returns the HTTP response. */
export async function persistPostbackAndScheduleEffects(
  c: Context<{ Bindings: Env }>,
  settled: SettledPostbackPayload,
  rawConversionId: string,
  clickPayload: Ct3TokenPayload,
  authEntity: PostbackEntityRef | undefined,
  campaignEntity: PostbackEntityRef | undefined,
  runtime: PostbackRuntimeSettings,
  responders: PostbackResponders,
): Promise<Response> {
  const env = c.env;
  const { rec, requests, destinationUrls } = settled;
  try {
    const skipContextJob = clickRawContextMode(env) === "off";
    const { inserted, changes, attribution, transitionRejected, currentStatus } = skipContextJob
      ? await writePostbackConversion(env.DB, rec, requests, runtime.conversionTypes, { skipContextJob: true })
      : await writePostbackConversion(env.DB, rec, requests, runtime.conversionTypes);
    if (transitionRejected) {
      return responders.rejectWith200(
        400,
        `illegal conversion status transition: ${currentStatus} -> ${rec.status}`,
        `Illegal conversion status transition: ${currentStatus} -> ${rec.status}.`,
        {
          click_id: rec.clickId,
          conversion_id: rawConversionId,
          current_status: currentStatus,
          next_status: rec.status,
        },
        campaignEntity,
      );
    }

    await scheduleCapacityWriteback(c, env, rec, inserted, changes);

    await logInboundAccepted(responders, rec, rawConversionId, clickPayload, authEntity, destinationUrls, {
      inserted,
      changes,
      attribution,
    });
    schedulePostbackWaitUntilTasks(c, env, rec, runtime);

    return c.json({
      ok: true,
      status: 200,
      meta: {
        conversionId: rawConversionId,
        clickId: clickPayload.clickId,
        campaignId: rec.campaignId,
        inserted,
        changes,
        attribution,
      },
    });
  } catch (e: unknown) {
    if (e instanceof AttributionConflictError) {
      return responders.rejectWith200(
        409,
        "conversion attribution conflict",
        "Conversion attribution conflict: this conversion belongs to a different click.",
        { click_id: rec.clickId, conversion_id: rawConversionId },
        campaignEntity,
      );
    }
    return responders.failServer(
      502,
      "conversion write unavailable",
      { click_id: rec.clickId, conversion_id: rawConversionId },
      campaignEntity,
    );
  }
}
