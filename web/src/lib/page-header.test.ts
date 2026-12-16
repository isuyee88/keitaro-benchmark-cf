import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import PageHeader from "../components/PageHeader";

const root = process.cwd();
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

const render = (props: Parameters<typeof PageHeader>[0]) => renderToStaticMarkup(createElement(PageHeader, props));

describe("PageHeader shared page-title row", () => {
  it("renders the default header row with title, help, inline controls and right actions in order", () => {
    const html = render({
      title: "Users",
      help: createElement("a", { href: "#", className: "tc-link" }, "Help"),
      children: createElement("span", { "data-testid": "inline" }, "Inline"),
      actions: createElement("button", { type: "button", "data-testid": "primary-action" }, "Create"),
    });
    expect(html).toContain('<header class="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 lg:flex-nowrap">');
    expect(html).toContain('<h1 class="page-title mb-0">Users</h1>');
    expect(html).toContain('<a href="#" class="tc-link">Help</a>');
    expect(html).toContain('<div class="ml-auto flex flex-wrap items-center justify-end gap-2">');
    const order = ["<h1", "Help", "inline", "primary-action"];
    const positions = order.map((needle) => html.indexOf(needle));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("omits the action slot when there are no actions, and escapes the title", () => {
    const html = render({ title: "<b>Title</b>" });
    expect(html).toContain('<h1 class="page-title mb-0">&lt;b&gt;Title&lt;/b&gt;</h1>');
    expect(html).not.toContain("ml-auto");
  });

  it("lets callers override the row, title and action-slot layout classes", () => {
    const html = render({
      title: "Trends",
      className: "mb-3 flex flex-wrap items-center gap-2",
      titleClassName: "!mb-0 mr-2 shrink-0",
      actions: createElement("button", { type: "button" }, "Refresh"),
      actionsClassName: "ml-auto flex items-center gap-3",
    });
    expect(html).toContain('<header class="mb-3 flex flex-wrap items-center gap-2">');
    expect(html).toContain('<h1 class="page-title mb-0 !mb-0 mr-2 shrink-0">Trends</h1>');
    expect(html).toContain('<div class="ml-auto flex items-center gap-3">');
  });
});

describe("FE-P1a: first-batch pages share PageHeader", () => {
  const pages: Array<[string, string[]]> = [
    ["web/src/pages/settings/SettingsShell.tsx", ['data-testid="settings-help"', "help={", "actionsClassName="]],
    ["web/src/pages/Integrations.tsx", ["actions={", "shell.integrations.suggest"]],
    ["web/src/pages/Users.tsx", ['data-testid="user-create"', "actions={", "isAdmin ?"]],
    ["web/src/pages/Trends.tsx", ["actions={", "trends.granularity", "actionsClassName="]],
  ];
  for (const [page, markers] of pages) {
    it(`${page} renders its page title and key actions through PageHeader`, () => {
      const source = read(page);
      expect(source).toMatch(/from "\.\.\/(?:\.\.\/)?components\/PageHeader"/);
      expect(source).toContain("<PageHeader");
      expect(source).not.toContain('<h1 className="page-title');
      for (const marker of markers) expect(source, `${page} marker ${marker}`).toContain(marker);
    });
  }
});
