// #1641 Step 4 SSR guard: log details render as a right-side Mantine Drawer dialog while preserving
// the accessible name, field/copy/missing-field contracts and the optional children slot.
// Interaction (Esc stack, focus return, geometry, scroll lock) is covered by
// e2e/log-details.spec.ts and e2e/overlay-contract.spec.ts.
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { describe, expect, it, vi } from "vitest";

import LogRecordDetails from "../components/LogRecordDetails";
import { DETAIL_DRAWER_SIZE } from "../components/TcDetailDrawer";

vi.mock("../components/icons", () => ({ Icon: () => null }));

function render(node: ReturnType<typeof createElement>): string {
  // Vite transforms this tree with the classic runtime in tests, so fragments need React.Fragment.
  vi.stubGlobal("React", { createElement, Fragment });
  return renderToStaticMarkup(createElement(MantineProvider, { env: "test" as const }, node));
}

describe("#1641 Step 4 日志详情右侧 Drawer（SSR）", () => {
  it("抽屉宽度表达式保留 390px 视口 1rem 边距（374px），桌面封顶 480px", () => {
    expect(DETAIL_DRAWER_SIZE).toBe("min(480px, calc(100vw - 1rem))");
    expect(Math.min(480, 390 - 16)).toBe(374);
  });

  it("role=dialog 可访问名=title，字段/复制按钮/缺失字段/children 插槽全部在位", () => {
    const html = render(
      createElement(
        LogRecordDetails,
        {
          title: "Click details",
          fields: [
            { key: "clickId", label: "Click UUID", value: "c-1", state: "available" },
            { key: "ip", label: "IP", value: "203.0.113.10", state: "available" },
            { key: "osVersion", label: "OS version", value: "No value", state: "empty" },
          ],
          onClose: () => {},
        },
        createElement("span", { "data-testid": "child-marker" }, "history"),
      ),
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    const labelledBy = /aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(labelledBy).toBeTruthy();
    expect(html).toContain(`id="${labelledBy}"`);
    expect(html).toContain("Click details");
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain('data-testid="detail-drawer-body"');
    expect(html).not.toContain('data-testid="modal-body"');
    expect(html).toContain('data-testid="detail-clickId"');
    expect(html).toContain('data-testid="detail-ip"');
    expect(html).toContain('data-testid="detail-osVersion"');
    expect(html).toContain('data-testid="log-missing-fields-toggle"');
    expect(html).toContain('data-testid="child-marker"');
    // 可用字段渲染复制按钮；空值字段不可复制。
    expect(html).toContain('aria-label="Copy Click UUID"');
    expect(html).toContain('aria-label="Copy IP"');
    expect(html).not.toContain('aria-label="Copy OS version"');
  });

  it("无可用字段时仍给出空态，不出现幽灵详情", () => {
    const html = render(
      createElement(LogRecordDetails, {
        title: "Conversion details",
        fields: [{ key: "ip", label: "IP", value: "No value", state: "empty" }],
        onClose: () => {},
      }),
    );
    expect(html).toContain("No captured details");
    expect(html).not.toContain('aria-label="Copy IP"');
  });
});
