// date-range-render.test.ts —— #881 收敛后：DateRange 由 Mantine Popover + @mantine/dates 日历 + 预设按钮构成。
// SSR 静态渲染校验：预设按钮（Today/Yesterday/Last 7 days/30 days 等）与自定义区间提示文案存在。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import DateRange from "../components/DateRange";
import { customRangeFromDayKeys } from "./calendar";

vi.mock("../components/icons", () => ({ Icon: () => null }));

afterEach(() => vi.unstubAllGlobals());

describe("DateRange preset + custom picker surfaces", () => {
  it("renders the quick presets and the custom range hint in SSR", () => {
    vi.stubGlobal("React", { createElement });
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    });
    const html = renderToStaticMarkup(
      createElement(
        MantineProvider,
        null,
        createElement(DateRange, {
          value: { kind: "custom", range: customRangeFromDayKeys("2026-11-01", "2026-11-05")! },
          onChange: () => {},
          onClose: () => {},
        }),
      ),
    );
    // 快捷预设保留（#47 range=<key> 语义）：today/yesterday/7d/30d 均在场。
    for (const label of ["Today", "Yesterday", "This week", "Last 7 days", "Last 30 days"]) {
      expect(html).toContain(label);
    }
    // 自定义区间提示文案在场（DateRange 对外接口/交互不变量）。
    expect(html).toContain("Pick dates for a custom range");
  });
});
