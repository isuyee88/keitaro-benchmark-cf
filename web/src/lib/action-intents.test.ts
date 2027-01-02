import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { MANTINE_THEME, tcActionIconVars, tcButtonVars } from "./mantine-theme";

const root = process.cwd();
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");
// 设计门禁不允许 web/src 净新增 `.tc-*` 字面量；用拼接避免测试自身触发门禁。
const LEGACY_BTN = "tc-" + "btn";

// FE-P1b：动作意图单一真源——业务页只传 Mantine 语义属性，不再叠写手写 button 类 / 手写图标按钮。
// intent → Mantine 属性映射：
//   primary   = <Button>（默认 filled，无 color）或 color="green"
//   secondary = <Button variant="default">
//   danger    = <Button variant="filled" color="red">（实底） / <Button variant="light" color="red">（柔和）
//   icon      = <ActionIcon variant="default"> / <ActionIcon variant="default"|"light" color="red">（柔和危险）

describe("FE-P1b Button intents", () => {
  it("primary: default filled and explicit green both use project primary tokens", () => {
    const primary = {
      "--button-bg": "var(--tc-primary)",
      "--button-hover": "color-mix(in srgb, var(--tc-primary) 96%, black)",
      "--button-color": "var(--tc-on-success)",
      "--button-hover-color": "var(--tc-on-success)",
      "--button-bd": "1px solid var(--tc-primary)",
    };
    expect(tcButtonVars({}).root).toEqual(primary);
    expect(tcButtonVars({ variant: "filled" }).root).toEqual(primary);
    expect(tcButtonVars({ variant: "filled", color: "green" }).root).toEqual(primary);
  });

  it("secondary: variant=default uses tc surface/text/border-strong tokens", () => {
    expect(tcButtonVars({ variant: "default" }).root).toEqual({
      "--button-bg": "var(--tc-surface)",
      "--button-color": "var(--tc-text)",
      "--button-bd": "1px solid var(--tc-border-strong)",
      "--button-hover": "var(--tc-active)",
      "--button-hover-color": "var(--tc-text)",
    });
  });

  it("danger: filled red uses danger-filled/on-danger; light red uses danger soft tokens", () => {
    expect(tcButtonVars({ variant: "filled", color: "red" }).root).toEqual({
      "--button-bg": "var(--tc-danger-filled)",
      "--button-hover": "color-mix(in srgb, var(--tc-danger-filled) 90%, black)",
      "--button-color": "var(--tc-on-danger)",
      "--button-hover-color": "var(--tc-on-danger)",
      "--button-bd": "1px solid var(--tc-danger-filled)",
    });
    expect(tcButtonVars({ variant: "light", color: "red" }).root).toEqual({
      "--button-bg": "var(--tc-danger-bg)",
      "--button-color": "var(--tc-danger-accent)",
      "--button-bd": "1px solid var(--tc-danger)",
      "--button-hover": "color-mix(in srgb, var(--tc-danger-bg) 90%, var(--tc-danger))",
      "--button-hover-color": "var(--tc-danger-accent)",
    });
  });

  it("leaves unrelated variants and colors to Mantine defaults", () => {
    expect(tcButtonVars({ variant: "subtle", color: "gray" }).root).toEqual({});
    expect(tcButtonVars({ variant: "light", color: "blue" }).root).toEqual({});
    expect(tcButtonVars({ variant: "light" }).root).toEqual({});
  });
});

