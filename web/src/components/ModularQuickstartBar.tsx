/**
 * @module web/src/components/ModularQuickstartBar
 * One-click channel preset cards displayed when the Puck landing canvas has 0 blocks.
 */
import { Badge, Button, Group, Paper, Text } from "@mantine/core";
import { BUILTIN_LANDING_PRESETS, THEME_CATALOG } from "../../../shared/landing-presets";

export default function ModularQuickstartBar({ onApplyPreset }: { onApplyPreset: (presetId: string) => void }) {
  return (
    <Paper withBorder p="sm" radius="sm" data-testid="modular-quickstart-bar" className="bg-[var(--tc-bg)]">
      <Group justify="space-between" mb="xs" wrap="wrap">
        <div>
          <Text size="sm" fw={600}>
            快速开局：选择一个过审高转化渠道模板
          </Text>
          <Text size="xs" c="dimmed">
            一键填充完整积木结构与皮肤，随后可在下方 Puck 画布自由拖拽修改，也可随时切到「实时预览」查看桌面/手机效果。
          </Text>
        </div>
      </Group>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {BUILTIN_LANDING_PRESETS.slice(0, 4).map((preset) => {
          const themeMeta = THEME_CATALOG.find((th) => th.id === preset.content.theme);
          const blockCount = preset.content.blocks?.length ?? 0;
          return (
            <div
              key={preset.id}
              className="flex flex-col justify-between gap-2 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2.5"
              style={themeMeta ? { borderTop: `3px solid ${themeMeta.accentColor}` } : undefined}
            >
              <div>
                <Group justify="space-between" gap={4} mb={4}>
                  <Badge size="xs" variant="light">
                    {preset.channel.toUpperCase()}
                  </Badge>
                  <Text size="xs" c="dimmed">
                    {blockCount} 个积木
                  </Text>
                </Group>
                <Text size="xs" fw={600} lineClamp={1} mb={2}>
                  {preset.name}
                </Text>
                <Text size="xs" c="dimmed" lineClamp={2}>
                  {preset.description}
                </Text>
              </div>
              <Button
                type="button"
                size="sm"
                variant="light"
                fullWidth
                data-testid={`modular-quickstart-${preset.id}`}
                onClick={() => onApplyPreset(preset.id)}
              >
                一键套用
              </Button>
            </div>
          );
        })}
      </div>
    </Paper>
  );
}
