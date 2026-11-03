// Postback（转化回传）端点：POST /api/postback —— 本轮只做校验 + 幂等语义预留。
// 真实 conversions 表 M4 建；本轮不落真表（红线 7），`meta.changes` 的 ON CONFLICT 幂等
// 由 vitest mock-D1 层实证（见 m2-plan §5 修订 4 / §6 步骤 6 集成只跑校验失败路径）。
import { Hono } from "hono";
import type { Env } from "../types";
import { createCt3 } from "../lib/ct3";

const ct3 = createCt3();

// 允许的回传来源（POSTBACK_KEY 共享密钥，token 鉴权；M2 简化= header 携带）。生产 M4 强化。
export const postback = new Hono<{ Bindings: Env }>();

// 回传规范载荷（M2 只校验结构 + conversionId 幂等语义，字段在 M4 与 conversions 表对齐）
interface PostbackBody {
  clickId: string;
  conversionId: string; // 网络侧唯一事务 id（幂等键）
  revenue?: number;
  status?: string;
}

postback.post("/", async (c) => {
  const env = c.env;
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

  // 3) clickId 有效性：验签（若按 token 回传）或拒——本轮要求 clickId 可解析为 ct3 token
  //    以 clickId 作为回查键，先验签确保不是伪造点击 id。
  const clickPayload = await ct3.verify(body.clickId, env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS);
  if (!clickPayload) {
    return c.json({ ok: false, status: 422 }, 422);
  }

  // 4) 幂等预留：M4 才落 conversions 表 INSERT ... ON CONFLICT(conversion_id) DO NOTHING。
  //    本轮不写 DB——只返回占位语义，防「空操作假通过」由 mock 层验证真幂等。
  //    返回 ok:true 但带 friendly 标记，表明幂等落库由 M4 承接。
  return c.json({
    ok: true,
    status: 200,
    meta: {
      conversionId: body.conversionId,
      clickId: clickPayload.clickId,
      campaignId: clickPayload.campaignId,
      status: "idempotence-deferred-M4",
    },
  });
});