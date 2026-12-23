/**
 * @module web/src/components/puck-block-affiliate
 * Puck editor component definitions for E-E-A-T methodology_author and faq_accordion blocks.
 */
import type { ComponentConfig } from "@puckeditor/core";
import { Badge, Group, Paper, Stack, Text } from "@mantine/core";
import type { BlockDeviceVisibility } from "../../../shared/landing-modular";
import {
  ANCHOR_ID_FIELD,
  BlockShell,
  DEVICE_VISIBILITY_FIELD,
  defaultsFor,
  ENABLED_FIELD,
  labelFor,
} from "./puck-block-shared";

export function buildMethodologyAuthorBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("methodology_author"),
    defaultProps: defaultsFor("methodology_author"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      heading: { type: "text", label: "方法论标题" },
      authorName: { type: "text", label: "主测编辑/作者" },
      authorCredentials: { type: "textarea", label: "作者资历说明" },
      reviewedDate: { type: "text", label: "复测时间与周期" },
      independenceNote: { type: "textarea", label: "编辑独立性声明" },
      metrics: {
        type: "array",
        label: "评分维度权重",
        arrayFields: {
          label: { type: "text", label: "维度名称" },
          weight: { type: "text", label: "权重 (如 30%)" },
          detail: { type: "text", label: "测试方法说明" },
        },
      },
    },
    render: ({
      enabled,
      deviceVisibility,
      heading,
      authorName,
      reviewedDate,
      metrics,
    }: Record<string, unknown>) => {
      const list = Array.isArray(metrics) ? (metrics as Array<Record<string, unknown>>) : [];
      return (
        <BlockShell
          type="methodology_author"
          enabled={enabled as boolean}
          deviceVisibility={deviceVisibility as BlockDeviceVisibility}
          accent={accent}
        >
          <Text fw={700} size="sm">
            {String(heading ?? "Testing Methodology")}
          </Text>
          <Text size="xs" fw={600} mt={4}>
            {String(authorName ?? "")}
          </Text>
          {Boolean(reviewedDate) && (
            <Text size="xs" c="dimmed">
              {String(reviewedDate)}
            </Text>
          )}
          <Group gap={6} mt={6} wrap="wrap">
            {list.map((m, idx) => (
              <Badge key={idx} size="xs" variant="light" color="teal">
                {String(m.label ?? "")} ({String(m.weight ?? "")})
              </Badge>
            ))}
          </Group>
        </BlockShell>
      );
    },
  };
}

export function buildFaqAccordionBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("faq_accordion"),
    defaultProps: defaultsFor("faq_accordion"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      heading: { type: "text", label: "FAQ 标题" },
      includeSchema: {
        type: "radio",
        label: "输出 FAQPage JSON-LD",
        options: [
          { label: "开启（推荐 SEO/质量分）", value: true },
          { label: "关闭", value: false },
        ],
      },
      items: {
        type: "array",
        label: "问答列表",
        arrayFields: {
          question: { type: "text", label: "问题" },
          answer: { type: "textarea", label: "回答" },
        },
      },
    },
    render: ({ enabled, deviceVisibility, heading, items }: Record<string, unknown>) => {
      const list = Array.isArray(items) ? (items as Array<Record<string, unknown>>) : [];
      return (
        <BlockShell
          type="faq_accordion"
          enabled={enabled as boolean}
          deviceVisibility={deviceVisibility as BlockDeviceVisibility}
          accent={accent}
        >
          <Text fw={700} size="sm" mb={6}>
            {String(heading ?? "FAQ")}
          </Text>
          <Stack gap={4}>
            {list.slice(0, 3).map((item, idx) => (
              <Paper key={idx} withBorder p="xs" radius="xs">
                <Text size="xs" fw={600}>
                  Q: {String(item.question ?? "")}
                </Text>
              </Paper>
            ))}
          </Stack>
        </BlockShell>
      );
    },
  };
}
