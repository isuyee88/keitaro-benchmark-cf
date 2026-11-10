// routes/attribution.ts —— M3.4 归因读模型 HTTP 路由（只读，无写）。
// GET /api/attribution?clickId=<clickId>  → 回查该点击的 offer/landing/flow/source 归属
//   - 主路：AE 单条回查（blob1=clickId，ts 升序取最早）
//   - 附路：D1 conversion_attribution 读封装（表 M4 才建 → 本轮返回 null，不报错）
// 无写；postback 维持 M2 占位（M4 才真写 conversions）。
import { Hono } from "hono";
import type { Env } from "../types";
import { requireAdmin } from "../lib/auth";
import {
  clickMatchQuery,
  queryClickMatch,
  mapClickRows,
  readConversionAttribution,
  type AttributionRow,
} from "../lib/attribution";
import { clickAeDataset } from "../lib/ae-dataset";

export const attribution = new Hono<{ Bindings: Env }>();
attribution.use("*", requireAdmin);

function sinceDefault(): string {
  // 归因回查需时间下界（Analytics SQL 强制）；默认近 24h，可 ?since_iso= 覆盖。
  return new Date(Date.now() - 24 * 3600_000).toISOString();
}

attribution.get("/", async (c) => {
  const clickId = c.req.query("clickId");
  if (!clickId) return c.json({ ok: false, error: "need ?clickId=" }, 400);
  const since = c.req.query("since_iso") || sinceDefault();

  // 主路：AE 回查（失败 → 502，不吞错）。
  let ae: AttributionRow[] = [];
  try {
    ae = await queryClickMatch<AttributionRow>(
      c.env.ANALYTICS_SQL,
      clickMatchQuery(clickId, since, clickAeDataset(c.env.ENVIRONMENT)),
    );
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "ae match failed" }, 502);
  }
  ae = mapClickRows(ae);

  // 附路：D1 转化归因读封装（表不存在返回 null，不报错、不写）。
  let conversion = null;
  try {
    const rows = await readConversionAttribution(c.env.DB, clickId);
    conversion = rows && rows.length > 0 ? rows : null;
  } catch {
    conversion = null;
  }

  const matched = ae.length > 0;
  return c.json({
    ok: true,
    clickId,
    matched,
    attribution: matched ? ae[0] : null,
    conversion, // null = 表未建(M4) 或无对应转化；已入库则给归因映射
  });
});
