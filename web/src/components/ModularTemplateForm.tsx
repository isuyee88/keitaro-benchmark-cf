import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { Data } from "@puckeditor/core";
import { Alert, Badge, Button, Group, Paper, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  modularContentSchema,
  parseModularContent,
  type LandingThemeId,
  type ModularContent,
} from "../../../shared/landing-modular";
import { BUILTIN_LANDING_PRESETS, createDefaultBlock, THEME_CATALOG } from "../../../shared/landing-presets";
import { apiFetch } from "../lib/api";
import { modularContentToPuckData, puckDataToModularContent } from "../lib/puck-landing-adapter";
import ModularSettingsDrawer from "./ModularSettingsDrawer";
import { SaveTemplateModal, type SavedTemplateRecord } from "./ModularSettingsPanels";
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

function useModularTemplateState(
  modularContentJson: string,
  onChangeTemplateUrl: (next: string) => void,
  onChangeModularContentJson: (next: string) => void,
) {
  const { t } = useTranslation();
  const [savedTemplates, setSavedTemplates] = useState<SavedTemplateRecord[]>([]);
  const [templateLoadError, setTemplateLoadError] = useState<string | null>(null);
  const [puckKey, setPuckKey] = useState(0);
  const [mediaCallback, setMediaCallback] = useState<((url: string) => void) | null>(null);
  const parsed = useMemo(() => parseModularContent(modularContentJson) ?? emptyContent(), [modularContentJson]);
  const puckData = useMemo(() => modularContentToPuckData(parsed), [parsed]);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<{ ok?: boolean; templates?: SavedTemplateRecord[] }>("/api/admin/landings/templates", {
      signal: controller.signal,
    })
      .then((d) => {
        if (d.ok && Array.isArray(d.templates)) setSavedTemplates(d.templates);
        setTemplateLoadError(null);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setTemplateLoadError(t("landingModular.loadTemplatesFailed", { defaultValue: "已存模板加载失败，请稍后重试" }));
      });
    return () => controller.abort();
  }, [t]);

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
    templateLoadError,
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

/** 保存模板弹窗的薄包装：props 在抽屉内/工具栏两个入口保持一致。 */
function SaveTemplateModalSlot({
  opened,
  theme,
  templateUrl,
  parsed,
  onClose,
  onSaved,
}: {
  opened: boolean;
  theme: LandingThemeId;
  templateUrl: string;
  parsed: ModularContent;
  onClose: () => void;
  onSaved: (tpl: SavedTemplateRecord) => void;
}) {
  return (
    <SaveTemplateModal
      opened={opened}
      onClose={onClose}
      theme={theme}
      templateUrl={templateUrl}
      modularContentJson={JSON.stringify(parsed)}
      onSaved={onSaved}
    />
  );
}

/** 记录保存模板弹窗的入口：从抽屉内打开时必须嵌进抽屉的 DialogDepth，避免与抽屉同 z-index 并列。 */
function useSaveModalState() {
  const [open, setOpen] = useState(false);
  const [fromDrawer, setFromDrawer] = useState(false);
  return {
    open,
    fromDrawer,
    openFromToolbar: () => {
      setFromDrawer(false);
      setOpen(true);
    },
    openFromDrawer: () => {
      setFromDrawer(true);
      setOpen(true);
    },
    close: () => setOpen(false),
  };
}

function TemplateLoadErrorBanner({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <Alert color="red" variant="light" data-testid="modular-template-load-error">
      {error}
    </Alert>
  );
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
  const saveModal = useSaveModalState();
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<string | null>("templates");
  const st = useModularTemplateState(modularContentJson, onChangeTemplateUrl, onChangeModularContentJson);
  const activeThemeMeta = THEME_CATALOG.find((th) => th.id === st.parsed.theme);
  const saveSlot = (
    <SaveTemplateModalSlot
      opened={saveModal.open}
      onClose={saveModal.close}
      theme={st.parsed.theme}
      templateUrl={templateUrl}
      parsed={st.parsed}
      onSaved={(tpl) => st.setSavedTemplates((prev) => [tpl, ...prev])}
    />
  );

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
          onOpenSaveModal={saveModal.openFromToolbar}
        />
        <TemplateLoadErrorBanner error={st.templateLoadError} />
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
        onOpenSaveModal={saveModal.openFromDrawer}
        saveModal={saveModal.fromDrawer ? saveSlot : undefined}
      />
      {!saveModal.fromDrawer && saveSlot}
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
