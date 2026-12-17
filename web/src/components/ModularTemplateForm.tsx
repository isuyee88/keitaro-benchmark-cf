import { lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";
import type { Data } from "@puckeditor/core";
import { Badge, Button, Drawer, Group, Paper, Select, Stack, Tabs, Text, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  floatingConfigSchema,
  modularContentSchema,
  parseModularContent,
  trackingConfigSchema,
  type LandingThemeId,
  type ModularContent,
} from "../../../shared/landing-modular";
import { BUILTIN_LANDING_PRESETS, createDefaultBlock, THEME_CATALOG } from "../../../shared/landing-presets";
import { getToken } from "../lib/auth";
import { DialogDepth, layerZIndex, popupZIndex } from "../lib/dialog-layer";
import { modularContentToPuckData, puckDataToModularContent } from "../lib/puck-landing-adapter";
import {
  FloatingSettingsSection,
  SaveTemplateModal,
  TrackingSettingsSection,
  type SavedTemplateRecord,
} from "./ModularSettingsPanels";
import { R2MediaPickerModal } from "./R2MediaPickerModal";

const LazyPuckModularEditor = lazy(() => import("./PuckModularEditor"));

const PUCK_LOADING_FALLBACK = (
  <Paper withBorder p="xl" radius="sm">
    <Text size="sm" c="dimmed">
      Loading visual block editor…
    </Text>
  </Paper>
);

function emptyContent(): ModularContent {
  return modularContentSchema.parse({});
}

function ModularToolbar({
  themeName,
  accentColor,
  blockCount,
  onInsertImage,
  onOpenSettings,
  onOpenSaveModal,
}: {
  themeName: string;
  accentColor?: string;
  blockCount: number;
  onInsertImage: () => void;
  onOpenSettings: (tab: string) => void;
  onOpenSaveModal: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Group justify="space-between" wrap="wrap" gap="xs">
      <Group gap="xs" wrap="wrap">
        <Text fw={600} size="sm">
          {t("landingModular.sectionTitle", { defaultValue: "可视化积木着陆页工作台 (Puck)" })}
        </Text>
        <Badge size="sm" variant="light" style={accentColor ? { borderLeft: `3px solid ${accentColor}` } : undefined}>
          {themeName}
        </Badge>
        <Badge size="sm" variant="outline" color="gray">
          积木: {blockCount}
        </Badge>
      </Group>
      <Group gap="xs" wrap="wrap">
        <Button type="button" size="xs" variant="default" onClick={onInsertImage}>
          + R2 Image
        </Button>
        <Button
          type="button"
          size="xs"
          variant="light"
          data-testid="modular-settings-drawer-btn"
          onClick={() => onOpenSettings("templates")}
        >
          模板与皮肤
        </Button>
        <Button
          type="button"
          size="xs"
          variant="light"
          color="teal"
          data-testid="modular-advanced-drawer-btn"
          onClick={() => onOpenSettings("floating")}
        >
          浮动块与追踪
        </Button>
        <Button type="button" size="xs" variant="subtle" onClick={onOpenSaveModal}>
          另存为模板
        </Button>
      </Group>
    </Group>
  );
}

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
  const depth = useContext(DialogDepth);
  return (
    <Stack gap="sm">
      <Select
        size="sm"
        label="一键套用预设 / 已存模板"
        placeholder="选择渠道模板预设..."
        data={presetOptions}
        comboboxProps={{ zIndex: popupZIndex(depth) }}
        onChange={onApplyPreset}
        searchable
        clearable
      />
      <Select
        size="sm"
        label="视觉风格皮肤 (Theme Skin)"
        value={theme}
        comboboxProps={{ zIndex: popupZIndex(depth) }}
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

function ModularSettingsDrawer({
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
}) {
  const depth = useContext(DialogDepth) + 1;
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="right"
      size="lg"
      zIndex={layerZIndex(depth)}
      title="模板预设 · 皮肤 · 浮动块与追踪"
      data-testid="modular-settings-drawer"
    >
      <DialogDepth.Provider value={depth}>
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
      </DialogDepth.Provider>
    </Drawer>
  );
}

function useModularTemplateState(
  modularContentJson: string,
  onChangeTemplateUrl: (next: string) => void,
  onChangeModularContentJson: (next: string) => void,
) {
  const [savedTemplates, setSavedTemplates] = useState<SavedTemplateRecord[]>([]);
  const [puckKey, setPuckKey] = useState(0);
  const [mediaCallback, setMediaCallback] = useState<((url: string) => void) | null>(null);
  const parsed = useMemo(() => parseModularContent(modularContentJson) ?? emptyContent(), [modularContentJson]);
  const puckData = useMemo(() => modularContentToPuckData(parsed), [parsed]);

  useEffect(() => {
    const token = getToken();
    fetch("/api/admin/landings/templates", { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.json() as Promise<{ ok?: boolean; templates?: SavedTemplateRecord[] }>)
      .then((d) => {
        if (d.ok && Array.isArray(d.templates)) setSavedTemplates(d.templates);
      })
      .catch(() => {});
  }, []);

  const commit = (next: ModularContent, remountPuck = false) => {
    onChangeModularContentJson(JSON.stringify(next));
    if (remountPuck) setPuckKey((k) => k + 1);
  };

  const applyPresetOrSaved = (selectedId: string | null) => {
    if (!selectedId) return;
    const saved = savedTemplates.find((s) => s.id === selectedId);
    if (saved) {
      onChangeTemplateUrl(saved.template_url ?? "");
      onChangeModularContentJson(saved.modular_content_json);
      return setPuckKey((k) => k + 1);
    }
    const preset = BUILTIN_LANDING_PRESETS.find((p) => p.id === selectedId);
    if (preset) commit(modularContentSchema.parse(preset.content), true);
  };

  const handleToolbarInsertImage = () => {
    setMediaCallback(() => (url: string) => {
      const nextBlock = createDefaultBlock("rich_media", `blk_rich_media_${Date.now().toString(36).slice(-4)}`);
      nextBlock.props = { html: `<figure><img src="${url}" alt="Media" loading="lazy" /></figure>` };
      commit({ ...parsed, blocks: [...(parsed.blocks ?? []), nextBlock] }, true);
    });
  };

  const presetOptions = [
    ...savedTemplates.map((s) => ({ value: s.id, label: `[已存模板 · ${s.channel.toUpperCase()}] ${s.name}` })),
    ...BUILTIN_LANDING_PRESETS.map((p) => ({ value: p.id, label: `[内置预设] ${p.name}` })),
  ];

  return {
    savedTemplates,
    setSavedTemplates,
    puckKey,
    mediaCallback,
    setMediaCallback,
    parsed,
    puckData,
    commit,
    applyPresetOrSaved,
    handleToolbarInsertImage,
    presetOptions,
  };
}

export default function ModularTemplateForm({
  templateUrl,
  modularContentJson,
  onChangeTemplateUrl,
  onChangeModularContentJson,
}: {
  templateUrl: string;
  modularContentJson: string;
  onChangeTemplateUrl: (next: string) => void;
  onChangeModularContentJson: (next: string) => void;
}) {
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<string | null>("templates");
  const st = useModularTemplateState(modularContentJson, onChangeTemplateUrl, onChangeModularContentJson);
  const activeThemeMeta = THEME_CATALOG.find((th) => th.id === st.parsed.theme);

  return (
    <Paper withBorder p="sm" radius="md" data-testid="modular-template-form">
      <Stack gap="xs">
        <ModularToolbar
          themeName={activeThemeMeta?.name ?? st.parsed.theme}
          accentColor={activeThemeMeta?.accentColor}
          blockCount={st.parsed.blocks?.length ?? 0}
          onInsertImage={st.handleToolbarInsertImage}
          onOpenSettings={(tab) => {
            setSettingsTab(tab);
            setSettingsDrawerOpen(true);
          }}
          onOpenSaveModal={() => setSaveModalOpen(true)}
        />
        <Suspense fallback={PUCK_LOADING_FALLBACK}>
          <LazyPuckModularEditor
            puckKey={st.puckKey}
            data={st.puckData}
            theme={st.parsed.theme}
            onChangeData={(nextData: Data) => st.commit(puckDataToModularContent(nextData, st.parsed))}
            onPickImage={(cb) => st.setMediaCallback(() => cb)}
          />
        </Suspense>
      </Stack>
      <ModularSettingsDrawer
        opened={settingsDrawerOpen}
        tab={settingsTab}
        onClose={() => setSettingsDrawerOpen(false)}
        onTabChange={setSettingsTab}
        presetOptions={st.presetOptions}
        parsed={st.parsed}
        templateUrl={templateUrl}
        onApplyPreset={st.applyPresetOrSaved}
        onChangeTheme={(theme) => st.commit({ ...st.parsed, theme }, true)}
        onChangeTemplateUrl={onChangeTemplateUrl}
        onCommit={(next) => st.commit(next)}
        onOpenSaveModal={() => setSaveModalOpen(true)}
      />
      <SaveTemplateModal
        opened={saveModalOpen}
        onClose={() => setSaveModalOpen(false)}
        theme={st.parsed.theme}
        templateUrl={templateUrl}
        modularContentJson={JSON.stringify(st.parsed)}
        onSaved={(tpl) => st.setSavedTemplates((prev) => [tpl, ...prev])}
      />
      <R2MediaPickerModal
        opened={st.mediaCallback !== null}
        onClose={() => st.setMediaCallback(null)}
        onSelect={(url) => {
          st.mediaCallback?.(url);
          st.setMediaCallback(null);
        }}
      />
    </Paper>
  );
}
