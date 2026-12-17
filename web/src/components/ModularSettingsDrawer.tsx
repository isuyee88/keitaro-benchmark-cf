/**
 * @module web/src/components/ModularSettingsDrawer
 * 模板预设 / 皮肤 / 浮动块与追踪设置抽屉：复用 DrawerLayer + StackedSelect，
 * 支持从抽屉内打开 SaveTemplateModal 时继承抽屉 DialogDepth（避免同 z-index 兄弟碰撞）。
 */
import { useContext, type ReactNode } from "react";
import { Button, Drawer, Stack, Tabs, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  floatingConfigSchema,
  trackingConfigSchema,
  type LandingThemeId,
  type ModularContent,
} from "../../../shared/landing-modular";
import { THEME_CATALOG } from "../../../shared/landing-presets";
import { DialogDepth, layerZIndex } from "../lib/dialog-layer";
import { FloatingSettingsSection, TrackingSettingsSection } from "./ModularSettingsPanels";
import StackedSelect from "./StackedSelect";
import { DrawerLayer } from "./TcDetailDrawer";

function TemplatesTabPanel({
  presetOptions,
  theme,
  templateUrl,
  onApplyPreset,
  onChangeTheme,
  onChangeTemplateUrl,
  onOpenSaveModal,
}: {
  presetOptions: Array<{ value: string; label: string }>;
  theme: LandingThemeId;
  templateUrl: string;
  onApplyPreset: (id: string | null) => void;
  onChangeTheme: (theme: LandingThemeId) => void;
  onChangeTemplateUrl: (url: string) => void;
  onOpenSaveModal: () => void;
}) {
  return (
    <Stack gap="sm">
      <StackedSelect
        size="sm"
        label="一键套用预设 / 已存模板"
        placeholder="选择渠道模板预设..."
        data-testid="modular-preset-select"
        data={presetOptions}
        onChange={onApplyPreset}
        searchable
        clearable
      />
      <StackedSelect
        size="sm"
        label="视觉风格皮肤 (Theme Skin)"
        data-testid="modular-theme-select"
        value={theme}
        data={THEME_CATALOG.map((th) => ({ value: th.id, label: `${th.name} (${th.channel.toUpperCase()})` }))}
        onChange={(val) => val && onChangeTheme(val as LandingThemeId)}
      />
      <TextInput
        size="sm"
        label="外部 Cloudflare Pages 骨架 URL (留空则使用内置皮肤渲染)"
        placeholder="https://templates.pages.dev/skeleton.html"
        value={templateUrl}
        onChange={(e) => onChangeTemplateUrl(e.currentTarget.value)}
      />
      <Button type="button" size="xs" variant="light" onClick={onOpenSaveModal}>
        另存为新模板
      </Button>
    </Stack>
  );
}

function ModularSettingsTabs({
  tab,
  onTabChange,
  presetOptions,
  parsed,
  templateUrl,
  onApplyPreset,
  onChangeTheme,
  onChangeTemplateUrl,
  onCommit,
  onOpenSaveModal,
}: {
  tab: string | null;
  onTabChange: (tab: string | null) => void;
  presetOptions: Array<{ value: string; label: string }>;
  parsed: ModularContent;
  templateUrl: string;
  onApplyPreset: (id: string | null) => void;
  onChangeTheme: (theme: LandingThemeId) => void;
  onChangeTemplateUrl: (url: string) => void;
  onCommit: (next: ModularContent) => void;
  onOpenSaveModal: () => void;
}) {
  return (
    <Tabs value={tab} onChange={onTabChange}>
      <Tabs.List mb="sm">
        <Tabs.Tab value="templates">模板与皮肤</Tabs.Tab>
        <Tabs.Tab value="floating">浮动转化块</Tabs.Tab>
        <Tabs.Tab value="tracking">内联追踪</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="templates">
        <TemplatesTabPanel
          presetOptions={presetOptions}
          theme={parsed.theme}
          templateUrl={templateUrl}
          onApplyPreset={onApplyPreset}
          onChangeTheme={onChangeTheme}
          onChangeTemplateUrl={onChangeTemplateUrl}
          onOpenSaveModal={onOpenSaveModal}
        />
      </Tabs.Panel>
      <Tabs.Panel value="floating">
        <FloatingSettingsSection
          floating={floatingConfigSchema.parse(parsed.floating ?? {})}
          onChange={(floating) => onCommit({ ...parsed, floating })}
        />
      </Tabs.Panel>
      <Tabs.Panel value="tracking">
        <TrackingSettingsSection
          tracking={trackingConfigSchema.parse(parsed.tracking ?? {})}
          onChange={(tracking) => onCommit({ ...parsed, tracking })}
        />
      </Tabs.Panel>
    </Tabs>
  );
}

/** 模板设置抽屉：Esc 由 dialog-layer 栈顶独占（DrawerLayer），关闭 Mantine 自带 capture listener。 */
export default function ModularSettingsDrawer({
  opened,
  tab,
  onClose,
  onTabChange,
  presetOptions,
  parsed,
  templateUrl,
  onApplyPreset,
  onChangeTheme,
  onChangeTemplateUrl,
  onCommit,
  onOpenSaveModal,
  saveModal,
}: {
  opened: boolean;
  tab: string | null;
  onClose: () => void;
  onTabChange: (tab: string | null) => void;
  presetOptions: Array<{ value: string; label: string }>;
  parsed: ModularContent;
  templateUrl: string;
  onApplyPreset: (id: string | null) => void;
  onChangeTheme: (theme: LandingThemeId) => void;
  onChangeTemplateUrl: (url: string) => void;
  onCommit: (next: ModularContent) => void;
  onOpenSaveModal: () => void;
  /** Save-template modal rendered inside the drawer's DialogDepth so it stacks above the drawer
   *  instead of colliding with it at the same z-index when opened from the Templates tab. */
  saveModal?: ReactNode;
}) {
  const depth = useContext(DialogDepth) + 1;
  const { t } = useTranslation();
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="right"
      size="lg"
      zIndex={layerZIndex(depth)}
      title="模板预设 · 皮肤 · 浮动块与追踪"
      closeOnEscape={false}
      lockScroll={depth === 1}
      trapFocus
      returnFocus
      closeButtonProps={{ "aria-label": t("common.close", { defaultValue: "Close" }) }}
    >
      <DrawerLayer onClose={onClose}>
        <div data-testid="modular-settings-drawer">
          <div data-testid="modular-settings-drawer-body">
            <ModularSettingsTabs
              tab={tab}
              onTabChange={onTabChange}
              presetOptions={presetOptions}
              parsed={parsed}
              templateUrl={templateUrl}
              onApplyPreset={onApplyPreset}
              onChangeTheme={onChangeTheme}
              onChangeTemplateUrl={onChangeTemplateUrl}
              onCommit={onCommit}
              onOpenSaveModal={onOpenSaveModal}
            />
          </div>
        </div>
        {saveModal}
      </DrawerLayer>
    </Drawer>
  );
}
