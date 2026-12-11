// /api/admin/flow-capabilities —— #1190 D4 F3：只读风控能力清点（受全局 requireAdmin 保护）。
// 根据 env 绑定 + 运行时设置 + 当前请求 cf，列出当前「启用且可用」的风控能力，
// 并标记不可用 provider 及其原因（env 缺 / DO/KV 绑定缺 / 设置关闭 / kill-switch）。
// 纯只读、无副作用、不改变热路径；配合 flow_filter_unavailable 的 CACHE_AE 遥测供看板排查。
import { Hono } from "hono";

import type { Env } from "../types";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { flowRegexEnabled } from "../lib/flow-filter-runtime";
import { inspectRiskControlCapabilities, allRiskControlCapabilitiesAvailable } from "../lib/flow-capabilities";

export const flowCapabilities = new Hono<{ Bindings: Env }>();

flowCapabilities.get("/", async (c) => {
  try {
    const settings = await loadRuntimeSettings(c.env);
    const cf = (c.req.raw as Request & { cf?: Record<string, unknown> }).cf;
    const botManagement = cf ? cf.botManagement : undefined;
    const input = {
      botManagementPresent: Boolean(botManagement && typeof botManagement === "object"),
      ipDbBindingPresent: c.env.IP_DB_CACHE != null,
      ipReputationEnabled: settings.ipReputation.enabled === true,
      botUaEnabled: settings.bots.enableUserAgentList !== false,
      regexKillSwitchDisabled: !flowRegexEnabled({ FLOW_REGEX_ENABLED: c.env.FLOW_REGEX_ENABLED }),
    };
    const capabilities = inspectRiskControlCapabilities(input);
    c.header("Cache-Control", "no-store");
    return c.json({
      ok: true,
      allAvailable: allRiskControlCapabilitiesAvailable(input),
      capabilities,
    });
  } catch {
    return c.json(
      {
        ok: false,
        code: "capabilities_unavailable",
        error: "Unable to inspect risk-control capabilities",
      },
      503,
    );
  }
});
