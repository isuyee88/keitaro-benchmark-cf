import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Env } from "../../types";
import { compileBundleFromLiveConfig } from "../../lib/click-kernel-canary";
import { clickKernelBundleKey, parseCanaryCampaignIds, publishClickKernelBundle } from "../../lib/click-kernel-store";
import { loadLiveClickConfig } from "../../lib/live-click-config";
import { contentWriteTtlSeconds, invalidateConfigForEntity } from "../../lib/live-config-cache";
import { v1Err, v1Ok } from "../../lib/v1-contracts";
import type { V1Adapters } from "../../lib/v1-ports";
import { readRuntimeConfigState } from "../../lib/v1-runtime-config";
import { executeIdempotentWrite, parseWriteHeaders } from "../../lib/v1-write-guard";
import { elapsedMs, finalizeIdempotentV1Outcome, finalizeV1Response, nowMs, recordAuthStage } from "./http-helpers";

export async function handleCanaryHealth(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/health/canary";

  const qStart = nowMs();
  const rc = await readRuntimeConfigState(c.env.DOMAIN_CONFIG_CACHE);
  adapters.telemetry.recordStage("query", elapsedMs(qStart));

  const meta = c.env.CF_VERSION_METADATA;
  return finalizeV1Response(c, {
    route,
    status: 200,
    body: v1Ok(
      {
        environment: c.env.ENVIRONMENT ?? "production",
        cloudflareVersion: {
          id: meta?.id ?? null,
          tag: meta?.tag ?? null,
          timestamp: meta?.timestamp ?? null,
        },
        clickKernel: {
          mode: String(c.env.CLICK_KERNEL_MODE ?? "off")
            .trim()
            .toLowerCase(),
          canaryCampaigns: parseCanaryCampaignIds(c.env.CLICK_KERNEL_CANARY_CAMPAIGNS),
          blockedOffers: parseCanaryCampaignIds(c.env.CLICK_KERNEL_BLOCKED_OFFERS),
        },
        slo: {
          clickP95Ms: rc.values.SLO_CLICK_P95_MS,
          cacheHitPct: rc.values.SLO_CACHE_HIT_PCT,
        },
      },
      { requestId, telemetryStages: adapters.telemetry.getStages() },
    ),
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
  });
}

async function publishCompiledBundle(
  c: Context<{ Bindings: Env }>,
  campaignId: string,
  headers: ReturnType<typeof parseWriteHeaders> & { ok: true },
) {
  const live = await loadLiveClickConfig(c.env.DB, campaignId, "primary");
  if (!live) return null;
  const epoch = crypto.randomUUID().slice(0, 12);
  const bundle = compileBundleFromLiveConfig(campaignId, epoch, live);
  const bundleKey = clickKernelBundleKey(epoch, campaignId);
  const outcome = await executeIdempotentWrite(c.env.DB, {
    headers: headers.headers,
    method: "POST",
    path: `/api/v1/bundles/${campaignId}/publish`,
    payload: { campaignId },
    plan: () => ({
      statusCode: 200,
      responseBody: {
        dryRun: headers.headers.dryRun,
        campaignId,
        epoch,
        bundleKey,
        flowCount: bundle.flows.length,
        offerCount: Object.keys(bundle.offers).length,
      },
      statements: [],
      revisions: [
        {
          entityType: "campaign",
          entityId: campaignId,
          action: "v1_bundle_publish",
          before: null,
          after: { epoch, bundleKey, flowCount: bundle.flows.length },
          actorTrace: headers.headers.actorTrace,
        },
      ],
    }),
  });
  return { bundle, outcome };
}

export async function handleBundlePublish(c: Context<{ Bindings: Env }>, adapters: V1Adapters): Promise<Response> {
  const startedAt = nowMs();
  const authMs = recordAuthStage(c, adapters.telemetry);
  const requestId = crypto.randomUUID();
  const route = "/api/v1/bundles/:campaignId/publish";

  const headerRes = parseWriteHeaders(c);
  if (!headerRes.ok) {
    return finalizeV1Response(c, {
      route,
      status: headerRes.status as ContentfulStatusCode,
      body: v1Err(headerRes.code, headerRes.error),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
    });
  }
  const campaignId = (c.req.param("campaignId") ?? "").trim();
  if (!campaignId) {
    return finalizeV1Response(c, {
      route,
      status: 400,
      body: v1Err("invalid_campaign_id", "Missing campaignId"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: headerRes.headers.actorTrace,
    });
  }

  const commitStart = nowMs();
  const res = await publishCompiledBundle(c, campaignId, headerRes);
  adapters.telemetry.recordStage("commit", elapsedMs(commitStart));
  if (!res) {
    return finalizeV1Response(c, {
      route,
      status: 404,
      body: v1Err("not_found", "Campaign not found or inactive"),
      startedAt,
      authMs,
      telemetry: adapters.telemetry,
      actorTrace: headerRes.headers.actorTrace,
    });
  }

  return finalizeIdempotentV1Outcome(c, {
    route,
    requestId,
    startedAt,
    authMs,
    telemetry: adapters.telemetry,
    actorTrace: headerRes.headers.actorTrace,
    outcome: res.outcome,
    onCommitted: async () => {
      if (c.env.DOMAIN_CONFIG_CACHE) {
        const ttl = contentWriteTtlSeconds(c.env);
        await publishClickKernelBundle(c.env.DOMAIN_CONFIG_CACHE, res.bundle, ttl).catch(() => false);
        // `campaigns` 是 affectedCampaignIds 支持的定向实体；旧值单数 "campaign" 会落入
        // entity-unsupported → 保守全局 bump，使每次 bundle 发布都清空全站版本（#1511 评论核实）。
        await invalidateConfigForEntity(c.env, "campaigns", campaignId, "v1").catch(() => {});
      }
    },
  });
}
