// system-log-errors.test.ts —— Issue #1641 Steps 4/5：系统日志（Logs / S2S / 详情）安全错误与 Drawer 契约。
// 仓库单测运行在 node（无 DOM）：QueryErrorNotice 用 SSR 断言安全文案/角色/重试；
// 页面接线、空态抑制与详情 Drawer 以源码静态契约守护，交互行为由 e2e/maintenance-pagination.spec.ts、
// e2e/s2s-logs.spec.ts 的 Playwright 用例验证。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import QueryErrorNotice from "../components/QueryErrorNotice";
import { ApiError } from "./api";
import i18n from "./i18n";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const dshGlobal = globalThis as typeof globalThis & { React?: unknown };
if (!dshGlobal.React) dshGlobal.React = React;

const logs = read("../pages/maintenance/Logs.tsx");
const s2s = read("../pages/maintenance/S2SLogs.tsx");
const modals = read("../pages/maintenance/logs/LogsModals.tsx");

function render(node: ReturnType<typeof createElement>): string {
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  return renderToStaticMarkup(createElement(MantineProvider, { env: "test" as const }, node));
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en-US");
});

describe("Issue #1641 system log safe error contract", () => {
  it("Logs page uses the shared safe QueryErrorNotice with retry, never raw upstream text", () => {
    expect(logs).toContain('import QueryErrorNotice from "../../components/QueryErrorNotice"');
    expect(logs).toContain("<QueryErrorNotice");
    expect(logs).toMatch(/scope="log"/);
    expect(logs).toContain("error={error}");
    expect(logs).toContain("fetching={isFetching}");
    expect(logs).toContain("state.retryActive");
    expect(logs).not.toContain("(error as Error).message");
    expect(logs).not.toContain("maintenance.logs.loadFailed");
    // Error still suppresses the "No data" empty row.
    expect(logs).toContain("!loading && !error && rows.length === 0");
    // Existing table/page contracts remain.
    expect(logs).toContain('data-testid="logs-table"');
    expect(logs).toContain('data-testid="logs-page-range"');
    expect(logs).toContain('data-testid="maintenance-logs"');
  });

  it("S2S logs page uses the shared safe QueryErrorNotice with retry, never raw upstream text", () => {
    expect(s2s).toContain('import QueryErrorNotice from "../../components/QueryErrorNotice"');
    expect(s2s).toContain("<QueryErrorNotice");
    expect(s2s).toMatch(/scope="log"/);
    expect(s2s).toContain("error={query.error}");
    expect(s2s).toContain("query.refetch()");
    expect(s2s).not.toContain("query.error.message");
    expect(s2s).not.toContain("maintenance.s2s.loadFailed");
    // Failed reads keep rows/summary/empty copy suppressed.
    expect(s2s).toContain("!query.isError && !query.isPending");
    expect(s2s).toContain('data-testid="s2s-table"');
    expect(s2s).toContain('data-testid="s2s-summary"');
  });

  it("SSR: QueryErrorNotice renders safe reason copy and never the upstream message", () => {
    const html = render(
      createElement(QueryErrorNotice, {
        scope: "log",
        error: new ApiError("private upstream detail", 503),
        fetching: false,
        onRetry: async () => {},
      }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-testid="query-error-log"');
    expect(html).toContain("Unable to load the log");
    expect(html).toContain("Data is temporarily unavailable");
    expect(html).toContain("Retry");
    expect(html).not.toContain("private upstream detail");
  });

  it("SSR: 4xx reasons stay safe and 401 hides retry until re-authentication", () => {
    const forbidden = render(
      createElement(QueryErrorNotice, {
        scope: "log",
        error: new ApiError("private permission detail", 403),
        fetching: false,
        onRetry: async () => {},
      }),
    );
    expect(forbidden).toContain("You do not have permission to access this data");
    expect(forbidden).not.toContain("private permission detail");

    const expired = render(
      createElement(QueryErrorNotice, {
        scope: "log",
        error: new ApiError("private session detail", 401),
        fetching: false,
        onRetry: async () => {},
      }),
    );
    expect(expired).toContain("Your session has expired");
    expect(expired).not.toContain("private session detail");
    expect(expired).not.toContain("Retry");
  });
});

describe("Issue #1641 system log detail drawer", () => {
  it("LogDetailModal uses the shared right-side TcDetailDrawer and preserves props/fields", () => {
    expect(modals).toContain('import TcDetailDrawer from "../../../components/TcDetailDrawer"');
    const detailStart = modals.indexOf("export function LogDetailModal");
    expect(detailStart).toBeGreaterThan(-1);
    const detailFn = modals.slice(detailStart);
    expect(detailFn).toContain("<TcDetailDrawer");
    expect(detailFn).not.toContain("<Modal");
    expect(detailFn).toContain("maintenance.logs.detailTitle");
    expect(detailFn).toContain("<LogDetailFields detail={detail} logLabel={logLabel} />");
    expect(detailFn).toContain("onClose={onClose}");
    // Clean-log confirmation stays a centered Modal.
    expect(modals.slice(0, detailStart)).toContain("<Modal");
  });
});
