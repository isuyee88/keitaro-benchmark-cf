// flow-capabilities.test.ts —— #1190 D4 F3：能力清点纯函数。
import { describe, expect, it } from "vitest";
import {
  allRiskControlCapabilitiesAvailable,
  inspectRiskControlCapabilities,
  type CapabilityProbeInput,
} from "./flow-capabilities";

const allUp: CapabilityProbeInput = {
  botManagementPresent: true,
  ipDbBindingPresent: true,
  ipReputationEnabled: true,
  botUaEnabled: true,
  regexKillSwitchDisabled: false,
};

function statuses(input: CapabilityProbeInput): Record<string, { available: boolean; reason: string | null }> {
  return Object.fromEntries(
    inspectRiskControlCapabilities(input).map((cap) => [cap.id, { available: cap.available, reason: cap.reason }]),
  );
}

describe("inspectRiskControlCapabilities", () => {
  it("reports every capability available when all signals are up", () => {
    const caps = inspectRiskControlCapabilities(allUp);
    expect(caps.map((cap) => cap.id)).toEqual(["bot_management", "ip_reputation", "ua_pattern", "regex_filter"]);
    expect(caps.every((cap) => cap.available)).toBe(true);
    expect(caps.every((cap) => cap.reason === null)).toBe(true);
    expect(allRiskControlCapabilitiesAvailable(allUp)).toBe(true);
  });

  it("marks bot_management unavailable when the edge request carries no cf.botManagement", () => {
    const s = statuses({ ...allUp, botManagementPresent: false });
    expect(s.bot_management).toEqual({
      available: false,
      reason: "bot_management_not_observed_on_request",
    });
    expect(allRiskControlCapabilitiesAvailable({ ...allUp, botManagementPresent: false })).toBe(false);
  });

  it("marks ip_reputation unavailable on missing KV binding vs disabled-by-settings distinctly", () => {
    expect(statuses({ ...allUp, ipDbBindingPresent: false }).ip_reputation).toEqual({
      available: false,
      reason: "ip_db_binding_missing",
    });
    expect(statuses({ ...allUp, ipReputationEnabled: false }).ip_reputation).toEqual({
      available: false,
      reason: "ip_reputation_disabled_by_settings",
    });
  });

  it("marks ua_pattern unavailable when UA matching is disabled in settings", () => {
    expect(statuses({ ...allUp, botUaEnabled: false }).ua_pattern).toEqual({
      available: false,
      reason: "ua_matching_disabled",
    });
  });

  it("marks regex_filter unavailable on the FLOW_REGEX_ENABLED kill-switch", () => {
    expect(statuses({ ...allUp, regexKillSwitchDisabled: true }).regex_filter).toEqual({
      available: false,
      reason: "regex_kill_switch_disabled",
    });
  });

  it("returns stable order and stable ids regardless of input", () => {
    const order = inspectRiskControlCapabilities(allUp).map((cap) => cap.id);
    const orderAgain = inspectRiskControlCapabilities({ ...allUp, botManagementPresent: false }).map((cap) => cap.id);
    expect(order).toEqual(orderAgain);
  });
});

describe("allRiskControlCapabilitiesAvailable", () => {
  it("is true only when every capability is available", () => {
    expect(allRiskControlCapabilitiesAvailable(allUp)).toBe(true);
    for (const key of ["botManagementPresent", "ipDbBindingPresent", "ipReputationEnabled", "botUaEnabled"] as const) {
      expect(allRiskControlCapabilitiesAvailable({ ...allUp, [key]: false })).toBe(false);
    }
    expect(allRiskControlCapabilitiesAvailable({ ...allUp, regexKillSwitchDisabled: true })).toBe(false);
  });
});
