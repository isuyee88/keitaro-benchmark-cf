// comparison.ts —— #51 Dashboard 对比区间的差值纯函数。
// 口径与参考实现一致：绝对差值 + 相对差（prev 为分母），方向 ▲▼；
// prev 为 0/null 时相对差不可算，只给绝对差（不伪造 %）。
import type { Summary } from "./stats";

export interface Delta {
  key: string;
  /** 绝对差值（cur - prev）。 */
  abs: number;
  /** 相对差（(cur - prev) / prev，比例 0.25 = +25%）；prev<=0 时为 null。 */
  rel: number | null;
  /** 方向：up/down/flat。 */
  dir: "up" | "down" | "flat";
}

/** 逐指标对比。cur/prev 任一为 undefined（数据未加载）返回 null。 */
export function summaryDeltas(cur: Summary | undefined, prev: Summary | undefined): Delta[] {
  if (!cur || !prev) return [];
  return [
    {
      key: "clicks",
      abs: cur.clicks - prev.clicks,
      rel: rel(cur.clicks, prev.clicks),
      dir: dir(cur.clicks, prev.clicks),
    },
    {
      key: "uniques",
      abs: cur.uniques - prev.uniques,
      rel: rel(cur.uniques, prev.uniques),
      dir: dir(cur.uniques, prev.uniques),
    },
    {
      key: "conversions",
      abs: cur.conversions - prev.conversions,
      rel: rel(cur.conversions, prev.conversions),
      dir: dir(cur.conversions, prev.conversions),
    },
    { key: "cost", abs: cur.cost - prev.cost, rel: rel(cur.cost, prev.cost), dir: dir(cur.cost, prev.cost) },
    {
      key: "revenue",
      abs: cur.revenue - prev.revenue,
      rel: rel(cur.revenue, prev.revenue),
      dir: dir(cur.revenue, prev.revenue),
    },
    {
      key: "profit",
      abs: cur.profit - prev.profit,
      rel: rel(cur.profit, prev.profit),
      dir: dir(cur.profit, prev.profit),
    },
    { key: "roi", abs: cur.roi - prev.roi, rel: rel(cur.roi, prev.roi), dir: dir(cur.roi, prev.roi) },
  ];
}

function rel(cur: number, prev: number): number | null {
  // 除零与零分母同口径：prev<=0 相对差不可算；相等时为 0（flat 卡内无文本）。
  if (cur === prev) return 0;
  if (!prev || prev <= 0) return null;
  return (cur - prev) / prev;
}

function dir(cur: number, prev: number): "up" | "down" | "flat" {
  if (cur > prev) return "up";
  if (cur < prev) return "down";
  return "flat";
}

/** 卡内展示：rel=+0.25 → "▲ 25%"；rel=-0.25 → "▼ 25%"；rel=null → 绝对差 "±x" 或 "—"（flat 无文本）。 */
export function deltaText(d: Delta): string {
  if (d.dir === "flat") return "";
  const arrow = d.dir === "up" ? "▲" : "▼";
  if (d.rel === null) return `${arrow} ${d.abs > 0 ? "+" : ""}${d.abs}`;
  return `${arrow} ${Math.round(Math.abs(d.rel) * 100)}%`;
}
