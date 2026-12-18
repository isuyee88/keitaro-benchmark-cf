import type { ReactNode } from "react";
import { Badge, Button, Group, Stack, Text, TextInput } from "@mantine/core";
import type { ModularBlockType } from "../../../shared/landing-modular";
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

export function labelFor(type: ModularBlockType): string {
  return BLOCK_CATALOG.find((b) => b.type === type)?.label ?? type;
}

export function defaultsFor(type: ModularBlockType): PuckLandingBlockProps {
  const def = createDefaultBlock(type);
  return {
    id: def.id,
    enabled: true,
    label: "",
    ...def.props,
  };
}

export function BlockShell({
  type,
  enabled,
  accent,
  children,
}: {
  type: ModularBlockType;
  enabled?: boolean;
  accent: string;
  children: ReactNode;
}) {
  const active = enabled !== false;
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
        <Badge size="xs" variant="light" color="gray">
          {labelFor(type)}
        </Badge>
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
