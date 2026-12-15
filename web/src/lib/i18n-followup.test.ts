// #1549 follow-up: zh-CN/en-US helpers for logs/connectors/lists/progression must resolve semantic keys
// and fall back to the existing English/Chinese copy when no translator is injected.
import { afterEach, describe, expect, it } from "vitest";

import i18n from "./i18n";
import zhCN from "../locales/zh-CN.json";
import enUS from "../locales/en-US.json";
import { deriveSystemLogView, type LogLabelResolver } from "./system-log-meta";
import { receivedPostbackReason, trafficClickReason } from "./log-reasons";
import { redirectError, ruleError } from "./lists";
import { formatProgressionMetric, progressionStateLabel } from "./progression";

const resolve: LogLabelResolver = (key, defaultValue, values) => i18n.t(key, defaultValue, values ?? {});
const en = enUS as Record<string, string>;
const zh = zhCN as Record<string, string>;

async function useZh(): Promise<void> {
  i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
  await i18n.changeLanguage("zh-CN");
}

afterEach(async () => {
  await i18n.changeLanguage("en-US");
});

describe("#1549 follow-up localized helpers", () => {
  it("localizes maintenance system-log retry/delivery labels while preserving defaults", async () => {
    const inbound = { action: "inbound_ok", url: null, status: null, error: null, metadata: null };
    expect(deriveSystemLogView(inbound).retryLabel).toBe("Recorded");

    await useZh();
    expect(deriveSystemLogView(inbound, resolve).retryLabel).toBe("已记录");
    expect(
      deriveSystemLogView(
        {
          action: "outbound_fetch",
          url: "https://partner.example",
          status: 200,
          error: null,
          metadata: '{"queueState":"delivered"}',
        },
        resolve,
      ).retryLabel,
    ).toBe("已送达");
    expect(
      deriveSystemLogView(
        {
          action: "outbound_fetch",
          url: "https://partner.example",
          status: 503,
          error: "http_error",
          metadata: '{"terminal":true,"failureReason":"max_attempts"}',
        },
        resolve,
      ).retryLabel,
    ).toBe("最终失败——重试次数耗尽");
    expect(
      deriveSystemLogView(
        {
          action: "outbound_fetch",
          url: "https://partner.example",
          status: 503,
          error: "http_error",
          metadata: '{"retryable":true,"nextAttemptAt":"2026-11-10T00:01:00.000Z"}',
        },
        resolve,
      ).retryLabel,
    ).toBe("已计划重试 · 2026-11-10T00:01:00.000Z");
  });

  it("localizes log row reasons with interpolated raw status", async () => {
    const rejected = { status: "rejected", conversionType: "trash", statusRaw: "trash" };
    expect(receivedPostbackReason(rejected)).toBe('Network declared status "trash" (mapped to rejected)');
    expect(trafficClickReason({ isBot: true })).toBe("Bot traffic");
    expect(trafficClickReason({ isBot: false, offerId: null })).toBe("Recorded without an offer redirect");

    await useZh();
    expect(receivedPostbackReason(rejected, resolve)).toBe("网络声明状态“trash”（映射为拒绝）");
    expect(receivedPostbackReason({ ...rejected, statusRaw: "" }, resolve)).toBe("网络声明拒绝");
    expect(trafficClickReason({ isBot: true }, resolve)).toBe("机器人流量");
    expect(trafficClickReason({ isBot: false, offerId: null }, resolve)).toBe("无 Offer 跳转的记录");
  });

  it("localizes campaign list validation errors while keeping helper defaults", async () => {
    expect(ruleError({ type: "ip", value: "not-an-ip" })).toBe("Use IPv4 or IPv4 CIDR (a.b.c.d/0-32)");
    expect(redirectError("ftp://example.com")).toBe("Use an http(s):// URL");

    await useZh();
    expect(ruleError({ type: "ip", value: "not-an-ip" }, resolve)).toBe("请使用 IPv4 或 IPv4 CIDR（a.b.c.d/0-32）");
    expect(ruleError({ type: "country", value: "USA" }, resolve)).toBe("请使用有效的两位 ISO-3166 国家代码");
    expect(ruleError({ type: "ip_class", value: "weird" }, resolve)).toContain("clean, hosting, abuse, vpn, tor");
    expect(redirectError("ftp://example.com", resolve)).toBe("请使用 http(s):// URL");
  });

  it("localizes progression state copy and formats metrics with the requested locale", async () => {
    expect(progressionStateLabel("pending")).toBe("采集数据仍在等待可用，请稍后刷新。");
    await useZh();
    expect(progressionStateLabel("pending", resolve)).toBe("采集数据仍在等待可用，请稍后刷新。");
    expect(progressionStateLabel("not_enabled", resolve)).toBe(
      "此 Flow 尚未启用 LP/Offer 事件采集。历史入口点击无法推算这些指标。",
    );
    expect(formatProgressionMetric({ value: 1234.5, state: "available", reason: null }, false, "zh-CN")).toBe(
      "1,234.5",
    );
    expect(formatProgressionMetric({ value: 1234.5, state: "available", reason: null }, true, "en-US")).toBe(
      "1,234.5%",
    );
    expect(
      formatProgressionMetric({ value: null, state: "unavailable", reason: "coverage_unknown" }, false, "zh-CN"),
    ).toBe("—");
  });

  it("carries semantic translations for every follow-up surface in both locale bundles", () => {
    const representative = [
      "connectors.loading",
      "networkConnector.title",
      "sourceConnector.title",
      "campaignLists.addRule",
      "campaignLists.error.ip",
      "flowMonitoring.tasks",
      "flowMonitoring.runConfirm",
      "mab.applyRecommended",
      "networkPostback.copyUrl",
      "postback.title",
      "rowField.repair",
      "s2sEditor.statuses",
      "flowBotUa.add",
      "landingRouting.title",
      "flowProgression.refresh",
      "countrySelect.label",
      "settings.geoDbs.title",
      "settings.customMetrics.title",
      "settings.alarms.title",
      "settings.proposals.title",
      "settings.monitoring.title",
      "maintenance.logs.title",
      "maintenance.logs.cleanTitleTraffic",
      "maintenance.s2s.refresh",
      "maintenance.import.title",
      "maintenance.geoProfiles.title",
      "users.editor.newTitle",
      "users.apiKeys.revokeConfirm",
      "logs.system.delivered",
      "logs.reason.botTraffic",
    ];
    for (const key of representative) {
      expect(en[key], `en ${key}`).toBeTruthy();
      expect(zh[key], `zh ${key}`).toBeTruthy();
      expect(zh[key], `zh ${key} translated`).not.toBe(en[key]);
    }
  });
});
