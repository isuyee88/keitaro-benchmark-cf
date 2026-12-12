// routes/attribution.ts —— M3.4 归因读模型 HTTP 路由（只读，无写）。
// GET /api/attribution?clickId=<clickId>  → 回查该点击的 offer/landing/flow/source 归属
//   - 主路：AE 单条回查（blob1=clickId，ts 升序取最早）
//   - 附路：D1 conversion_attribution 读封装；缺表或读取失败时返回 null。
// 本路由只读；转化及归因映射由 postback/import 写入链路负责。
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

async function readOptionalConversion(db: D1Database, clickId: string) {
  try {
    const rows = await readConversionAttribution(db, clickId);
    return rows && rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

attribution.get("/", async (c) => {
  const clickId = c.req.query("clickId");
  if (!clickId) return c.json({ ok: false, error: "need ?clickId=" }, 400);
  const since = c.req.query("since_iso") || sinceDefault();

  // 主路：AE 回查（失败 → 502，不吞错）。
  let ae: AttributionRow[];
  try {
    const raw = await queryClickMatch<AttributionRow>(
      c.env.ANALYTICS_SQL,
      clickMatchQuery(clickId, since, clickAeDataset(c.env.ENVIRONMENT)),
    );
    ae = mapClickRows(raw);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "ae match failed";
    return c.json({ ok: false, error: msg || "ae match failed" }, 502);
  }

  // 附路：D1 转化归因读封装（表不存在返回 null，不报错、不写）。
  const conversion = await readOptionalConversion(c.env.DB, clickId);

  const matched = ae.length > 0;
  return c.json({
    ok: true,
    clickId,
    matched,
    attribution: matched ? ae[0] : null,
    conversion, // null = 无对应转化、缺表或读取失败；已入库则给归因映射
  });
});
