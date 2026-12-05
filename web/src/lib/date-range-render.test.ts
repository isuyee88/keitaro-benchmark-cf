import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import DateRange from "../components/DateRange";
import { customRangeFromDayKeys } from "./calendar";

vi.mock("../components/icons", () => ({ Icon: () => null }));

afterEach(() => vi.unstubAllGlobals());

describe("calendar month labels", () => {
  it("labels the right calendar by its month rather than its leading padding day", () => {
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
    expect(html).toContain("November 2026");
    expect(html).toContain("December 2026");
  });
});
