import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { UI_1641_BASELINE_CONTRACT } from "../components/ui-blocks/index";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

function openingTag(source: string, marker: string): string {
  const index = source.indexOf(marker);
  expect(index, `missing ${marker}`).toBeGreaterThanOrEqual(0);
  const start = source.lastIndexOf("<", index);
  const end = source.indexOf(">", index);
  expect(start, `missing opening tag for ${marker}`).toBeGreaterThanOrEqual(0);
  expect(end, `missing closing bracket for ${marker}`).toBeGreaterThan(0);
  return source.slice(start, end + 1);
}

describe("Issue #1641 create-button size baseline", () => {
  it("EntityListToolbar create button uses the shared sm baseline while keeping testids/position", () => {
    const source = read("../components/entity-list/EntityListToolbar.tsx");
    expect(source).toContain('data-testid="object-create"');
    expect(source).toContain("data-testid={`${name}-create`}");
    const button = openingTag(source, "data-testid={`${name}-create`}");
    expect(button).toContain(`size="${UI_1641_BASELINE_CONTRACT.createButtonSize}"`);
    expect(button).not.toContain('size="xs"');
    // Create stays before Import CSV / Groups / Help in the left action group.
    expect(source.indexOf("data-testid={`${name}-create`}")).toBeLessThan(
      source.indexOf("data-testid={`${name}-import-csv`}"),
    );
  });

  it("CloudflareDomainsPanel load/refresh action uses the sm baseline", () => {
    const source = read("../components/CloudflareDomainsPanel.tsx");
    const button = openingTag(source, 'data-testid="cf-domains-fetch"');
    expect(button).toContain(`size="${UI_1641_BASELINE_CONTRACT.createButtonSize}"`);
    expect(button).not.toContain('size="xs"');
    expect(source).toContain('data-testid="cloudflare-domains-panel"');
  });
});

describe("Issue #1641 SavedReportsPopover icon + safe error copy", () => {
  const source = read("../components/SavedReportsPopover.tsx");
  const icons = read("../components/icons.tsx");

  it("uses the bookmark icon instead of the column-picker columns icon", () => {
    expect(source).toContain('<Icon name="bookmark"');
    expect(source).not.toContain('<Icon name="columns"');
    expect(source).toContain('data-testid="saved-reports-trigger"');
    expect(source).toContain('aria-label={t("report.create.savedReportsOnPanel")}');
  });

  it("defines a distinct bookmark glyph and keeps the columns icon for ColumnPicker", async () => {
    expect(icons).toContain('| "bookmark"');
    expect(icons).toMatch(/bookmark:\s*<path/);
    expect(icons).toContain("columns: (");
    vi.stubGlobal("React", { createElement, Fragment });
    // icons.tsx evaluates JSX at module scope with the classic runtime; import after stubbing React.
    const { Icon } = await import("../components/icons");
    const html = renderToStaticMarkup(createElement(Icon, { name: "bookmark", width: 18, height: 18 }));
    vi.unstubAllGlobals();
    expect(html).toContain("<svg");
    expect(html).toContain("<path");
    expect(html).toContain('aria-hidden="true"');
  });

  it("replaces raw upstream error text with safe EmptyOrErrorState + retry", () => {
    expect(source).toContain("<EmptyOrErrorState");
    expect(source).toContain('testId="saved-reports-error"');
    expect(source).toContain('t("report.saved.listErrorTitle"');
    expect(source).toContain('t("report.saved.listErrorDescription"');
    expect(source).toContain('t("common.retry"');
    expect(source).toContain("listQ.refetch()");
    expect(source).not.toContain("listQ.error as Error");
    expect(source).not.toContain("err.message");
    expect(source).not.toContain("(listQ.error");
    // 400/409 mutation failures keep actionable server-guided copy (limit/budget, validation).
    expect(source).toContain("ApiError");
    expect(source).toContain("error.status === 409");
    expect(source).toContain("error.status === 400");
    expect(source).toContain("report.saved.limitOrBudget");
    expect(source).toContain("report.saved.invalidPayload");
    // Existing empty/list testids stay intact.
    expect(source).toContain("saved-reports-empty");
    expect(source).toContain('data-testid="saved-report-name-input"');
    expect(source).toContain('data-testid="saved-report-save-btn"');
  });
});

describe("Issue #1641 CloudflareDomainsPanel safe error copy", () => {
  const source = read("../components/CloudflareDomainsPanel.tsx");

  it("replaces raw error messages with safe copy and a load retry", () => {
    expect(source).toContain("<EmptyOrErrorState");
    expect(source).toContain('testId="cf-domains-error"');
    expect(source).toContain('t("domains.cloudflare.loadErrorTitle"');
    expect(source).toContain('t("domains.cloudflare.loadErrorDescription"');
    expect(source).toContain('t("domains.cloudflare.importErrorTitle"');
    expect(source).toContain('t("domains.cloudflare.importErrorDescription"');
    expect(source).toContain('t("common.retry"');
    expect(source).toContain("() => load.mutate()");
    expect(source).not.toContain("e.message");
    expect(source).not.toContain("Error ? e.message");
    expect(source).not.toMatch(/>\s*\{error\}\s*</);
    // Import failures keep actionable 400/409 hints instead of only a generic error.
    expect(source).toContain("ApiError");
    expect(source).toContain("cause.status === 409");
    expect(source).toContain("cause.status === 400");
    expect(source).toContain("importDuplicateDescription");
    expect(source).toContain("importInvalidDescription");
  });
});

describe("Issue #1641 ExportedReports search-empty action", () => {
  const source = read("../pages/reports/ExportedReports.tsx");

  it("offers clear-search on a search-empty result while preserving empty contracts", () => {
    expect(source).toContain('data-testid="exports-empty"');
    expect(source).toContain('t("report.exported.emptySearch")');
    expect(source).toContain('t("report.exported.empty")');
    expect(source).toContain('data-testid="exports-clear-search"');
    expect(source).toContain('t("common.clearSearch"');
    expect(source).toContain('change({ q: null, page: "1" })');
    expect(source).toContain('testId="exports-pagination"');
  });
});

describe("Issue #1641 CreateReport header and action order", () => {
  const page = read("../pages/CreateReport.tsx");
  const panel = read("../pages/create-report/ReportSavedPanel.tsx");

  it("renders the title and right actions through shared PageHeader", () => {
    expect(page).toContain("<PageHeader");
    expect(page).not.toContain("<header");
    expect(page).toContain('title={t("report.create.heading")}');
    expect(page).toContain("actions={");
    expect(page).toContain("<ReportSavedPanel");
    expect(page).toMatch(/titleClassName="[^"]*min-w-0/);
  });

  it("preserves Create → Saved → Refresh → Columns action order in ReportSavedPanel", () => {
    const create = panel.indexOf('t("report.create.create")');
    const saved = panel.indexOf("<SavedReportsPopover");
    const refresh = panel.indexOf('t("report.create.refresh")');
    const columns = panel.indexOf("<ColumnPicker");
    expect(create).toBeGreaterThanOrEqual(0);
    expect(saved).toBeGreaterThan(create);
    expect(refresh).toBeGreaterThan(saved);
    expect(columns).toBeGreaterThan(refresh);
  });
});
