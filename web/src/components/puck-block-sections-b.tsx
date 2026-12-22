import { lazy, Suspense } from "react";
import type { ComponentConfig } from "@puckeditor/core";
import { Badge, Card, Group, Paper, Rating, Stack, Text } from "@mantine/core";
import { sanitizeRichHtml, type BlockDeviceVisibility } from "../../../shared/landing-modular";
import {
  ANCHOR_ID_FIELD,
  BlockShell,
  DEVICE_VISIBILITY_FIELD,
  defaultsFor,
  ENABLED_FIELD,
  labelFor,
} from "./puck-block-shared";
import { OFFER_BINDING_FIELD } from "./puck-offer-binding";

const LazyRichMediaEditor = lazy(() => import("./RichMediaEditor"));

export function buildVersusBoxBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("versus_box"),
    defaultProps: defaultsFor("versus_box"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      heading: { type: "text", label: "对决标题" },
      leftName: { type: "text", label: "左侧产品" },
      leftScore: { type: "text", label: "左侧评分" },
      leftCtaText: { type: "text", label: "左侧按钮" },
      leftCtaUrl: { type: "text", label: "左侧链接" },
      rightName: { type: "text", label: "右侧产品" },
      rightScore: { type: "text", label: "右侧评分" },
      rightCtaText: { type: "text", label: "右侧按钮" },
      rightCtaUrl: { type: "text", label: "右侧链接" },
      specs: {
        type: "array",
        label: "对比参数",
        arrayFields: {
          label: { type: "text", label: "指标" },
          leftValue: { type: "text", label: "左侧值" },
          rightValue: { type: "text", label: "右侧值" },
        },
      },
    },
    render: ({
      enabled,
      deviceVisibility,
      heading,
      leftName,
      leftScore,
      rightName,
      rightScore,
    }: Record<string, unknown>) => (
      <BlockShell
        type="versus_box"
        enabled={enabled as boolean}
        deviceVisibility={deviceVisibility as BlockDeviceVisibility}
        accent={accent}
      >
        <Text fw={700} size="md" mb={8}>
          {String(heading ?? "Versus")}
        </Text>
        <Group justify="space-between">
          <Paper withBorder p="xs" style={{ flex: 1, textAlign: "center" }}>
            <Text fw={700} size="sm">
              {String(leftName ?? "")}
            </Text>
            <Badge size="xs" color="blue" mt={4}>
              {String(leftScore ?? "")}
            </Badge>
          </Paper>
          <Badge color="dark" variant="filled">
            VS
          </Badge>
          <Paper withBorder p="xs" style={{ flex: 1, textAlign: "center" }}>
            <Text fw={700} size="sm">
              {String(rightName ?? "")}
            </Text>
            <Badge size="xs" color="gray" mt={4}>
              {String(rightScore ?? "")}
            </Badge>
          </Paper>
        </Group>
      </BlockShell>
    ),
  };
}

export function buildRichMediaBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("rich_media"),
    defaultProps: defaultsFor("rich_media"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      html: {
        type: "custom",
        label: "富媒体内容",
        render: ({ value, onChange }: { value: unknown; onChange: (val: string) => void }) => (
          <Suspense
            fallback={
              <Text size="xs" c="dimmed">
                Loading rich editor…
              </Text>
            }
          >
            <LazyRichMediaEditor value={typeof value === "string" ? value : ""} onChange={onChange} />
          </Suspense>
        ),
      },
    },
    render: ({ enabled, deviceVisibility, html }: Record<string, unknown>) => (
      <BlockShell
        type="rich_media"
        enabled={enabled as boolean}
        deviceVisibility={deviceVisibility as BlockDeviceVisibility}
        accent={accent}
      >
        <div
          style={{ fontSize: 13, lineHeight: 1.5 }}
          dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(String(html ?? "")) }}
        />
      </BlockShell>
    ),
  };
}

