import { lazy, Suspense, useMemo, type ReactNode } from "react";
import { Puck, type Config, type Data } from "@puckeditor/core";
import "@puckeditor/core/no-external.css";
import { Badge, Button, Group, Paper, Stack, Text, TextInput } from "@mantine/core";
import { sanitizeRichHtml, type LandingThemeId, type ModularBlockType } from "../../../shared/landing-modular";
import { BLOCK_CATALOG, createDefaultBlock, THEME_CATALOG } from "../../../shared/landing-presets";
import type { PuckLandingBlockProps } from "../lib/puck-landing-adapter";

const LazyRichMediaEditor = lazy(() => import("./RichMediaEditor"));

interface PuckEditorProps {
  puckKey: number;
  data: Data;
  theme: LandingThemeId;
  onChangeData: (nextData: Data) => void;
  onPickImage: (applyUrl: (url: string) => void) => void;
}

const ENABLED_FIELD = {
  type: "radio" as const,
  label: "模块状态",
  options: [
    { label: "启用", value: true },
    { label: "停用", value: false },
  ],
};

function labelFor(type: ModularBlockType): string {
  return BLOCK_CATALOG.find((b) => b.type === type)?.label ?? type;
}

function defaultsFor(type: ModularBlockType): PuckLandingBlockProps {
  const def = createDefaultBlock(type);
  return {
    id: def.id,
    enabled: true,
    label: "",
    ...def.props,
  };
}

