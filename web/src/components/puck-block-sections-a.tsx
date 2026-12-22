/**
 * @module web/src/components/puck-block-sections-a
 * Puck editor section block configs: Trust Header, Hero, Offer Box, Top List, and Comparison Table.
 */
import type { ComponentConfig } from "@puckeditor/core";
import { Badge, Card, Divider, Group, Paper, Rating, Stack, Table, Text } from "@mantine/core";
import type { BlockDeviceVisibility } from "../../../shared/landing-modular";
import {
  ANCHOR_ID_FIELD,
  BlockShell,
  DEVICE_VISIBILITY_FIELD,
  defaultsFor,
  ENABLED_FIELD,
  labelFor,
  makeImageField,
} from "./puck-block-shared";
import { OFFER_BINDING_FIELD } from "./puck-offer-binding";

/**
 * Builds the Puck component config for the Trust Header section block.
 */
export function buildTrustHeaderBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("trust_header"),
    defaultProps: defaultsFor("trust_header"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      brandName: { type: "text", label: "品牌 / 站点名" },
      updatedText: { type: "text", label: "更新时间标签" },
      disclosureText: { type: "textarea", label: "顶部广告披露" },
    },
    render: ({ enabled, deviceVisibility, brandName, updatedText, disclosureText }: Record<string, unknown>) => (
      <BlockShell
        type="trust_header"
        enabled={enabled as boolean}
        deviceVisibility={deviceVisibility as BlockDeviceVisibility}
        accent={accent}
      >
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
  };
}

/**
 * Builds the Puck component config for the Hero section block.
 */
export function buildHeroBlock(
  accent: string,
  onPickImage: (applyUrl: (url: string) => void) => void,
): ComponentConfig {
  return {
    label: labelFor("hero"),
    defaultProps: defaultsFor("hero"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      offerBinding: OFFER_BINDING_FIELD,
      badge: { type: "text", label: "角标" },
      title: { type: "text", label: "主标题" },
      subtitle: { type: "textarea", label: "副标题" },
      image: makeImageField(onPickImage, "首屏主图"),
      ctaText: { type: "text", label: "按钮文案" },
      ctaUrl: { type: "text", label: "按钮链接 ({target})" },
    },
    render: ({ enabled, deviceVisibility, badge, title, subtitle, image, ctaText }: Record<string, unknown>) => (
      <BlockShell
        type="hero"
        enabled={enabled as boolean}
        deviceVisibility={deviceVisibility as BlockDeviceVisibility}
        accent={accent}
      >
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
  };
}

function parseOfferRating(raw: unknown): number {
  const num = Number.parseFloat(String(raw ?? ""));
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num > 5 ? Math.min(5, num / 2) : Math.min(5, num);
}

function OfferBoxHeader({ badge, title, rating }: { badge: unknown; title: unknown; rating: unknown }) {
  const stars = parseOfferRating(rating);
  return (
    <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
      <Group gap="xs" wrap="wrap">
        {Boolean(badge) && (
          <Badge size="xs" variant="light" color="teal">
            {String(badge)}
          </Badge>
        )}
        <Text fw={700} size="md" style={{ color: "var(--tc-text-strong)" }}>
          {String(title ?? "")}
        </Text>
      </Group>
      <Group gap="xs" align="center" wrap="wrap">
        {stars > 0 && <Rating value={stars} fractions={2} readOnly size="xs" aria-label={`Rating ${String(rating)}`} />}
        {Boolean(rating) && (
          <Badge size="sm" variant="light" color="orange">
            {String(rating)}
          </Badge>
        )}
      </Group>
    </Group>
  );
}

function OfferBoxFooter({
  price,
  oldPrice,
  discountTag,
  couponCode,
  ctaText,
  accent,
}: {
  price: unknown;
  oldPrice: unknown;
  discountTag: unknown;
  couponCode: unknown;
  ctaText: unknown;
  accent: string;
}) {
  return (
    <Group justify="space-between" align="center" wrap="wrap" gap="xs">
      <Group gap="xs" align="baseline" wrap="wrap">
        {Boolean(price) && (
          <Text fw={700} size="lg" style={{ color: "var(--tc-text-strong)" }}>
            {String(price)}
          </Text>
        )}
        {Boolean(oldPrice) && (
          <Text size="xs" td="line-through" style={{ color: "var(--tc-muted)" }}>
            {String(oldPrice)}
          </Text>
        )}
        {Boolean(discountTag) && (
          <Badge size="xs" variant="filled" color="red">
            {String(discountTag)}
          </Badge>
        )}
        {Boolean(couponCode) && (
          <Badge variant="outline" color="orange" size="sm">
            Code: {String(couponCode)}
          </Badge>
        )}
      </Group>
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          minHeight: 36,
          backgroundColor: accent || "var(--tc-primary)",
          color: "var(--tc-text-invert)",
          padding: "6px 14px",
          borderRadius: 6,
          fontSize: 12,
          fontWeight: 600,
          boxShadow: "0 1px 2px rgba(15, 23, 42, 0.12)",
        }}
      >
        {String(ctaText ?? "Claim Offer")}
      </span>
    </Group>
  );
}

