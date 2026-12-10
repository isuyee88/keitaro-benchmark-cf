// 转化状态归一：Keitaro 官方转化类型 → 本仓「计量桶 + 规范类型」双字段。
// - status：approved | rejected（计量口径，报表/汇总继续只按它统计，避免破坏既有查询）；
// - conversion_type：sale | lead | registration | deposit | trash | rejected | rebill | custom（展示/筛选口径）。
// 口径出自 docs/api-plan.md §5.4 #4 + docs/db-plan.md §5（官方枚举 Lead/Sale/Rejected/
// Registration/Deposit/Trash/Rebill/Custom），status_raw 始终保留原始值供审计。
// #1189：rebill（续费）此前只有枚举没有规则 → 落 custom → 默认 conversion types 不含 custom
// → 续费收入在所有报表恒为 0。现按独立转化类型归一（Keitaro 亦以 rebills 为独立指标）。

export type ConversionType = "sale" | "lead" | "registration" | "deposit" | "trash" | "rejected" | "rebill" | "custom";

/** 顺序重要：refund/chargeback 先于 sale/rebill，避免 "refund sale" / "refund rebill" 被判成入账类型；
 *  rebill 先于 sale（"renewal"/"recurring" 与 sale 关键词无重叠，但语义上续费必须先于首单规则命中）。 */
const TYPE_RULES: Array<[RegExp, ConversionType]> = [
  [/(trash|spam)/i, "trash"],
  [/(reject|refund|chargeback|declin|void)/i, "rejected"],
  [/(rebill|recurring|renewal)/i, "rebill"],
  [/(deposit|topup|top-up)/i, "deposit"],
  [/(regist|signup|sign-up|subscribe)/i, "registration"],
  [/(lead|trial|optin|opt-in)/i, "lead"],
  [/(sale|purchase|order|conversion|paid)/i, "sale"],
  [/(custom)/i, "custom"],
];

/** 归一化 status；同时返回计量桶、规范类型与原始值（审计）。 */
export function normalizeStatus(raw: string | undefined): {
  status: string;
  status_raw: string;
  conversion_type: ConversionType;
} {
  const text = (raw ?? "").trim();
  if (!text) return { status: "approved", status_raw: "", conversion_type: "sale" };
  const hit = TYPE_RULES.find(([re]) => re.test(text));
  const conversion_type: ConversionType = hit ? hit[1] : "custom";
  const status = conversion_type === "trash" || conversion_type === "rejected" ? "rejected" : "approved";
  return { status, status_raw: text, conversion_type };
}
