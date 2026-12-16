import { useEffect, useState } from "react";
import { Accordion, Badge, Button, Group, Paper, Select, Stack, Switch, Text, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  floatingConfigSchema,
  modularContentSchema,
  parseModularContent,
  trackingConfigSchema,
  type LandingThemeId,
  type ModularBlock,
  type ModularBlockType,
  type ModularContent,
} from "../../../shared/landing-modular";
import {
  BLOCK_CATALOG,
  BUILTIN_LANDING_PRESETS,
  createDefaultBlock,
  THEME_CATALOG,
} from "../../../shared/landing-presets";
import { getToken } from "../lib/auth";
import BlockPropEditor from "./BlockPropEditors";
import {
  FloatingSettingsSection,
  SaveTemplateModal,
  TrackingSettingsSection,
  type SavedTemplateRecord,
} from "./ModularSettingsPanels";
import { R2MediaPickerModal } from "./R2MediaPickerModal";

function emptyContent(): ModularContent {
  return modularContentSchema.parse({});
}

function nextBlockId(type: ModularBlockType): string {
  return `blk_${type}_${Date.now().toString(36).slice(-4)}`;
}

function BlockComposerCard({
  block,
  index,
  total,
  onToggle,
  onMove,
  onDuplicate,
  onDelete,
  onChangeProps,
  onPickImage,
}: {
  block: ModularBlock;
  index: number;
  total: number;
  onToggle: (enabled: boolean) => void;
  onMove: (delta: -1 | 1) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onChangeProps: (nextProps: Record<string, unknown>) => void;
  onPickImage: (applyUrl: (url: string) => void) => void;
}) {
  const [expanded, setExpanded] = useState(index === 0);
  const meta = BLOCK_CATALOG.find((c) => c.type === block.type);
  return (
    <Paper withBorder p="xs" radius="sm" data-testid={`block-card-${block.type}`}>
      <Group justify="space-between" gap="xs" wrap="wrap">
        <Group gap="xs">
          <Switch
            size="xs"
            checked={block.enabled !== false}
            onChange={(e) => onToggle(e.currentTarget.checked)}
            aria-label="Toggle block"
          />
          <Badge size="sm" variant="light">
            {meta?.label ?? block.type}
          </Badge>
        </Group>
        <Group gap={4}>
          <Button type="button" size="xs" variant="subtle" disabled={index === 0} onClick={() => onMove(-1)}>
            ↑
          </Button>
          <Button type="button" size="xs" variant="subtle" disabled={index === total - 1} onClick={() => onMove(1)}>
            ↓
          </Button>
          <Button type="button" size="xs" variant="subtle" onClick={onDuplicate}>
            复制
          </Button>
          <Button type="button" size="xs" variant="default" onClick={() => setExpanded((v) => !v)}>
            {expanded ? "收起" : "编辑"}
          </Button>
          <Button type="button" size="xs" variant="subtle" color="red" onClick={onDelete}>
            ×
          </Button>
        </Group>
      </Group>
      {expanded ? (
        <div className="mt-3 border-t border-gray-200 pt-3">
          <BlockPropEditor block={block} onChange={onChangeProps} onPickImage={onPickImage} />
        </div>
      ) : null}
    </Paper>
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
  const { t } = useTranslation();
  const [savedTemplates, setSavedTemplates] = useState<SavedTemplateRecord[]>([]);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [mediaCallback, setMediaCallback] = useState<((url: string) => void) | null>(null);
  const parsed = parseModularContent(modularContentJson) ?? emptyContent();
  const blocks = parsed.blocks ?? [];
  const floating = floatingConfigSchema.parse(parsed.floating ?? {});
  const tracking = trackingConfigSchema.parse(parsed.tracking ?? {});

  useEffect(() => {
    const token = getToken();
    fetch("/api/admin/landings/templates", { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.json() as Promise<{ ok?: boolean; templates?: SavedTemplateRecord[] }>)
      .then((d) => {
        if (d.ok && Array.isArray(d.templates)) setSavedTemplates(d.templates);
      })
      .catch(() => {});
  }, []);

  const commit = (next: ModularContent) => onChangeModularContentJson(JSON.stringify(next));

  const applyPresetOrSaved = (selectedId: string | null) => {
    if (!selectedId) return;
    const saved = savedTemplates.find((s) => s.id === selectedId);
    if (saved) {
      onChangeTemplateUrl(saved.template_url ?? "");
      onChangeModularContentJson(saved.modular_content_json);
      return;
    }
    const preset = BUILTIN_LANDING_PRESETS.find((p) => p.id === selectedId);
    if (preset) commit(modularContentSchema.parse(preset.content));
  };

  const moveBlock = (idx: number, delta: -1 | 1) => {
    const next = [...blocks];
    const target = idx + delta;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    commit({ ...parsed, blocks: next });
  };

  const presetOptions = [
    ...savedTemplates.map((s) => ({ value: s.id, label: `[已存模板 · ${s.channel.toUpperCase()}] ${s.name}` })),
    ...BUILTIN_LANDING_PRESETS.map((p) => ({ value: p.id, label: `[内置预设] ${p.name}` })),
  ];

  return (
    <Paper withBorder p="md" radius="md" data-testid="modular-template-form">
      <Stack gap="sm">
        <Group justify="space-between" wrap="wrap">
          <Text fw={600} size="sm">
            {t("landingModular.sectionTitle", { defaultValue: "WordPress 式积木着陆页与模板拼装台" })}
          </Text>
          <Button type="button" size="xs" variant="light" onClick={() => setSaveModalOpen(true)}>
            另存为新模板
          </Button>
        </Group>

        <div className="grid gap-2 sm:grid-cols-2">
          <Select
            size="sm"
            label="一键套用预设 / 已存模板"
            placeholder="选择渠道模板预设..."
            data={presetOptions}
            onChange={applyPresetOrSaved}
            searchable
            clearable
          />
          <Select
            size="sm"
            label="视觉风格皮肤 (Theme Skin)"
            value={parsed.theme}
            data={THEME_CATALOG.map((th) => ({ value: th.id, label: `${th.name} (${th.channel.toUpperCase()})` }))}
            onChange={(val) => val && commit({ ...parsed, theme: val as LandingThemeId })}
          />
        </div>

        <TextInput
          size="sm"
          label="外部 Cloudflare Pages 骨架 URL (留空则自动使用内置皮肤渲染)"
          placeholder="https://templates.pages.dev/skeleton.html"
          value={templateUrl}
          onChange={(e) => onChangeTemplateUrl(e.currentTarget.value)}
        />

        <Stack gap="xs">
          <Group justify="space-between">
            <Text size="xs" fw={600}>
              已选积木模块 ({blocks.length})
            </Text>
            <Select
              size="xs"
              w={230}
              placeholder="+ 添加积木模块..."
              value={null}
              data={BLOCK_CATALOG.map((b) => ({ value: b.type, label: `+ ${b.label}` }))}
              onChange={(val) => {
                if (!val) return;
                commit({
                  ...parsed,
                  blocks: [
                    ...blocks,
                    createDefaultBlock(val as ModularBlockType, nextBlockId(val as ModularBlockType)),
                  ],
                });
              }}
            />
          </Group>
          {blocks.length === 0 ? (
            <Paper withBorder p="sm" radius="sm">
              <Text size="xs" c="dimmed">
                当前尚未添加积木模块。请从上方“一键套用预设”选一套起点模板，或点击右侧“+ 添加积木模块”自由堆叠。
              </Text>
            </Paper>
          ) : null}
          {blocks.map((blk, idx) => (
            <BlockComposerCard
              key={blk.id}
              block={blk}
              index={idx}
              total={blocks.length}
              onToggle={(enabled) =>
                commit({ ...parsed, blocks: blocks.map((b, i) => (i === idx ? { ...b, enabled } : b)) })
              }
              onMove={(d) => moveBlock(idx, d)}
              onDuplicate={() =>
                commit({
                  ...parsed,
                  blocks: [
                    ...blocks.slice(0, idx + 1),
                    { ...blk, id: nextBlockId(blk.type) },
                    ...blocks.slice(idx + 1),
                  ],
                })
              }
              onDelete={() => commit({ ...parsed, blocks: blocks.filter((_, i) => i !== idx) })}
              onChangeProps={(props) =>
                commit({ ...parsed, blocks: blocks.map((b, i) => (i === idx ? { ...b, props } : b)) })
              }
              onPickImage={(cb) => setMediaCallback(() => cb)}
            />
          ))}
        </Stack>

        <Accordion variant="separated" radius="sm">
          <Accordion.Item value="floating">
            <Accordion.Control>
              <Text size="xs" fw={600}>
                浮动转化块（Sticky Bar / 倒计时 / 悬浮目录）
              </Text>
            </Accordion.Control>
            <Accordion.Panel>
              <FloatingSettingsSection floating={floating} onChange={(next) => commit({ ...parsed, floating: next })} />
            </Accordion.Panel>
          </Accordion.Item>
          <Accordion.Item value="tracking">
            <Accordion.Control>
              <Text size="xs" fw={600}>
                内联追踪（Sub ID 宏参数 / Pixel 自动载入）
              </Text>
            </Accordion.Control>
            <Accordion.Panel>
              <TrackingSettingsSection tracking={tracking} onChange={(next) => commit({ ...parsed, tracking: next })} />
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      </Stack>

      <SaveTemplateModal
        opened={saveModalOpen}
        onClose={() => setSaveModalOpen(false)}
        theme={parsed.theme}
        templateUrl={templateUrl}
        modularContentJson={JSON.stringify(parsed)}
        onSaved={(tpl) => setSavedTemplates((prev) => [tpl, ...prev])}
      />
      <R2MediaPickerModal
        opened={mediaCallback !== null}
        onClose={() => setMediaCallback(null)}
        onSelect={(url) => {
          mediaCallback?.(url);
          setMediaCallback(null);
        }}
      />
    </Paper>
  );
}