export function buildQuizBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("quiz"),
    defaultProps: defaultsFor("quiz"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      offerBinding: OFFER_BINDING_FIELD,
      heading: { type: "text", label: "漏斗标题" },
      question: { type: "text", label: "核心问题" },
      resultTitle: { type: "text", label: "匹配结果标题" },
      resultSubtitle: { type: "textarea", label: "匹配结果说明" },
      ctaText: { type: "text", label: "结果 CTA 文案" },
      ctaUrl: { type: "text", label: "结果 CTA 链接" },
    },
    render: ({ enabled, deviceVisibility, heading, question, ctaText }: Record<string, unknown>) => (
      <BlockShell
        type="quiz"
        enabled={enabled as boolean}
        deviceVisibility={deviceVisibility as BlockDeviceVisibility}
        accent={accent}
      >
        <Text fw={700} size="sm">
          {String(heading ?? "")}
        </Text>
        <Text size="xs" c="dimmed" mt={4}>
          {String(question ?? "")}
        </Text>
        <Text size="xs" fw={600} mt={8} style={{ color: accent }}>
          → {String(ctaText ?? "")}
        </Text>
      </BlockShell>
    ),
  };
}

function parseStarRating(raw: unknown): number {
  const num = Number.parseFloat(String(raw ?? "5"));
  if (!Number.isFinite(num) || num <= 0) return 5;
  return Math.min(5, Math.max(0.5, num));
}

export function buildSocialProofBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("social_proof"),
    defaultProps: defaultsFor("social_proof"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      heading: { type: "text", label: "证言标题" },
      reviews: {
        type: "array",
        label: "用户评价",
        arrayFields: {
          author: { type: "text", label: "作者" },
          rating: { type: "text", label: "星级" },
          quote: { type: "textarea", label: "评价内容" },
        },
      },
    },
    render: ({ enabled, deviceVisibility, heading, reviews }: Record<string, unknown>) => {
      const list = Array.isArray(reviews) ? (reviews as Array<Record<string, unknown>>) : [];
      return (
        <BlockShell
          type="social_proof"
          enabled={enabled as boolean}
          deviceVisibility={deviceVisibility as BlockDeviceVisibility}
          accent={accent}
        >
          <Text fw={700} size="sm" mb={8} style={{ color: "var(--tc-text-strong)" }}>
            {String(heading ?? "")}
          </Text>
          <Stack gap="xs">
            {list.map((rv, i) => {
              const starValue = parseStarRating(rv.rating);
              return (
                <Card
                  key={i}
                  withBorder
                  padding="xs"
                  radius="sm"
                  style={{
                    backgroundColor: "var(--tc-surface-muted2)",
                    borderColor: "var(--tc-border)",
                    color: "var(--tc-text)",
                  }}
                >
                  <Group justify="space-between" align="center" gap="xs" mb={4}>
                    <Text size="xs" fw={600} style={{ color: "var(--tc-text-strong)" }}>
                      {String(rv.author ?? "")}
                    </Text>
                    <Group gap={6} align="center">
                      <Rating value={starValue} fractions={2} readOnly size="xs" aria-label={`${starValue} stars`} />
                      <Text size="xs" fw={600} style={{ color: "var(--tc-text-muted)" }}>
                        {String(rv.rating ?? "5.0")}
                      </Text>
                    </Group>
                  </Group>
                  <Text size="xs" style={{ color: "var(--tc-text-muted)" }}>
                    {String(rv.quote ?? "")}
                  </Text>
                </Card>
              );
            })}
          </Stack>
        </BlockShell>
      );
    },
  };
}

export function buildComplianceFooterBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("compliance_footer"),
    defaultProps: defaultsFor("compliance_footer"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      presetRegion: {
        type: "select",
        label: "合规模板",
        options: [
          { label: "US FTC Disclosure", value: "us_ftc" },
          { label: "EU GDPR", value: "eu_gdpr" },
          { label: "Global Standard", value: "global" },
        ],
      },
      disclaimer: { type: "textarea", label: "免责声明" },
      copyright: { type: "text", label: "版权信息" },
      links: {
        type: "array",
        label: "页脚链接",
        arrayFields: {
          label: { type: "text", label: "文案" },
          url: { type: "text", label: "链接" },
        },
      },
    },
    render: ({ enabled, deviceVisibility, disclaimer, copyright }: Record<string, unknown>) => (
      <BlockShell
        type="compliance_footer"
        enabled={enabled as boolean}
        deviceVisibility={deviceVisibility as BlockDeviceVisibility}
        accent={accent}
      >
        <Text size="xs" c="dimmed">
          {String(disclaimer ?? "")}
        </Text>
        <Text size="xs" fw={600} mt={4}>
          {String(copyright ?? "")}
        </Text>
      </BlockShell>
    ),
  };
}