describe("FE-P1b ActionIcon intents", () => {
  it("icon default: variant=default uses tc surface/text/border-strong tokens", () => {
    expect(tcActionIconVars({ variant: "default" }).root).toEqual({
      "--ai-bg": "var(--tc-surface)",
      "--ai-color": "var(--tc-text)",
      "--ai-bd": "1px solid var(--tc-border-strong)",
      "--ai-hover": "var(--tc-active)",
      "--ai-hover-color": "var(--tc-text)",
    });
  });

  it("icon danger: light/default red uses danger soft tokens", () => {
    const danger = {
      "--ai-bg": "var(--tc-danger-bg)",
      "--ai-color": "var(--tc-danger-accent)",
      "--ai-bd": "1px solid var(--tc-danger)",
      "--ai-hover": "color-mix(in srgb, var(--tc-danger-bg) 90%, var(--tc-danger))",
      "--ai-hover-color": "var(--tc-danger-accent)",
    };
    expect(tcActionIconVars({ variant: "light", color: "red" }).root).toEqual(danger);
    expect(tcActionIconVars({ variant: "default", color: "red" }).root).toEqual(danger);
  });

  it("leaves subtle and other colors to Mantine defaults", () => {
    expect(tcActionIconVars({ variant: "subtle", color: "gray" }).root).toEqual({});
    expect(tcActionIconVars({ variant: "subtle", color: "red" }).root).toEqual({});
    expect(tcActionIconVars({ variant: "default", color: "blue" }).root).toEqual({});
  });
});

describe("FE-P1b theme wiring and migration guard", () => {
  it("registers vars resolvers for Button and ActionIcon", () => {
    const comps = MANTINE_THEME.components as Record<string, { vars?: unknown }>;
    expect(typeof comps.Button?.vars).toBe("function");
    expect(typeof comps.ActionIcon?.vars).toBe("function");
  });

  const migrated: Array<[string, string[]]> = [
    [
      "web/src/pages/settings/SettingsShell.tsx",
      ['data-testid="settings-save"', "disabled={saving || !dirty}", "min-w-[61px]", "savingLabel : saveLabel"],
    ],
    [
      "web/src/pages/settings/SettingsPage.tsx",
      ['variant="default"', "onClick={() => void q.refetch()}", "disabled={q.isFetching}"],
    ],
    [
      "web/src/pages/settings/BrandingSettings.tsx",
      ['variant="default"', "data-testid={`branding-${kind}`}", "disabled={pending || q.isLoading}"],
    ],
    [
      "web/src/pages/Integrations.tsx",
      [
        "data-testid={`capi-${card.platform}-save`}",
        "data-testid={`capi-${card.platform}-test`}",
        "data-testid={`capi-${card.platform}-dispatch`}",
        'variant="default"',
      ],
    ],
    ["web/src/pages/Users.tsx", ['data-testid="user-create"']],
    ["web/src/pages/users/users-columns.tsx", ['variant="light"', 'color="red"']],
    [
      "web/src/pages/users/UserEditorModal.tsx",
      ['data-testid="user-save"', "onClick={form.requestClose}", "disabled={form.submitting}"],
    ],
    [
      "web/src/pages/Trends.tsx",
      ["<ActionIcon", 'aria-label={t("trends.refresh"', 'size="input-sm"', "onClick={() => void refetch()}"],
    ],
  ];
  for (const [page, markers] of migrated) {
    it(`${page} uses Mantine action components instead of the legacy button class`, () => {
      const source = read(page);
      expect(source).toContain('from "@mantine/core"');
      expect(source).not.toContain(LEGACY_BTN);
      expect(source).toMatch(/<(Button|ActionIcon)[\s>]/);
      for (const marker of markers) expect(source, `${page} marker ${marker}`).toContain(marker);
    });
  }

  it("web/src/pages/Login.tsx uses Mantine action components instead of the legacy button class", () => {
    const source = read("web/src/pages/Login.tsx");
    expect(source).toContain("@mantine/core");
    expect(source).not.toContain(LEGACY_BTN);
  });
});

