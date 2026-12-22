import type { ReactNode } from "react";
import { Badge, Button, Group, Stack, Text, TextInput } from "@mantine/core";
import type { BlockDeviceVisibility, ModularBlockType } from "../../../shared/landing-modular";
import { BLOCK_CATALOG, createDefaultBlock } from "../../../shared/landing-presets";
import type { PuckLandingBlockProps } from "../lib/puck-landing-adapter";

export const ENABLED_FIELD = {
  type: "radio" as const,
  label: "模块状态",
  options: [
    { label: "启用", value: true },
    { label: "停用", value: false },
  ],
};

export const DEVICE_VISIBILITY_FIELD = {
  type: "radio" as const,
  label: "展示终端",
  options: [
    { label: "全端显示", value: "all" },
    { label: "仅移动端", value: "mobile" },
    { label: "仅桌面端", value: "desktop" },
  ],
};

export const ANCHOR_ID_FIELD = {
  type: "text" as const,
  label: "锚点 ID（可选，如 pricing）",
};

export function labelFor(type: ModularBlockType): string {
  return BLOCK_CATALOG.find((b) => b.type === type)?.label ?? type;
}

export function defaultsFor(type: ModularBlockType): PuckLandingBlockProps {
  const def = createDefaultBlock(type);
  return {
    id: def.id,
    enabled: true,
    label: "",
    deviceVisibility: "all",
    anchorId: "",
    ...def.props,
  };
}

export function BlockShell({
  type,
  enabled,
  deviceVisibility,
  accent,
  children,
}: {
  type: ModularBlockType;
  enabled?: boolean;
  deviceVisibility?: BlockDeviceVisibility;
  accent: string;
  children: ReactNode;
}) {
  const active = enabled !== false;
  const visLabel = deviceVisibility === "mobile" ? "仅移动端" : deviceVisibility === "desktop" ? "仅桌面端" : null;
  return (
    <div
      data-testid={`puck-block-${type}`}
      style={{
        opacity: active ? 1 : 0.45,
        borderLeft: `3px solid ${accent}`,
        background: "var(--tc-surface)",
        border: "1px solid var(--tc-border)",
        color: "var(--tc-text)",
        borderRadius: 8,
        padding: "14px 16px",
        marginBottom: 10,
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.06)",
      }}
    >
      <Group justify="space-between" mb={6}>
        <Group gap={6}>
          <Badge size="xs" variant="light" color="gray">
            {labelFor(type)}
          </Badge>
          {visLabel && (
            <Badge size="xs" variant="light" color="indigo">
              {visLabel}
            </Badge>
          )}
        </Group>
        {!active && (
          <Badge size="xs" color="red" variant="light">
            已停用
          </Badge>
        )}
      </Group>
      {children}
    </div>
  );
}

export function makeImageField(onPickImage: (applyUrl: (url: string) => void) => void, fieldLabel = "图片 URL") {
  return {
    type: "custom" as const,
    label: fieldLabel,
    render: ({ value, onChange }: { value: unknown; onChange: (val: string) => void }) => (
      <Stack gap={6}>
        <Group justify="space-between" gap={4}>
          <Text size="xs" fw={500}>
            {fieldLabel}
          </Text>
          <Button type="button" size="compact-xs" variant="light" onClick={() => onPickImage(onChange)}>
            + R2 Image
          </Button>
        </Group>
        <TextInput
          size="xs"
          placeholder="https://... 或 /lp/media/..."
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      </Stack>
    ),
  };
}
