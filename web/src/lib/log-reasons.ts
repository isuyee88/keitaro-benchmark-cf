// log-reasons.ts —— #298（web 侧）：Maintenance Logs 页「真实分支 → 可读文本」映射。
// 只消费行内真实字段（回传行的 status/statusRaw/conversionType，点击行的 isBot/offerId），
// 无对应分支信息时返回 null（UI 显示 —），不虚构管线步骤。
import type { LogLabelResolver } from "./system-log-meta";

function reasonLabel(
  t: LogLabelResolver | undefined,
  key: string,
  english: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`logs.reason.${key}`, english, values) : english;
}

/** Received postbacks：rejected 行用网络实际声明的原始状态解释；approved 行无失败原因。 */
export function receivedPostbackReason(
  row: {
    status: string;
    conversionType: string;
    statusRaw: string;
  },
  t?: LogLabelResolver,
): string | null {
  if (row.status !== "rejected") return null;
  if (!row.statusRaw) return reasonLabel(t, "networkDeclaredRejection", "Network declared rejection");
  return reasonLabel(t, "networkDeclaredStatus", `Network declared status "${row.statusRaw}" (mapped to rejected)`, {
    status: row.statusRaw,
  });
}

/** Traffic log：Bot 命中与「无 offer 跳转」（click.ts 父观察行 offerId 为空）两类真实分支。 */
export function trafficClickReason(
  row: { isBot: boolean; offerId?: string | null },
  t?: LogLabelResolver,
): string | null {
  if (row.isBot) return reasonLabel(t, "botTraffic", "Bot traffic");
  if (!row.offerId) return reasonLabel(t, "withoutOfferRedirect", "Recorded without an offer redirect");
  return null;
}
