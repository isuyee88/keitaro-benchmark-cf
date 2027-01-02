/**
 * Thin barrel and Hono router mount for the `/c/:token` click tracking endpoint.
 *
 * @module routes/click
 */

import { Hono } from "hono";
import type { Ct3TokenPayload, Env } from "../types";
import { normalizeEntityAlias } from "../../shared/entity-alias";
import { createCt3 } from "../lib/ct3";
import { resolveCampaignIdByAliasCached } from "../lib/campaign-alias";
import { readLandingEntryBundleCached } from "../lib/landing-entry-bundle";
import { liveConfigCacheTtlSeconds } from "../lib/live-config-cache";
import { getRuntimeTunablesDebug, preloadRuntimeTunables } from "../lib/runtime-tunables";
import { resolveClickCost, resolvePrivacyCollectionAllowed } from "../lib/click-route-helpers";
import {
  clickPhaseSegments,
  collectClickMark,
  collectClickSpan,
  d7ZeroSignal,
  formatClickServerTiming,
  type ClickPhaseSegments,
  type D7ZeroCtx,
} from "../lib/click-telemetry";
import { executeClick } from "./click/execute";
import { resetFlowCapExhaustedMemo } from "./click/flow-cap";
import type { ClickDecisionInfo, ClickExecutionOptions, ClickExecutionRequest } from "./click/types";

const ct3 = createCt3();

export {
  clickPhaseSegments,
  collectClickMark,
  collectClickSpan,
  d7ZeroSignal,
  executeClick,
  resetFlowCapExhaustedMemo,
  resolveClickCost,
  resolvePrivacyCollectionAllowed,
  type ClickDecisionInfo,
  type ClickExecutionOptions,
  type ClickExecutionRequest,
  type ClickPhaseSegments,
  type D7ZeroCtx,
};

/**
 * Hono router handling `/c/:token` click tracking requests and Server-Timing instrumentation.
 */
export const click = new Hono<{ Bindings: Env }>();

click.use("*", async (c, next) => {
  await next();
  const value = formatClickServerTiming(c);
  if (!value) return;
  try {
    c.res.headers.append("Server-Timing", value);
  } catch {
    /* 响应头不可变时（例如资产响应）放弃附加，不影响业务响应。 */
  }
});

click.get("/:token", async (c) => {
  const token = c.req.param("token");
  const env = c.env;
  const defer = (task: Promise<unknown>) => {
    try {
      c.executionCtx?.waitUntil(task);
    } catch {
      /* 测试环境无 executionCtx：保持 fire-and-forget。 */
    }
  };
  preloadRuntimeTunables(env.FLAGS, {
    flagKey: env.RUNTIME_TUNABLES_FLAG_KEY,
    defer,
  });
  collectClickSpan(c, `cfg-ttl:${liveConfigCacheTtlSeconds(env)}`, 0);
  const tunDebug = getRuntimeTunablesDebug();
  if (tunDebug) collectClickSpan(c, `tun-debug:${tunDebug}`, 0);

  if (/^[1-9]\d*$/.test(token) && Number.isSafeInteger(Number(token))) {
    if (!env.DB) {
      const status = ["prod", "staging"].includes(env.ENVIRONMENT) ? 503 : 404;
      return c.json({ ok: false, status }, status);
    }
    return executeClick(
      c,
      {
        clickId: crypto.randomUUID(),
        campaignId: token,
        offerId: "",
        sourceId: "",
        flowId: "",
        landingId: "",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      { publicCampaignEntry: true },
    );
  }

  if (!token.startsWith("ct3.") && normalizeEntityAlias(token) && env.DB) {
    const reqUrl = new URL(c.req.url);
    const reqHost = (c.req.header("host") ?? reqUrl.hostname).toLowerCase().split(":")[0] ?? "";
    const cf = (c.req.raw as Request & { cf?: { continent?: string; colo?: string } }).cf;
    const bundleTarget = {
      alias: token,
      host: reqHost,
      allowAnyDomainFallback: true,
      cacheBase: reqUrl.origin,
      continent: cf?.continent,
      colo: cf?.colo,
    };
    const preloadedBundle = await readLandingEntryBundleCached(env, bundleTarget, defer).catch(() => null);
    const resolvedId =
      preloadedBundle?.campaignId ??
      (await resolveCampaignIdByAliasCached(env, token, reqHost, {
        allowAnyDomainFallback: true,
        cacheBase: reqUrl.origin,
        defer,
        continent: cf?.continent,
        colo: cf?.colo,
      }).catch(() => null));
    if (resolvedId) {
      return executeClick(
        c,
        {
          clickId: crypto.randomUUID(),
          campaignId: resolvedId,
          offerId: "",
          sourceId: "",
          flowId: "",
          landingId: "",
          variant: "",
          issuedAt: new Date().toISOString(),
        },
        {
          publicCampaignEntry: true,
          ...(preloadedBundle ? { preloadedBundle } : { aliasBundleTarget: bundleTarget }),
        },
      );
    }
  }

  const entryPayload: Ct3TokenPayload | null = await ct3.verify(
    token,
    env.CLICK_TOKEN_SECRET,
    env.CLICK_TOKEN_SECRET_PREVIOUS,
  );
  if (!entryPayload) {
    return c.json({ ok: false, status: 422 }, 422);
  }
  return executeClick(c, entryPayload);
});
