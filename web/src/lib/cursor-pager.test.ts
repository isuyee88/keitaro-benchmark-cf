import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";

import CursorPager from "../components/CursorPager";

function render(children: React.ReactNode): string {
  return renderToStaticMarkup(React.createElement(MantineProvider, {}, children));
}

describe("CursorPager (shared cursor pagination pair)", () => {
  it("renders the previous/next pair with default labels and disabled state", () => {
    const html = render(
      React.createElement(CursorPager, {
        onPrevious: () => {},
        onNext: () => {},
        previousDisabled: true,
        nextDisabled: true,
      }),
    );
    expect(html).toContain("Previous page");
    expect(html).toContain("Next page");
    expect(html).toContain("disabled");
  });

  it("supports per-page aria labels, visible text and a separator (maintenance Logs contract)", () => {
    const html = render(
      React.createElement(CursorPager, {
        onPrevious: () => {},
        onNext: () => {},
        previousDisabled: false,
        nextDisabled: true,
        textPrevious: "Previous",
        textNext: "Next",
        ariaPrevious: "Previous log page",
        ariaNext: "Next log page",
        separator: React.createElement("span", { "data-testid": "logs-page-range" }, "1–100"),
      }),
    );
    expect(html).toContain('aria-label="Previous log page"');
    expect(html).toContain('aria-label="Next log page"');
    expect(html).toContain("1–100");
  });
});
