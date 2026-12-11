// flow-capabilities.ts —— #1190 D4 F3：风控能力（provider）清点/探针。
// 目的：把「当前启用且可用」的风控能力与「不可用 provider 及其原因」变成可观测、可读的清单，
// 由只读管理端点（/api/admin/flow-capabilities，受全局 requireAdmin 保护）暴露给看板/排查。
//
// 本模块是**纯函数**：所有信号由调用方（探针端点）把 env/运行时设置投影成布尔入参，
// 这里只做「信号 → 能力状态 + 不可用原因」的确定性映射，便于单测且绝不引入同步 I/O。
//
// 能力是否「可用」的几类判据：
// - bot_management：Cloudflare Bot Management，仅能在真实边缘请求的 `cf.botManagement` 上观测
//   （zone 级订阅开启才会随请求下发）；探针自身请求即可判定。
// - ip_reputation：需 IP_DB_CACHE KV 绑定存在 **且** 运行时设置 `ipReputation.enabled`。
// - ua_pattern：UA/pattern 匹配是纯函数，总是可执行；仅当设置里关闭 UA 名单匹配时视为 disabled。
// - regex_filter：`FLOW_REGEX_ENABLED` kill-switch；设为 off/false/0 即不可用（fail-closed）。

export type RiskControlCapabilityId = "bot_management" | "ip_reputation" | "ua_pattern" | "regex_filter";

export type RiskControlReason =
  | "bot_management_not_observed_on_request"
  | "ip_db_binding_missing"
  | "ip_reputation_disabled_by_settings"
  | "ua_matching_disabled"
  | "regex_kill_switch_disabled";

export interface RiskControlCapability {
  id: RiskControlCapabilityId;
  label: string;
  /** 当前是否启用且可用。 */
  available: boolean;
  /** 仅当不可用时非空：机器可读原因（枚举），供看板/告警消费。 */
  reason: RiskControlReason | null;
  /** 判定用信号的简要序列化投影（无 secret），便于排查「为什么」。 */
  signal: string;
}

/** 探针端点的入参：把 env / 运行时设置投影为布尔信号后传入（纯函数，无 I/O）。 */
export interface CapabilityProbeInput {
  /** 当前请求 `request.cf.botManagement` 是否已投影（Bot Management zone 订阅在线）。 */
  botManagementPresent: boolean;
  /** env.IP_DB_CACHE 绑定是否存在。 */
  ipDbBindingPresent: boolean;
  /** 运行时设置 ipReputation.enabled。 */
  ipReputationEnabled: boolean;
  /** 运行时设置 bots.enableUserAgentList（UA/pattern 匹配开关）。 */
  botUaEnabled: boolean;
  /** 正则 kill-switch 已停用（FLOW_REGEX_ENABLED 为 off/false/0）。传入 !flowRegexEnabled(...)。 */
  regexKillSwitchDisabled: boolean;
}

export const RISK_CONTROL_CAPABILITY_LABELS: Record<RiskControlCapabilityId, string> = {
  bot_management: "Cloudflare Bot Management",
  ip_reputation: "IP reputation",
  ua_pattern: "User-Agent / pattern matching",
  regex_filter: "Flow regex filter",
};

/** 信号 → 能力状态 + 不可用原因。恒返回四项，顺序稳定，便于看板渲染。 */
export function inspectRiskControlCapabilities(input: CapabilityProbeInput): RiskControlCapability[] {
  return [
    {
      id: "bot_management",
      label: RISK_CONTROL_CAPABILITY_LABELS.bot_management,
      available: input.botManagementPresent,
      reason: input.botManagementPresent ? null : "bot_management_not_observed_on_request",
      signal: input.botManagementPresent ? "present" : "absent",
    },
    {
      id: "ip_reputation",
      label: RISK_CONTROL_CAPABILITY_LABELS.ip_reputation,
      available: input.ipDbBindingPresent && input.ipReputationEnabled,
      reason: !input.ipDbBindingPresent
        ? "ip_db_binding_missing"
        : !input.ipReputationEnabled
          ? "ip_reputation_disabled_by_settings"
          : null,
      signal: `binding=${input.ipDbBindingPresent ? "present" : "missing"};enabled=${input.ipReputationEnabled}`,
    },
    {
      id: "ua_pattern",
      label: RISK_CONTROL_CAPABILITY_LABELS.ua_pattern,
      available: input.botUaEnabled,
      reason: input.botUaEnabled ? null : "ua_matching_disabled",
      signal: input.botUaEnabled ? "enabled" : "disabled",
    },
    {
      id: "regex_filter",
      label: RISK_CONTROL_CAPABILITY_LABELS.regex_filter,
      available: !input.regexKillSwitchDisabled,
      reason: input.regexKillSwitchDisabled ? "regex_kill_switch_disabled" : null,
      signal: input.regexKillSwitchDisabled ? "kill_switch_off" : "enabled",
    },
  ];
}

/** 全部风控能力均可用（任一不可用 → false）。 */
export function allRiskControlCapabilitiesAvailable(input: CapabilityProbeInput): boolean {
  return inspectRiskControlCapabilities(input).every((capability) => capability.available);
}
