// flow-bot-ua.ts —— #440 Flow 级自定义 Bot UA 模式（叠加到全局判定）。

export interface CustomBotUaPattern {
  pattern: string; // 正则文本（大小写不敏感）
  enabled: boolean;
  comment: string;
}

/** 解析 Flow.custom_bot_ua_patterns（JSON 文本 → 数组），返回空数组表示无启用项。 */
export function parseFlowBotUaPatterns(raw: string | null | undefined): CustomBotUaPattern[] {
  if (!raw || raw.trim() === "") return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((item) => item && typeof item === "object" && item.enabled === true);
  } catch {
    return [];
  }
}

/** Flow 级 Bot UA 判定（编译正则、逐项匹配）。调用方已确保 patterns 非空。 */
export function matchesFlowBotUa(ua: string, patterns: CustomBotUaPattern[]): boolean {
  const haystack = ua.toLowerCase();
  for (const item of patterns) {
    try {
      const re = new RegExp(item.pattern, "i");
      if (re.test(haystack)) return true;
    } catch {
      // 正则语法错误：跳过该项（写入层已校验，理论不会到达；容错保证不中断点击）
      console.warn("[flow-bot-ua] invalid regex skipped:", item.pattern);
    }
  }
  return false;
}
