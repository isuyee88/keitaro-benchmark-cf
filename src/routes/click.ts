// 点击热路径：GET /c/:token —— 验签 → 去重(DO) → 写 AE → 302 到 offer URL。
// token 只携 offerId 引用；目标 URL 仅从 offers 表（KV 缓存）alias→URL 映射解析。
import { Hono } from "hono";
import type { Env, Ct3TokenPayload } from "../types";
import { createCt3 } from "../lib/ct3";
import { buildOfferRedirectUrl } from "../lib/click-url";
import { writeClickDataPoint, type ClickAnalyticsRow } from "../lib/ae";
import { extractDimensions, isLikelyBot } from "../lib/dimensions";
import { campaignConfigKey, normalizeSourceId, type CampaignConfig } from "../lib/campaign-config";
// Workers 运行时内建全局 performance（web 标准），无需 node:perf_hooks。

const ct3 = createCt3();

interface OfferRecord {
  offerId: string;
  alias: string;
  url: string;
  campaignId: string;
}

// KV 缓存键：全量 offer 配置（alias→{url, offerId, campaignId}）。M2 由 seed 脚本预置。
function cacheKeyForOffer(offerId: string): string {
  return `offer:${offerId}`;
}

async function loadOffer(env: Env, offerId: string): Promise<OfferRecord | null> {
  const raw = await env.DOMAIN_CONFIG_CACHE.get(cacheKeyForOffer(offerId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as OfferRecord;
  } catch {
    return null;
  }
}

/** Campaign 点击配置（默认 source）。未配置/缓存缺失均返回 null，点击照常放行。 */
async function loadCampaignConfig(env: Env, campaignId: string): Promise<CampaignConfig | null> {
  if (!campaignId) return null;
  const raw = await env.DOMAIN_CONFIG_CACHE.get(campaignConfigKey(campaignId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CampaignConfig;
  } catch {
    return null;
  }
}

// 简单 UA 粗判 bot（M2 留空/轻量；M3 可由参数映射强化）。
export const click = new Hono<{ Bindings: Env }>();

click.get("/:token", async (c) => {
  const token = c.req.param("token");
  const env = c.env;
  // 源站侧热路径计时：Server-Timing header 回报 worker 自身处理耗时（隔离代理/边缘往返）。
  // M3.2 云端实测判据 p100<300ms 以此为口径（回源测）。见 ops/scripts/dev/hit-click-cloud.mjs。
  const t0 = performance.now();

  // 1) 验签（失败统一 422，不回显原因）
  const payload: Ct3TokenPayload | null = await ct3.verify(token, env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS);
  if (!payload) {
    // 签名错/过期/格式错一律 422
    return c.json({ ok: false, status: 422 }, 422);
  }

  // 2) 解析 offer（KV 缓存配置）与 campaign 默认 source（并行，均只读一次）。
  //    alias 无映射/查不到 → 404/422 明确失败（防空跳）；campaign 配置缺失不影响放行。
  const [offer, campaignCfg] = await Promise.all([
    loadOffer(env, payload.offerId),
    loadCampaignConfig(env, payload.campaignId),
  ]);
  if (!offer || !offer.url) {
    return c.json({ ok: false, status: 404 }, 404);
  }

  // 3) 去重判定（DO，campaignId 分片；单写者串行化并发双击）
  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "0.0.0.0";
  const ua = c.req.header("user-agent") || "";
  const id = env.UNIQUE_DO.idFromName(payload.campaignId);
  const stub = env.UNIQUE_DO.get(id) as unknown as { isUnique(ip: string, ua: string): Promise<{ isUnique: boolean; dupe: string }> };
  const { isUnique, dupe } = await stub.isUnique(ip, ua);

  // 4) 写 AE（非阻塞，不 await）。维度从边缘请求补全（country/device/os/browser/sub_id）。
  //    clickId 必须每击新建：入站 token 的 clickId 只是签发占位，复用会让明细/归因串号。
  const clickId = crypto.randomUUID();
  const ts = new Date().toISOString();
  const clickToken = await ct3.sign({ ...payload, clickId, issuedAt: ts }, env.CLICK_TOKEN_SECRET);
  const dims = extractDimensions(
    ua,
    (c.req.raw as Request & { cf?: { country?: string } }).cf?.country,
    new URL(c.req.url),
    c.req.header("referer") || ""
  );
  const row: ClickAnalyticsRow = {
    campaignId: payload.campaignId,
    clickId,
    offerId: payload.offerId,
    flowId: payload.flowId,
    landingId: payload.landingId,
    // F2 优先级：查询参数 > token 绑定 > campaign 默认 source > 空串。
    // 非法值策略：控制字符剥离、trim、截断 128；不做存在性校验（热路径不读 D1），
    // 未知 ID 原样入 AE b5，由报表/对账暴露，而不是静默丢弃。
    sourceId: dims.sourceId || normalizeSourceId(payload.sourceId) || normalizeSourceId(campaignCfg?.defaultSourceId) || "",
    subId: dims.subId,
    country: dims.country,
    device: dims.device,
    os: dims.os,
    browser: dims.browser,
    isBot: isLikelyBot(ua) ? "1" : "0",
    referrer: dims.referrer,
    ts,
    isUnique: isUnique ? 1 : 0,
    cost: 0,
    revenue: 0,
  };
  writeClickDataPoint(env.CLICK_AE, row);

  // 5) 附 cookie 佐证（不改变判重；仅写身份 cookie 供 M3 报表佐证）
  // Set-Cookie 记录访客身份；本轮不入 DO，只经 AE 预留槽佐证。
  const cookieVal = `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`;
  c.header("Set-Cookie", cookieVal);

  // 6) 302 到目标（仅来自 offers 表映射，绝不由 client 提供 URL）。
  //    每击新签的 clickToken 作为 subid 交给下游，postback 用它回查本次点击。
  const workerMs = performance.now() - t0;
  c.header("Server-Timing", `worker;dur=${workerMs.toFixed(1)}`);
  return c.redirect(buildOfferRedirectUrl(offer.url, clickToken), 302);
});