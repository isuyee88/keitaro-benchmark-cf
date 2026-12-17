import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { MantineProvider } from "@mantine/core";
import type { ArchiveState } from "./archive";
import { HelpProvider } from "../components/HelpPanel";

vi.hoisted(() => {
  // icons.tsx uses classic JSX runtime without explicit React import; ensure global React in Node SSR test
  (globalThis as unknown as { React?: unknown }).React = undefined;
});
(globalThis as unknown as { React?: typeof React }).React = React;
const { default: Archive } = await import("../pages/maintenance/Archive");

function renderArchiveMarkup(qc: QueryClient, entry = "/maintenance/archive") {
  return renderToStaticMarkup(
    createElement(
      MantineProvider,
      { env: "test" as const },
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          MemoryRouter,
          { initialEntries: [entry] },
          createElement(HelpProvider, null, createElement(Archive)),
        ),
      ),
    ),
  );
}

describe("Archive pagination, tab caching, and table skeleton (#1651)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders table skeleton (aria-busy) while pending instead of replacing the panel with plain Loading text", () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    const html = renderArchiveMarkup(qc);
    expect(html).toContain('data-testid="archive-tab-campaigns"');
    expect(html).toContain('data-testid="archive-table"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('data-testid="archive-loading"');
  });

  it("renders cached paginated rows and MantinePager with preserved row/action testids", () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    const sample: ArchiveState = {
      entity: "offers",
      retentionDays: 60,
      purged: 0,
      counts: {
        campaigns: 0,
        flows: 0,
        offers: 65,
        landings: 0,
        sources: 0,
        networks: 0,
        groups: 0,
        domains: 0,
      },
      total: 65,
      limit: 50,
      offset: 0,
      rows: [
        {
          id: "o-1",
          name: "Offer One",
          created_at: "2026-10-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
          archived_at: "2026-11-01T00:00:00.000Z",
        },
      ],
    };
    qc.setQueryData(["archive", "offers", 1, 50], sample);

    const html = renderArchiveMarkup(qc, "/maintenance/archive?tab=offers");
    expect(html).toContain('data-testid="archive-retention"');
    expect(html).toContain('data-testid="archive-row-o-1"');
    expect(html).toContain('data-testid="archive-restore-o-1"');
    expect(html).toContain('data-testid="archive-purge-o-1"');
    expect(html).toContain('data-testid="archive-delete-all"');
    expect(html).toContain('data-testid="archive-pagination"');
    expect(html).toContain('data-testid="archive-page-range"');
    expect(html).toContain("65");
  });
});
