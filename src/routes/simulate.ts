// simulate.ts —— Admin Simulate traffic：用指定 IP/UA 走完整点击决策链（dry-run，不产生统计/名额副作用）。
// 对齐 Keitaro 的模拟流量用途：验证某类流量会被路由到哪个 Flow/Offer、命中 404 还是跳转。
import { Hono } from "hono";
import * as ipaddr from "ipaddr.js";
import { z } from "zod";

import type { Env } from "../types";
import type { IpReputation } from "../../shared/ip-reputation";
import { noStore } from "../lib/cache";
import { executeClick, type ClickDecisionInfo } from "./click";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// #530：模拟器单值字段的受限参数边界（单值、键名/长度/总数受限）。
export const MAX_SIM_PARAMS = 100;
export const SIM_PARAM_VALUE_MAX = 2048;
const SIM_PARAM_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface SimulateRoutingFields {
  source?: string;
  keyword?: string;
  subId1?: string;
  parameters?: Record<string, string>;
}

/** 构造模拟点击 URL：parameters 先写、显式单值字段后写（显式键覆盖同名参数，避免冲突歧义）。 */
export function buildSimulateUrl(campaignId: string, fields: SimulateRoutingFields): URL {
  const url = new URL(`https://simulate.invalid/c/${campaignId}`);
  for (const [key, value] of Object.entries(fields.parameters ?? {})) {
    url.searchParams.set(key, value);
  }
  if (fields.source) url.searchParams.set("source", fields.source);
  if (fields.keyword) url.searchParams.set("keyword", fields.keyword);
  if (fields.subId1) url.searchParams.set("sub_id_1", fields.subId1);
  return url;
}

const simulateSchema = z
  .object({
    campaignId: z.string().regex(/^[1-9]\d{0,31}$/),
    ip: z.string().trim().min(1).max(64),
    userAgent: z.string().max(1024).optional(),
    referrer: z.string().max(2048).optional(),
    language: z.string().max(128).optional(),
    // #530：对齐 Keitaro 模拟输入的单值字段（Source/Keyword/Sub ID 1/Parameters）。
    source: z.string().trim().max(128).optional(),
    keyword: z.string().trim().max(512).optional(),
    subId1: z.string().trim().max(128).optional(),
    parameters: z.record(z.string(), z.string()).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.parameters !== undefined && Array.isArray(value.parameters)) {
      ctx.addIssue({ code: "custom", path: ["parameters"], message: "parameters must be an object" });
      return;
    }
    const params = value.parameters ?? {};
    const keys = Object.keys(params);
    if (keys.length > MAX_SIM_PARAMS) {
      ctx.addIssue({
        code: "custom",
        path: ["parameters"],
        message: `parameters: at most ${MAX_SIM_PARAMS} entries`,
      });
    }
    for (const k of keys) {
      if (!SIM_PARAM_KEY_RE.test(k)) {
        ctx.addIssue({ code: "custom", path: ["parameters", k], message: "invalid parameter name" });
      }
      if (params[k].length > SIM_PARAM_VALUE_MAX) {
        ctx.addIssue({ code: "custom", path: ["parameters", k], message: "parameter value too long" });
      }
    }
  });

interface SimulateCaptures {
  decision: ClickDecisionInfo | null;
  reputation: IpReputation | null;
}

/** 决策字段快照：null 决策 → 全 null；否则逐字段平铺（避免 ?./?? 的复杂度计数，语义不变）。 */
function clickDecisionSnapshot(d: ClickDecisionInfo | null): {
  flowId: string | null;
  offerId: string | null;
  landingId: string | null;
  clickId: string | null;
  type: string | null;
  isBot: boolean | null;
  unique: boolean | null;
  streamUnique: boolean | null;
  globalUnique: boolean | null;
} {
  if (!d) {
    return {
      flowId: null,
      offerId: null,
      landingId: null,
      clickId: null,
      type: null,
      isBot: null,
      unique: null,
      streamUnique: null,
      globalUnique: null,
    };
  }
  return {
    flowId: d.flowId,
    offerId: d.offerId,
    landingId: d.landingId,
    clickId: d.clickId,
    type: d.type,
    isBot: d.isBot,
    unique: d.unique,
    streamUnique: d.streamUnique,
    globalUnique: d.globalUnique,
  };
}

/** 模拟响应 payload：httpStatus/destination + 决策快照 + 声誉（ASN 类名单不参与，模拟为点击 API 断言 IP）。 */
function buildSimulateResult(response: Response, captured: SimulateCaptures): Record<string, unknown> {
  return {
    httpStatus: response.status,
    destination: response.headers.get("location"),
    ...clickDecisionSnapshot(captured.decision),
    reputation: captured.reputation,
    // Click API 断言 IP 没有 request.cf，ASN 类名单不参与本次判断。
    asnEvaluated: false,
  };
}

export const simulate = new Hono<{ Bindings: Env }>();

simulate.post("/", async (c) => {
  noStore(c);
  const parsed = simulateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, error: "invalid simulate payload" }, 400);
  const { campaignId, ip, userAgent, referrer, language, source, keyword, subId1, parameters } = parsed.data;
  if (!ipaddr.isValid(ip)) return c.json({ ok: false, error: "invalid IP address" }, 400);

  const headers = new Headers();
  headers.set("user-agent", userAgent || DEFAULT_USER_AGENT);
  headers.set("cf-connecting-ip", "127.0.0.1");
  if (referrer) headers.set("referer", referrer);
  if (language) headers.set("accept-language", language);
  // #530：Source/Keyword/Sub ID 1/Parameters 落入模拟 URL 查询参数，复用标准点击解析与 Flow 过滤。
  const simUrl = buildSimulateUrl(campaignId, { source, keyword, subId1, parameters });

  const captured: { decision: ClickDecisionInfo | null; reputation: IpReputation | null } = {
    decision: null,
    reputation: null,
  };
  let response: Response;
  try {
    response = await executeClick(
      c,
      {
        clickId: crypto.randomUUID(),
        campaignId,
        offerId: "",
        flowId: "",
        landingId: "",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      {
        publicCampaignEntry: true,
        dryRun: true,
        input: { url: simUrl, headers, cf: undefined, ip },
        onDecision: (value) => {
          captured.decision = value;
        },
        onReputation: (value) => {
          captured.reputation = value;
        },
      },
    );
  } catch (error) {
    console.error({ event: "simulate_failed", error: error instanceof Error ? error.message : String(error) });
    return c.json({ ok: false, error: "simulation failed" }, 500);
  }

  // 模拟不得把浏览器的访问者 cookie 带回管理端；决策已通过 JSON 暴露。
  c.header("location", undefined);
  c.header("set-cookie", undefined);
  c.header("server-timing", undefined);

  return c.json({
    ok: true,
    result: buildSimulateResult(response, captured),
  });
});