function BlockShell({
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
        background: "#ffffff",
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

function makeImageField(onPickImage: (applyUrl: (url: string) => void) => void, fieldLabel = "图片 URL") {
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

function createPuckConfig(accent: string, onPickImage: (applyUrl: (url: string) => void) => void): Config {
  return {
    categories: {
      首屏与信任: { components: ["trust_header", "hero", "offer_box"] },
      榜单与对比: { components: ["top_list", "comparison_table", "versus_box"] },
      内容与互动: { components: ["rich_media", "quiz", "social_proof"] },
      合规与页脚: { components: ["compliance_footer"] },
    },
    components: {
      trust_header: {
        label: labelFor("trust_header"),
        defaultProps: defaultsFor("trust_header"),
        fields: {
          enabled: ENABLED_FIELD,
          brandName: { type: "text", label: "品牌 / 站点名" },
          updatedText: { type: "text", label: "更新时间标签" },
          disclosureText: { type: "textarea", label: "顶部广告披露" },
        },
        render: ({ enabled, brandName, updatedText, disclosureText }: Record<string, unknown>) => (
          <BlockShell type="trust_header" enabled={enabled as boolean} accent={accent}>
            <Group justify="space-between">
              <Text fw={700} size="sm">
                {String(brandName ?? "")}
              </Text>
              <Text size="xs" c="dimmed">
                {String(updatedText ?? "")}
              </Text>
            </Group>
            <Text size="xs" c="dimmed" mt={4}>
              {String(disclosureText ?? "")}
            </Text>
          </BlockShell>
        ),
      },

      hero: {
        label: labelFor("hero"),
        defaultProps: defaultsFor("hero"),
        fields: {
          enabled: ENABLED_FIELD,
          badge: { type: "text", label: "角标" },
          title: { type: "text", label: "主标题" },
          subtitle: { type: "textarea", label: "副标题" },
          image: makeImageField(onPickImage, "首屏主图"),
          ctaText: { type: "text", label: "按钮文案" },
          ctaUrl: { type: "text", label: "按钮链接 ({target})" },
        },
        render: ({ enabled, badge, title, subtitle, image, ctaText }: Record<string, unknown>) => (
          <BlockShell type="hero" enabled={enabled as boolean} accent={accent}>
            {Boolean(badge) && (
              <Badge size="xs" style={{ backgroundColor: accent, color: "#fff" }} mb={6}>
                {String(badge)}
              </Badge>
            )}
            <Text fw={700} size="lg" lh={1.25}>
              {String(title ?? "")}
            </Text>
            <Text size="sm" c="dimmed" mt={4}>
              {String(subtitle ?? "")}
            </Text>
            {Boolean(image) && (
              <img
                src={String(image)}
                alt="Hero preview"
                style={{ marginTop: 8, maxHeight: 160, borderRadius: 6, objectFit: "cover", width: "100%" }}
              />
            )}
            <div style={{ marginTop: 10 }}>
              <span
                style={{
                  display: "inline-block",
                  backgroundColor: accent,
                  color: "#fff",
                  padding: "6px 14px",
                  borderRadius: 6,
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {String(ctaText ?? "Continue")}
              </span>
            </div>
          </BlockShell>
        ),
      },

      offer_box: {
        label: labelFor("offer_box"),
        defaultProps: defaultsFor("offer_box"),
        fields: {
          enabled: ENABLED_FIELD,
          badge: { type: "text", label: "推荐角标" },
          title: { type: "text", label: "产品名称" },
          rating: { type: "text", label: "评分 (如 9.8)" },
          oldPrice: { type: "text", label: "原价" },
          price: { type: "text", label: "现价" },
          discountTag: { type: "text", label: "折扣标签" },
          couponCode: { type: "text", label: "优惠码" },
          image: makeImageField(onPickImage, "产品图"),
          summary: { type: "textarea", label: "卖点摘要" },
          ctaText: { type: "text", label: "CTA 文案" },
          ctaUrl: { type: "text", label: "CTA 链接 ({target})" },
        },
        render: ({
          enabled,
          badge,
          title,
          rating,
          price,
          oldPrice,
          couponCode,
          summary,
          ctaText,
        }: Record<string, unknown>) => (
          <BlockShell type="offer_box" enabled={enabled as boolean} accent={accent}>
            <Group justify="space-between" wrap="wrap">
              <Group gap="xs">
                {Boolean(badge) && (
                  <Badge size="xs" color="teal">
                    {String(badge)}
                  </Badge>
                )}
                <Text fw={700} size="md">
                  {String(title ?? "")}
                </Text>
              </Group>
              <Group gap="xs">
                {Boolean(rating) && (
                  <Badge color="red" variant="filled">
                    {String(rating)}
                  </Badge>
                )}
                {Boolean(oldPrice) && (
                  <Text size="xs" c="dimmed" td="line-through">
                    {String(oldPrice)}
                  </Text>
                )}
                {Boolean(price) && (
                  <Text fw={700} size="sm">
                    {String(price)}
                  </Text>
                )}
              </Group>
            </Group>
            {Boolean(summary) && (
              <Text size="xs" c="dimmed" mt={6}>
                {String(summary)}
              </Text>
            )}
            <Group justify="space-between" mt={10}>
              {Boolean(couponCode) ? (
                <Badge variant="outline" color="orange">
                  Code: {String(couponCode)}
                </Badge>
              ) : (
                <span />
              )}
              <span
                style={{
                  backgroundColor: accent,
                  color: "#fff",
                  padding: "6px 14px",
                  borderRadius: 6,
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {String(ctaText ?? "Claim Offer")}
              </span>
            </Group>
          </BlockShell>
        ),
      },

      top_list: {
        label: labelFor("top_list"),
        defaultProps: defaultsFor("top_list"),
        fields: {
          enabled: ENABLED_FIELD,
          heading: { type: "text", label: "榜单标题" },
          items: {
            type: "array",
            label: "榜单项目",
            arrayFields: {
              rank: { type: "number", label: "排名" },
              title: { type: "text", label: "名称" },
              badge: { type: "text", label: "角标" },
              rating: { type: "text", label: "评分" },
              price: { type: "text", label: "价格" },
              couponCode: { type: "text", label: "优惠码" },
              summary: { type: "textarea", label: "摘要" },
              ctaText: { type: "text", label: "按钮文案" },
              ctaUrl: { type: "text", label: "按钮链接" },
            },
          },
        },
        render: ({ enabled, heading, items }: Record<string, unknown>) => {
          const list = Array.isArray(items) ? (items as Array<Record<string, unknown>>) : [];
          return (
            <BlockShell type="top_list" enabled={enabled as boolean} accent={accent}>
              <Text fw={700} size="md" mb={8}>
                {String(heading ?? "Top Picks")}
              </Text>
              <Stack gap={6}>
                {list.map((it, idx) => (
                  <Paper key={idx} withBorder p="xs" radius="xs">
                    <Group justify="space-between">
                      <Group gap="xs">
                        <Badge size="xs" color="dark">
                          #{String(it.rank ?? idx + 1)}
                        </Badge>
                        <Text size="sm" fw={600}>
                          {String(it.title ?? "")}
                        </Text>
                      </Group>
                      <Group gap="xs">
                        {Boolean(it.rating) && (
                          <Badge size="xs" color="green">
                            {String(it.rating)}
                          </Badge>
                        )}
                        <Text size="xs" fw={600}>
                          {String(it.price ?? "")}
                        </Text>
                      </Group>
                    </Group>
                  </Paper>
                ))}
              </Stack>
            </BlockShell>
          );
        },
      },

      comparison_table: {
        label: labelFor("comparison_table"),
        defaultProps: defaultsFor("comparison_table"),
        fields: {
          enabled: ENABLED_FIELD,
          heading: { type: "text", label: "对比表标题" },
          rows: {
            type: "array",
            label: "对比行",
            arrayFields: {
              name: { type: "text", label: "产品名" },
              rating: { type: "text", label: "评分" },
              highlight: { type: "text", label: "核心亮点" },
              price: { type: "text", label: "价格" },
              ctaText: { type: "text", label: "按钮文案" },
              ctaUrl: { type: "text", label: "按钮链接" },
            },
          },
        },
        render: ({ enabled, heading, rows }: Record<string, unknown>) => {
          const list = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
          return (
            <BlockShell type="comparison_table" enabled={enabled as boolean} accent={accent}>
              <Text fw={700} size="md" mb={8}>
                {String(heading ?? "Comparison")}
              </Text>
              <div>
                <table
                  style={{
                    width: "100%",
                    borderCollapse: "collapse",
                    fontSize: 13,
                    tableLayout: "fixed",
                    wordBreak: "break-word",
                  }}
                >
                  <thead>
                    <tr style={{ borderBottom: "1px solid #e2e8f0", textAlign: "left" }}>
                      <th style={{ padding: "4px 6px" }}>Product</th>
                      <th style={{ padding: "4px 6px" }}>Rating</th>
                      <th style={{ padding: "4px 6px" }}>Highlight</th>
                      <th style={{ padding: "4px 6px" }}>Price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((r, i) => (
                      <tr key={i} style={{ borderBottom: "1px solid #f1f5f9" }}>
                        <td style={{ padding: "4px 6px", fontWeight: 600 }}>{String(r.name ?? "")}</td>
                        <td style={{ padding: "4px 6px" }}>{String(r.rating ?? "")}</td>
                        <td style={{ padding: "4px 6px" }}>{String(r.highlight ?? "")}</td>
                        <td style={{ padding: "4px 6px" }}>{String(r.price ?? "")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </BlockShell>
          );
        },
      },

      versus_box: {
        label: labelFor("versus_box"),
        defaultProps: defaultsFor("versus_box"),
        fields: {
          enabled: ENABLED_FIELD,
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
        render: ({ enabled, heading, leftName, leftScore, rightName, rightScore }: Record<string, unknown>) => (
          <BlockShell type="versus_box" enabled={enabled as boolean} accent={accent}>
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
      },

      rich_media: {
        label: labelFor("rich_media"),
        defaultProps: defaultsFor("rich_media"),
        fields: {
          enabled: ENABLED_FIELD,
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
        render: ({ enabled, html }: Record<string, unknown>) => (
          <BlockShell type="rich_media" enabled={enabled as boolean} accent={accent}>
            <div
              style={{ fontSize: 13, lineHeight: 1.5 }}
              dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(String(html ?? "")) }}
            />
          </BlockShell>
        ),
      },

      quiz: {
        label: labelFor("quiz"),
        defaultProps: defaultsFor("quiz"),
        fields: {
          enabled: ENABLED_FIELD,
          heading: { type: "text", label: "漏斗标题" },
          question: { type: "text", label: "核心问题" },
          resultTitle: { type: "text", label: "匹配结果标题" },
          resultSubtitle: { type: "textarea", label: "匹配结果说明" },
          ctaText: { type: "text", label: "结果 CTA 文案" },
          ctaUrl: { type: "text", label: "结果 CTA 链接" },
        },
        render: ({ enabled, heading, question, ctaText }: Record<string, unknown>) => (
          <BlockShell type="quiz" enabled={enabled as boolean} accent={accent}>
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
      },

      social_proof: {
        label: labelFor("social_proof"),
        defaultProps: defaultsFor("social_proof"),
        fields: {
          enabled: ENABLED_FIELD,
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
        render: ({ enabled, heading, reviews }: Record<string, unknown>) => {
          const list = Array.isArray(reviews) ? (reviews as Array<Record<string, unknown>>) : [];
          return (
            <BlockShell type="social_proof" enabled={enabled as boolean} accent={accent}>
              <Text fw={700} size="sm" mb={6}>
                {String(heading ?? "")}
              </Text>
              <Stack gap={4}>
                {list.map((rv, i) => (
                  <Text key={i} size="xs" c="dimmed">
                    ★ {String(rv.rating ?? "5.0")} <strong>{String(rv.author ?? "")}</strong>: {String(rv.quote ?? "")}
                  </Text>
                ))}
              </Stack>
            </BlockShell>
          );
        },
      },

      compliance_footer: {
        label: labelFor("compliance_footer"),
        defaultProps: defaultsFor("compliance_footer"),
        fields: {
          enabled: ENABLED_FIELD,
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
        render: ({ enabled, disclaimer, copyright }: Record<string, unknown>) => (
          <BlockShell type="compliance_footer" enabled={enabled as boolean} accent={accent}>
            <Text size="xs" c="dimmed">
              {String(disclaimer ?? "")}
            </Text>
            <Text size="xs" fw={600} mt={4}>
              {String(copyright ?? "")}
            </Text>
          </BlockShell>
        ),
      },
    },
  };
}

export default function PuckModularEditor({ puckKey, data, theme, onChangeData, onPickImage }: PuckEditorProps) {
  const accent = THEME_CATALOG.find((t) => t.id === theme)?.accentColor ?? "#009755";
  const config = useMemo(() => createPuckConfig(accent, onPickImage), [accent, onPickImage]);

  return (
    <div
      data-testid="puck-editor-shell"
      className="overflow-hidden rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)]"
    >
      <Puck
        key={puckKey}
        config={config}
        data={data}
        height="680px"
        iframe={{ enabled: false }}
        onChange={onChangeData}
        overrides={{
          header: () => <></>,
        }}
      />
    </div>
  );
}
