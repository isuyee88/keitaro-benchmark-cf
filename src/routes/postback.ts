// Postback（转化回传）端点：POST /api/postback —— M4 落真表。
// 鉴权：POSTBACK_KEY 共享密钥（header `x-postback-key`|`authorization`，用户拍板方案 A）。
// 幂等：conversions.conversion_id 唯一键，`INSERT ... ON CONFLICT(conversion_id) DO NOTHING`
//       （重复 postback → changes=0 → inserted:false，90-PLAN §T04）。
// 点击只进 AE、转化只进 D1（职责铁律，db-plan §4）；非阻塞高扇出由后端幂等承载。
import { Hono } from "hono";
import type { Env } from "../types";
import { createCt3 } from "../lib/ct3";
import { normalizeCurrency, parseMoney } from "../lib/conversion-input";
import { writeConversion, type ConversionRecord } from "../lib/conversions";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { isLegalTransition, normalizeConversionStatus } from "../lib/settings";

const ct3 = createCt3();

export const postback = new Hono<{ Bindings: Env }>();

// 回传规范载荷（与 conversions 表对齐；conversionId = 幂等事务键）
interface PostbackBody {
  clickId: string;
  conversionId: string;
  revenue?: number | string;
  payout?: number | string;
  cost?: number | string;
  currency?: string;
  isUnique?: boolean;
  status?: string;
  offerId?: string;
  flowId?: string;
  landingId?: string;
  sourceId?: string;
  campaignId?: string;
}

/** 金额/币种校验与批量导入共用（conversion-input.ts），避免两套口径漂移。 */
postback.post("/", async (c) => {
  const env = c.env;
  // 0) 限流护栏：写/敏感端点，按 affiliate 维度 key（M4/B 方案后按网络隔离配额）。
  //    统一 429 信封 + Retry-After（api-plan §4.2）。本地 dev 不连远端限流，逻辑由 mock 层单测。
  const rl = await env.POSTBACK_RATE_LIMITER.limit({ key: "postback" });
  if (!rl.success) {
    c.header("Retry-After", "60");
    return c.json({ ok: false, status: 429, error: "rate limited" }, 429);
  }

  // 1) POSTBACK_KEY 鉴权（fail → 401）
  const auth = c.req.header("x-postback-key") || c.req.header("authorization");
  if (!auth || auth !== env.POSTBACK_KEY) {
    return c.json({ ok: false, status: 401 }, 401);
  }

  // 2) body 校验（结构非法 → 400）
  let body: PostbackBody;
  try {
    body = (await c.req.json()) as PostbackBody;
  } catch {
    return c.json({ ok: false, status: 400 }, 400);
  }
  if (!body.clickId || !body.conversionId) {
    return c.json({ ok: false, status: 400 }, 400);
  }
  // F5：金额/币种/唯一标记严格校验；非法值明确 400，不静默落 0。
  const revenue = parseMoney(body.revenue);
  const payout = parseMoney(body.payout);
  const cost = parseMoney(body.cost);
  if (revenue === null || payout === null || cost === null) {
    return c.json({ ok: false, status: 400, error: "revenue/payout/cost must be non-negative numbers" }, 400);
  }
  const currency = normalizeCurrency(body.currency);
  if (currency === null) {
    return c.json({ ok: false, status: 400, error: "currency must be ISO-4217 (3 letters)" }, 400);
  }
  if (body.isUnique !== undefined && typeof body.isUnique !== "boolean") {
    return c.json({ ok: false, status: 400, error: "isUnique must be boolean" }, 400);
  }

  // 3) clickId 有效性：验签（clickId 必须是可解析的 ct3 token，防伪造点击 id）
  const clickPayload = await ct3.verify(body.clickId, env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS);
  if (!clickPayload) {
    return c.json({ ok: false, status: 422 }, 422);
  }

  // 4) 幂等真写：conversions 表（conversion_id 唯一，ON CONFLICT DO NOTHING）
  //    + conversion_attribution upsert（click_id 主键，派生读模型）。
  //    冗余快照优先用 postback body 显式字段，缺失回落 ct3 token 的引用位（无需回查 AE）。
  //    状态按 Settings → Conversion types 归一（如 approved → sale）；未命中保留原值。
  const runtime = await loadRuntimeSettings(env);
  const rec: ConversionRecord = {
    conversionId: body.conversionId,
    clickId: clickPayload.clickId,
    campaignId: body.campaignId ?? clickPayload.campaignId,
    offerId: body.offerId ?? clickPayload.offerId,
    flowId: body.flowId ?? clickPayload.flowId,
    landingId: body.landingId ?? clickPayload.landingId,
    sourceId: body.sourceId,
    revenue,
    payout,
    cost,
    currency,
    isUnique: body.isUnique === true,
    status: normalizeConversionStatus(body.status, runtime.conversionTypes),
  };
  // #49 状态机：写库前查既有行的 conversion_type，非法流转明确 400
  //（同类型重复回传不查不拦，由 conversion_id 唯一键幂等承载 200）。
  // 既有行查询失败/驱动不支持 first() 不阻断主流程：写库幂等 + 归因 upsert 兜底。
  let existing: { conversion_type: string | null } | null = null;
  try {
    existing = await env.DB.prepare("SELECT conversion_type FROM conversions WHERE conversion_id = ?")
      .bind(rec.conversionId)
      .first<{ conversion_type: string | null }>();
  } catch {
    existing = null;
  }
  if (existing && isLegalTransition(runtime.conversionTypes, existing.conversion_type, rec.status ?? "") === false) {
    return c.json(
      {
        ok: false,
        status: 400,
        error: `illegal conversion status transition: ${existing.conversion_type} -> ${rec.status}`,
      },
      400,
    );
  }
  try {
    const { inserted, changes, attribution } = await writeConversion(env.DB, rec);
    return c.json({
      ok: true,
      status: 200,
      meta: {
        conversionId: body.conversionId,
        clickId: clickPayload.clickId,
        campaignId: rec.campaignId,
        inserted,
        changes, // 1=新落库；0=幂等命中
        attribution, // updated=归因已写；skipped=缺 campaign/offer；failed=派生写失败（不回滚转化）
      },
    });
  } catch (e: any) {
    // D1 写失败 → 502（5xx 语义，可重试）；不把写入异常伪装成 2xx
    return c.json({ ok: false, status: 502, error: e?.message || "d1 write failed" }, 502);
  }
});