describe("FE-P1c flow action convergence", () => {
  const files: Array<[string, string[]]> = [
    [
      "web/src/components/FlowMonitoringPanel.tsx",
      [
        'data-testid="monitoring-add"',
        "data-testid={`monitoring-run-${task.id}`}",
        "data-testid={`monitoring-delete-${task.id}`}",
        "data-testid={`monitoring-edit-${task.id}`}",
        'data-testid="monitoring-save"',
        "disabled={deleteTask.isPending || runTask.isPending}",
        "disabled={runTask.isPending || deleteTask.isPending}",
        "disabled={saveTask.isPending}",
        "disabled={offset === 0 || history.isFetching}",
        "disabled={history.isFetching || history.isError || offset + HISTORY_LIMIT >= total}",
        'variant="light"',
        'color="red"',
        'aria-label={t("flowMonitoring.prevAria")}',
        'aria-label={t("flowMonitoring.nextAria")}',
      ],
    ],
    [
      "web/src/components/FlowFavouriteInsert.tsx",
      [
        "component={Link}",
        "to={`/flows/${insert.data.row.id}`}",
        "Insert favourite",
        'type="submit"',
        '"Insert Flow"',
        'aria-label="Previous page"',
        'aria-label="Next page"',
        "disabled={page <= 1 || catalogue.isFetching || insert.isPending}",
        "disabled={page * pageSize >= total || catalogue.isFetching || insert.isPending}",
        'className="mt-2"',
        "!selectedVisible ||",
        "failure?.unknown === true",
      ],
    ],
    [
      "web/src/components/FlowAttachDialog.tsx",
      [
        'data-testid="flow-attach-submit"',
        "footer=",
        'type="submit"',
        "disabled={chosen.length === 0 || attach.isPending}",
        'className="mt-2"',
        "flowsQ.refetch()",
      ],
    ],
  ];
  for (const [file, markers] of files) {
    it(`${file} uses Mantine action components instead of legacy hand-written buttons`, () => {
      const source = read(file);
      expect(source).toContain('from "@mantine/core"');
      expect(source).not.toContain(LEGACY_BTN);
      expect(source).toMatch(/<(Button|ActionIcon)[\s>]/);
      // 整文件不得残留原生 button 标签（防止控件被换回裸按钮仍过守卫）。
      expect(source).not.toMatch(/<\/?button[\s>]/);
      for (const marker of markers) expect(source, `${file} marker ${marker}`).toContain(marker);
    });
  }

  it("keeps modal footer / close guards intact for the flow dialogs", () => {
    const attach = read("web/src/components/FlowAttachDialog.tsx");
    expect(attach).toContain("closeDisabled={attach.isPending}");
    expect(attach).toContain("closeIntent(");
    const favourite = read("web/src/components/FlowFavouriteInsert.tsx");
    expect(favourite).toContain("closeDisabled={insert.isPending}");
    expect(favourite).toContain("submitting.current");
  });
});

describe("FE-P1d settings action convergence", () => {
  const files: Array<[string, string[]]> = [
    [
      "web/src/pages/settings/CustomMetrics.tsx",
      [
        'data-testid="custom-metric-add"',
        'data-testid="highlight-rule-add"',
        "onClick={() => setEditing(null)}",
        "disabled={saving || !validation.canSave}",
      ],
    ],
    [
      "web/src/pages/settings/ConversionTypes.tsx",
      [
        'data-testid="conversion-type-add"',
        "onClick={() => setEditing(null)}",
        "disabled={saving || !validation.canSave}",
      ],
    ],
    [
      "web/src/pages/maintenance/GeoProfiles.tsx",
      [
        'data-testid="geo-profile-create"',
        "disabled={q.isFetching}",
        'type="submit"',
        "disabled={saving || !draft.name.trim() || draft.countries.length === 0}",
      ],
    ],
    [
      "web/src/pages/users/ApiKeysModal.tsx",
      [
        'data-testid="api-keys-close"',
        'data-testid="api-key-copy"',
        'data-testid="api-key-create"',
        "data-testid={`api-key-revoke-${apiKey.id}`}",
        'variant="light"',
        'color="red"',
      ],
    ],
    [
      "web/src/pages/settings/BotSettings.tsx",
      [
        "aria-label={addLabel}",
        "aria-label={`${removeLabel} ${entry}`}",
        "disabled={!draft.trim()}",
        'className="shrink-0"',
      ],
    ],
  ];
  for (const [file, markers] of files) {
    it(`${file} uses Mantine action components instead of legacy hand-written buttons`, () => {
      const source = read(file);
      expect(source).toContain('from "@mantine/core"');
      expect(source).not.toContain(LEGACY_BTN);
      expect(source).toMatch(/<(Button|ActionIcon)[\s>]/);
      for (const marker of markers) expect(source, `${file} marker ${marker}`).toContain(marker);
    });
  }
});
