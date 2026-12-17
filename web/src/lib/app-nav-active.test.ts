// #1185 / #1644 AppShell 导航激活判定单测：段边界、分组与 /reports/trends 归一到 Trends。
import { describe, expect, it } from "vitest";

import { groupListId, isGroupActive, isLinkActive, isSegmentActive, LEGACY_TRENDS_PATH } from "./app-nav-active";

const reportsGroup = {
  icon: "reports",
  children: [
    { to: "/reports/create" },
    { to: "/reports/clicks" },
    { to: "/reports/conversions" },
    { to: "/reports/exported" },
    { label: "Click filtering lists" },
  ],
};

describe("#1185 AppShell 导航激活（段边界）", () => {
  it("isSegmentActive 只在路径段边界命中", () => {
    expect(isSegmentActive("/reports/clicks", "/reports/clicks")).toBe(true);
    expect(isSegmentActive("/reports/clicks/123", "/reports/clicks")).toBe(true);
    // 旧 startsWith 会误把兄弟前缀路径当成同一入口。
    expect(isSegmentActive("/reports/clicks-archive", "/reports/clicks")).toBe(false);
    expect(isSegmentActive("/reports/create2", "/reports/create")).toBe(false);
    expect(isSegmentActive("/settings/maintenance", "/settings/main")).toBe(false);
  });

  it("isGroupActive 按子路由段边界判定，不因兄弟前缀误激活", () => {
    expect(isGroupActive(reportsGroup, "/reports/clicks")).toBe(true);
    expect(isGroupActive(reportsGroup, "/reports/clicks/42")).toBe(true);
    expect(isGroupActive(reportsGroup, "/reports/create")).toBe(true);
    expect(isGroupActive({ icon: "settings", children: [{ to: "/settings/main" }] }, "/settings/maintenance")).toBe(
      false,
    );
    expect(isGroupActive(reportsGroup, "/reports/clicks-archive")).toBe(false);
    expect(isGroupActive(reportsGroup, "/")).toBe(false);
  });

  it("顶层链接按段边界激活；根路径只精确匹配", () => {
    expect(isLinkActive({ to: "/campaigns" }, "/campaigns/1")).toBe(true);
    expect(isLinkActive({ to: "/campaigns" }, "/campaigns-old")).toBe(false);
    expect(isLinkActive({ to: "/" }, "/")).toBe(true);
    expect(isLinkActive({ to: "/" }, "/campaigns")).toBe(false);
  });

  it("/reports/trends 旧深链高亮顶层 Trends 入口，不改写 Reports 分组归属", () => {
    expect(LEGACY_TRENDS_PATH).toBe("/reports/trends");
    expect(isLinkActive({ to: "/trends" }, "/trends")).toBe(true);
    expect(isLinkActive({ to: "/trends" }, "/reports/trends")).toBe(true);
    expect(isLinkActive({ to: "/trends" }, "/reports/trends/extra")).toBe(true);
    expect(isLinkActive({ to: "/trends" }, "/trends-archive")).toBe(false);
    // 决策：Trends 页面只高亮 Trends；Reports 分组只属于其自己的子路由。
    expect(isGroupActive(reportsGroup, "/reports/trends")).toBe(false);
  });

  it("分组按钮 aria-controls 与子 ul id 使用同一稳定 id", () => {
    expect(groupListId("reports")).toBe("app-nav-group-reports");
    expect(groupListId("settings")).toBe("app-nav-group-settings");
  });
});
