import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { describe, expect, it } from "vitest";

import { DataViewGuard, EmptyOrErrorState, KpiStatCard, LogPageFrame } from "../../components/ui-blocks/barrel";

const dshGlobal = globalThis as typeof globalThis & { React?: unknown };
if (!dshGlobal.React) dshGlobal.React = React;

const render = (node: unknown) =>
  renderToStaticMarkup(
    createElement(
      MantineProvider as never,
      { env: "test" as const },
      createElement(React.Fragment, null, node as never),
    ),
  );

describe("Issue #1641 KpiStatCard", () => {
  it("keeps the compact Dashboard tile contract: article root, value, delta and testids", () => {
    const html = render(
      createElement(KpiStatCard, {
        label: "Clicks",
        value: "160",
        size: "compact",
        accentColor: "rgb(65, 125, 220)",
        deltaText: "▲ 60%",
        deltaTone: "neutral",
        polarity: "neutral",
        testId: "kpi-clicks",
        deltaTestId: "kpi-delta-clicks",
      }),
    );
    expect(html).toContain("<article");
    expect(html).toContain('data-testid="kpi-clicks"');
    expect(html).toContain('data-testid="kpi-delta-clicks"');
    expect(html).toContain("160");
    expect(html).toContain("▲ 60%");
    expect(html).toContain('data-outcome="neutral"');
    expect(html).toContain("rgb(65, 125, 220)");
  });

  it("renders safe fallbacks, lower-better polarity, badge, hint and progress for Stats cards", () => {
    const html = render(
      createElement(KpiStatCard, {
        label: "TTFB P75",
        value: Number.NaN,
        deltaPercent: -18.2,
        polarity: "lower-better",
        valueTone: "positive",
        badge: { label: "On target", tone: "positive" },
        hint: "Lower is better",
        progress: { value: 72, label: "TTFB budget" },
        testId: "web-perf-ttfbP75",
        valueTestId: "web-perf-ttfbP75-value",
        deltaTestId: "web-perf-ttfbP75-delta",
      }),
    );
    expect(html).toContain('data-testid="web-perf-ttfbP75"');
    expect(html).toContain('data-outcome="positive"');
    expect(html).toContain("—");
    expect(html).toContain("-18.2%");
    expect(html).toContain("On target");
    expect(html).toContain("Lower is better");
    expect(html).toContain("mantine-Progress-root");
    expect(html).not.toContain("NaN");
  });
});

describe("Issue #1641 EmptyOrErrorState", () => {
  it("keeps empty and error states semantically and visually distinct", () => {
    const empty = render(
      createElement(EmptyOrErrorState, {
        kind: "empty",
        title: "No clicks match the current query",
        description: "Try clearing filters.",
        actionLabel: "Clear filters",
        onAction: () => {},
      }),
    );
    expect(empty).toContain('role="status"');
    expect(empty).toContain('data-state-kind="empty"');
    expect(empty).toContain('data-testid="ui-state-empty"');
    expect(empty).toContain("Clear filters");

    const error = render(
      createElement(EmptyOrErrorState, {
        kind: "error",
        title: "Could not load clicks",
        description: "The request failed.",
        actionLabel: "Retry",
        onAction: () => {},
      }),
    );
    expect(error).toContain('role="alert"');
    expect(error).toContain('data-state-kind="error"');
    expect(error).toContain('data-testid="ui-state-error"');
    expect(error).toContain("Retry");
    expect(error).not.toContain('data-state-kind="empty"');
  });
});

describe("Issue #1641 DataViewGuard", () => {
  const guard = (props: Record<string, unknown>) =>
    render(
      createElement(
        DataViewGuard as never,
        {
          items: [],
          selectedId: null,
          isLoading: false,
          error: null,
          children: createElement("span", { "data-testid": "ready-child" }, "rows"),
          ...props,
        } as never,
      ),
    );

  it("renders an error alert instead of an empty state when the request fails", () => {
    const html = guard({ error: new Error("502"), items: [] });
    expect(html).toContain("ui-state-error");
    expect(html).not.toContain("ui-state-empty");
    expect(html).not.toContain("ready-child");
  });

  it("renders the empty state only for a settled empty result", () => {
    const html = guard({ error: null, items: [] });
    expect(html).toContain("ui-state-empty");
    expect(html).not.toContain("ui-state-error");
  });

  it("renders children for loading and populated results", () => {
    expect(guard({ isLoading: true, error: new Error("stale"), items: [] })).toContain("ready-child");
    expect(guard({ items: [{ id: "a" }] })).toContain("ready-child");
  });
});

describe("Issue #1641 LogPageFrame", () => {
  it("composes the shared toolbar and view guard while preserving h1.page-title", () => {
    const html = render(
      createElement(
        LogPageFrame as never,
        {
          title: "Clicks log",
          isLoading: false,
          error: null,
          items: [],
          emptyTitle: "No clicks match the current query",
          children: createElement("span", { "data-testid": "table-slot" }, "table"),
        } as never,
      ),
    );
    expect(html).toContain('class="page-title');
    expect(html).toContain("Clicks log");
    expect(html).toContain('data-toolbar-align="end"');
    expect(html).toContain("ui-state-empty");
    expect(html).not.toContain("table-slot");
  });
});
