// 转化状态归一：Keitaro 官方转化类型 → 本仓 approved/rejected 两桶。
// 口径出自 docs/api-plan.md §5.4 #4 + docs/db-plan.md §5（官方枚举 Lead/Sale/Rejected/
// Registration/Deposit/Trash/Custom，postback status 可训练映射非标准值）。
// 策略：未知 Status → 记录 status_raw + 默认 approved；含 rejected/trash/refund 关键字 → rejected。
const REJECT_RE = /(reject|trash|refund)/i;

/** 归一化 status；返回归一桶，同时把原始 status 一并带回（用户已核，供审计）。 */
export function normalizeStatus(raw: string | undefined): { status: string; status_raw: string } {
  if (!raw) return { status: "approved", status_raw: "" };
  const bucketed = REJECT_RE.test(raw) ? "rejected" : "approved";
  return { status: bucketed, status_raw: raw };
}