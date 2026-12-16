/**
 * @module web/src/components/puck-block-sections-a
 * Puck editor section block configs: Trust Header, Hero, Offer Box, Top List, and Comparison Table.
 */
import type { ComponentConfig } from "@puckeditor/core";
import { Badge, Group, Paper, Stack, Table, Text } from "@mantine/core";
import { BlockShell, defaultsFor, ENABLED_FIELD, labelFor, makeImageField } from "./puck-block-shared";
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
  };
}

function OfferBoxPreview({ props, accent }: { props: Record<string, unknown>; accent: string }) {
  const { enabled, badge, title, rating, price, oldPrice, couponCode, summary, ctaText } = props;
  return (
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
        {couponCode ? (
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
