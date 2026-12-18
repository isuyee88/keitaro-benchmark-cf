// feishu-alarm.ts —— #954/#953：把 AlarmFire 列表格式化为一封飞书「互动卡片」JSON（纯函数，可测、可复用）。
// 告警评估见 src/lib/alarm-rules.ts（#1004），规则持久化见 alarm-rules-store.ts（#1005）。
// 由后续 cron 切片调用本 builder 生成卡片，再 POST 到飞书自定义机器人 webhook。
import type { AlarmFire } from "./alarm-rules";

export interface FeishuAlarmCard {
  msg_type: "interactive";
  card: {
    config: { wide_screen_mode: boolean };
    header: { title: { tag: "plain_text"; content: string }; template: "red" | "orange" };
    elements: Array<{ tag: "div"; text: { tag: "lark_md"; content: string } }>;
  };
}

/** 单条告警 → markdown 行；#1185 起带目标标签（如 [Campaign 42]/[Offer 7]），便于群内直接定位。 */
function fireLine(fire: AlarmFire): string {
  const metric = {
    roi: "ROI",
    conversionDrop: "转化骤降",
    capHit: "容量触顶",
  }[fire.metric];
  const target = fire.targetLabel ? `[${fire.targetLabel}] ` : "";
  return `**${metric}** · ${target}${fire.message}`;
}

/**
 * 构建飞书互动卡片。fired 为空时返回 null（无告警不推送）。
 * 卡片 header 含时间戳（Asia/Shanghai），element 每条告警一行 lark_md。
 */
export function buildFeishuAlarmCard(fires: AlarmFire[], nowMs = Date.now()): FeishuAlarmCard | null {
  if (fires.length === 0) return null;
  const st = new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
  return {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: "plain_text", content: `追踪指标告警 ${fires.length} 条（${st} 北京时间）` },
        template: fires.some((f) => f.metric === "capHit") ? "red" : "orange",
      },
      elements: fires.map((fire) => ({ tag: "div", text: { tag: "lark_md", content: fireLine(fire) } })),
    },
  };
}

/** 飞书「发送文本消息」接口的 URL（自定义机器人，POST JSON 到 webhook）。 */
export function feishuSendUrl(webhook: string): string {
  return webhook;
}

/**
 * 把卡片 POST 到飞书自定义机器人 webhook（POST JSON）。成功（2xx）返回 true。
 * 空 webhook / 超时 / 网络失败统一吞掉返回 false（告警推送不应抛错）。
 * `fetchImpl` 可注入以便单测。
 */
export async function sendFeishuAlarmCard(
  webhook: string,
  card: FeishuAlarmCard,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<boolean> {
  if (!webhook) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(card),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
