import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/entity-leave-guard", () => ({
  useUnsavedChangesGuard: () => ({
    confirmProps: { open: false, title: "", message: "", onConfirm: () => {}, onCancel: () => {} },
  }),
}));

import FilterDialog from "../components/FilterDialog";
import FlowFiltersEditor from "../components/FlowFiltersEditor";
import { HelpProvider } from "../components/HelpPanel";
import { buildOfferBoxBlock } from "../components/puck-block-sections-a";
import { buildSocialProofBlock } from "../components/puck-block-sections-b";
import { DialogDepth } from "../lib/dialog-layer";
import { SettingsShell } from "../pages/settings/SettingsShell";

function render(node: ReturnType<typeof createElement>): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    createElement(
      MantineProvider,
      { env: "test" as const },
      createElement(
        QueryClientProvider,
        { client },
        createElement(HelpProvider, null, createElement(DialogDepth.Provider, { value: 1 }, node)),
      ),
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal("React", { createElement, Fragment });
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Issue #1651 forms, filters & Puck trust blocks", () => {
  it("hides empty-value inline hint in FlowFiltersEditor once values are entered", () => {
    const emptyCfg = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", values: [], mode: "IS", valueMode: "OR", match: "exact" }],
    });
    const emptyHtml = render(createElement(FlowFiltersEditor, { value: emptyCfg, active: false, onChange: () => {} }));
    expect(emptyHtml).toContain("No values selected. This condition is ignored.");

    const filledCfg = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", values: ["US"], mode: "IS", valueMode: "OR", match: "exact" }],
    });
    const filledHtml = render(
      createElement(FlowFiltersEditor, { value: filledCfg, active: false, onChange: () => {} }),
    );
    expect(filledHtml).not.toContain("No values selected. This condition is ignored.");
  });

  it("hides comma hint in FilterDialog IN_LIST text input once values are present", () => {
    const emptyHtml = render(
      createElement(FilterDialog, {
        scope: "clicks",
        value: [{ field: "country", operator: "IN_LIST", values: [] }],
        onApply: () => {},
        onClose: () => {},
      }),
    );
    expect(emptyHtml).toContain("Separate values with commas.");

    const filledHtml = render(
      createElement(FilterDialog, {
        scope: "clicks",
        value: [{ field: "country", operator: "IN_LIST", values: ["US", "CA"] }],
        onApply: () => {},
        onClose: () => {},
      }),
    );
    expect(filledHtml).not.toContain("Separate values with commas.");
  });

  it("renders OfferBoxPreview as structured Mantine Card with rating, discount, coupon and CTA", () => {
    const config = buildOfferBoxBlock("var(--tc-primary)", () => {});
    const html = render(
      config.render({
        enabled: true,
        badge: "Top Pick",
        title: "CloudShield Pro",
        rating: "9.6",
        price: "$19/mo",
        oldPrice: "$49/mo",
        discountTag: "61% OFF",
        couponCode: "SAVE61",
        summary: "Fast edge protection.",
        ctaText: "Claim Offer",
      } as never) as ReturnType<typeof createElement>,
    );
    expect(html).toContain('data-testid="puck-block-offer_box"');
    expect(html).toContain("mantine-Card-root");
    expect(html).toContain("mantine-Rating-root");
    expect(html).toContain("CloudShield Pro");
    expect(html).toContain("61% OFF");
    expect(html).toContain("Code: SAVE61");
    expect(html).toContain("Claim Offer");
    expect(html).toContain("var(--tc-text-invert)");
  });

  it("renders SocialProofBlock with structured Mantine Cards and 5-star Rating", () => {
    const config = buildSocialProofBlock("var(--tc-primary)");
    const html = render(
      config.render({
        enabled: true,
        heading: "Verified Reviews",
        reviews: [{ author: "Alex", rating: "4.5", quote: "Solid speed and support." }],
      } as never) as ReturnType<typeof createElement>,
    );
    expect(html).toContain('data-testid="puck-block-social_proof"');
    expect(html).toContain("mantine-Card-root");
    expect(html).toContain("mantine-Rating-root");
    expect(html).toContain("Verified Reviews");
    expect(html).toContain("Alex");
    expect(html).toContain("Solid speed and support.");
  });

  it("renders green saved indicator and preserves settings-save testid in SettingsShell", () => {
    const html = render(
      createElement(SettingsShell, {
        title: "General",
        saved: true,
        dirty: false,
        onSave: () => {},
        children: createElement("div", null, "body"),
      }),
    );
    expect(html).toContain('data-testid="settings-save"');
    expect(html).toContain('data-testid="settings-saved-indicator"');
    expect(html).toContain("var(--tc-success-strong)");
  });
});