function OfferBoxPreview({ props, accent }: { props: Record<string, unknown>; accent: string }) {
  const {
    enabled,
    deviceVisibility,
    badge,
    title,
    rating,
    price,
    oldPrice,
    discountTag,
    couponCode,
    image,
    summary,
    ctaText,
  } = props;
  return (
    <BlockShell
      type="offer_box"
      enabled={enabled as boolean}
      deviceVisibility={deviceVisibility as BlockDeviceVisibility}
      accent={accent}
    >
      <Card
        withBorder
        padding="sm"
        radius="md"
        style={{
          backgroundColor: "var(--tc-surface-muted2)",
          borderColor: "var(--tc-border)",
          color: "var(--tc-text)",
        }}
      >
        <OfferBoxHeader badge={badge} title={title} rating={rating} />
        {Boolean(image) && (
          <img
            src={String(image)}
            alt={String(title ?? "Offer preview")}
            style={{ marginTop: 8, maxHeight: 140, borderRadius: 6, objectFit: "cover", width: "100%" }}
          />
        )}
        {Boolean(summary) && (
          <Text size="xs" style={{ color: "var(--tc-text-muted)" }} mt={8}>
            {String(summary)}
          </Text>
        )}
        <Divider my={10} color="var(--tc-divider)" />
        <OfferBoxFooter
          price={price}
          oldPrice={oldPrice}
          discountTag={discountTag}
          couponCode={couponCode}
          ctaText={ctaText}
          accent={accent}
        />
      </Card>
    </BlockShell>
  );
}

/**
 * Builds the Puck component config for the Offer Box section block.
 */
export function buildOfferBoxBlock(
  accent: string,
  onPickImage: (applyUrl: (url: string) => void) => void,
): ComponentConfig {
  return {
    label: labelFor("offer_box"),
    defaultProps: defaultsFor("offer_box"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
      offerBinding: OFFER_BINDING_FIELD,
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
    render: (props: Record<string, unknown>) => <OfferBoxPreview props={props} accent={accent} />,
  };
}

/**
 * Builds the Puck component config for the Top List section block.
 */
export function buildTopListBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("top_list"),
    defaultProps: defaultsFor("top_list"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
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
    render: ({ enabled, deviceVisibility, heading, items }: Record<string, unknown>) => {
      const list = Array.isArray(items) ? (items as Array<Record<string, unknown>>) : [];
      return (
        <BlockShell
          type="top_list"
          enabled={enabled as boolean}
          deviceVisibility={deviceVisibility as BlockDeviceVisibility}
          accent={accent}
        >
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
  };
}

/**
 * Builds the Puck component config for the Comparison Table section block.
 */
export function buildComparisonTableBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("comparison_table"),
    defaultProps: defaultsFor("comparison_table"),
    fields: {
      enabled: ENABLED_FIELD,
      deviceVisibility: DEVICE_VISIBILITY_FIELD,
      anchorId: ANCHOR_ID_FIELD,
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
    render: ({ enabled, deviceVisibility, heading, rows }: Record<string, unknown>) => {
      const list = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
      return (
        <BlockShell
          type="comparison_table"
          enabled={enabled as boolean}
          deviceVisibility={deviceVisibility as BlockDeviceVisibility}
          accent={accent}
        >
          <Text fw={700} size="md" mb={8}>
            {String(heading ?? "Comparison")}
          </Text>
          <Table fz={13} style={{ tableLayout: "fixed", wordBreak: "break-word" }}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th p="4px 6px">Product</Table.Th>
                <Table.Th p="4px 6px">Rating</Table.Th>
                <Table.Th p="4px 6px">Highlight</Table.Th>
                <Table.Th p="4px 6px">Price</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.map((r, i) => (
                <Table.Tr key={i}>
                  <Table.Td p="4px 6px" fw={600}>
                    {String(r.name ?? "")}
                  </Table.Td>
                  <Table.Td p="4px 6px">{String(r.rating ?? "")}</Table.Td>
                  <Table.Td p="4px 6px">{String(r.highlight ?? "")}</Table.Td>
                  <Table.Td p="4px 6px">{String(r.price ?? "")}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </BlockShell>
      );
    },
  };
}
