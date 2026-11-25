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

const simulateSchema = z.object({
  campaignId: z.string().regex(/^[1-9]\d{0,31}$/),
  ip: z.string().trim().min(1).max(64),
  userAgent: z.string().max(1024).optional(),
  referrer: z.string().max(2048).optional(),
  language: z.string().max(128).optional(),
});

export const simulate = new Hono<{ Bindings: Env }>();

simulate.post("/", async (c) => {
  noStore(c);
  const parsed = simulateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, error: "invalid simulate payload" }, 400);
  const { campaignId, ip, userAgent, referrer, language } = parsed.data;
  if (!ipaddr.isValid(ip)) return c.json({ ok: false, error: "invalid IP address" }, 400);

  const headers = new Headers();
  headers.set("user-agent", userAgent || DEFAULT_USER_AGENT);
  headers.set("cf-connecting-ip", "127.0.0.1");
  if (referrer) headers.set("referer", referrer);
  if (language) headers.set("accept-language", language);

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
        input: { url: new URL(`https://simulate.invalid/c/${campaignId}`), headers, cf: undefined, ip },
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
    result: {
      httpStatus: response.status,
      destination: response.headers.get("location"),
      flowId: captured.decision?.flowId ?? null,
      offerId: captured.decision?.offerId ?? null,
      landingId: captured.decision?.landingId ?? null,
      clickId: captured.decision?.clickId ?? null,
      type: captured.decision?.type ?? null,
      isBot: captured.decision?.isBot ?? null,
      unique: captured.decision?.unique ?? null,
      streamUnique: captured.decision?.streamUnique ?? null,
      globalUnique: captured.decision?.globalUnique ?? null,
      reputation: captured.reputation,
      // Click API asserted IP 没有 request.cf，ASN 类名单不参与本次判断。
      asnEvaluated: false,
    },
  });
});
