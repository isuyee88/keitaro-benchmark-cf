import { Button, Group, NumberInput, Paper, Stack, Textarea, TextInput } from "@mantine/core";
import type { ModularListItem } from "../../../shared/landing-modular";

function strProp(props: Record<string, unknown>, key: string, fallback = ""): string {
  return typeof props[key] === "string" ? (props[key] as string) : fallback;
}

function arrProp<T>(props: Record<string, unknown>, key: string): T[] {
  return Array.isArray(props[key]) ? (props[key] as T[]) : [];
}

export function TopListEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  const items = arrProp<ModularListItem>(props, "items");
  const updateAt = (idx: number, nextItem: ModularListItem) => {
    const next = [...items];
    next[idx] = nextItem;
    onChange({ ...props, items: next });
  };
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="flex-end">
        <TextInput
          size="sm"
          className="flex-1"
          label="Section Heading"
          value={strProp(props, "heading")}
          onChange={(e) => onChange({ ...props, heading: e.currentTarget.value })}
        />
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() =>
            onChange({
              ...props,
              items: [
                ...items,
                {
                  rank: items.length + 1,
                  title: `Option #${items.length + 1}`,
                  badge: "",
                  rating: "9.5",
                  image: "",
                  summary: "",
                  pros: [],
                  cons: [],
                  price: "",
                  couponCode: "",
                  ctaText: "Visit Site",
                  ctaUrl: "{target}",
                },
              ],
            })
          }
        >
          + Add Item
        </Button>
      </Group>
      {items.map((item, idx) => (
        <Paper key={idx} withBorder p="xs" radius="sm">
          <Stack gap="xs">
            <Group gap="xs">
              <NumberInput
                size="xs"
                w={68}
                min={1}
                max={100}
                value={item.rank}
                onChange={(v) => updateAt(idx, { ...item, rank: Number(v) || 1 })}
              />
              <TextInput
                size="xs"
                className="flex-1"
                placeholder="Title"
                value={item.title}
                onChange={(e) => updateAt(idx, { ...item, title: e.currentTarget.value })}
              />
              <TextInput
                size="xs"
                w={110}
                placeholder="Badge"
                value={item.badge}
                onChange={(e) => updateAt(idx, { ...item, badge: e.currentTarget.value })}
              />
              <TextInput
                size="xs"
                w={70}
                placeholder="9.8"
                value={item.rating}
                onChange={(e) => updateAt(idx, { ...item, rating: e.currentTarget.value })}
              />
              <Button
                type="button"
                size="xs"
                variant="subtle"
                color="red"
                onClick={() => onChange({ ...props, items: items.filter((_, i) => i !== idx) })}
              >
                Remove
              </Button>
            </Group>
            <Textarea
              size="xs"
              minRows={2}
              autosize
              placeholder="Summary"
              value={item.summary}
              onChange={(e) => updateAt(idx, { ...item, summary: e.currentTarget.value })}
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <TextInput
                size="xs"
                placeholder="CTA Text"
                value={item.ctaText}
                onChange={(e) => updateAt(idx, { ...item, ctaText: e.currentTarget.value })}
              />
              <TextInput
                size="xs"
                placeholder="{target}"
                value={item.ctaUrl}
                onChange={(e) => updateAt(idx, { ...item, ctaUrl: e.currentTarget.value })}
              />
            </div>
          </Stack>
        </Paper>
      ))}
    </Stack>
  );
}

export function ComparisonTableEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  const rows = arrProp<Record<string, string>>(props, "rows");
  const updateRow = (idx: number, patch: Record<string, string>) => {
    const next = [...rows];
    next[idx] = { ...next[idx], ...patch };
    onChange({ ...props, rows: next });
  };
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="flex-end">
        <TextInput
          size="sm"
          className="flex-1"
          label="Table Heading"
          value={strProp(props, "heading")}
          onChange={(e) => onChange({ ...props, heading: e.currentTarget.value })}
        />
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() =>
            onChange({
              ...props,
              rows: [
                ...rows,
                {
                  name: "New Product",
                  rating: "9.5/10",
                  highlight: "Fast Setup",
                  price: "$49",
                  ctaText: "Visit",
                  ctaUrl: "{target}",
                },
              ],
            })
          }
        >
          + Add Row
        </Button>
      </Group>
      {rows.map((r, idx) => (
        <Group key={idx} gap="xs" wrap="wrap">
          <TextInput
            size="xs"
            placeholder="Product"
            value={r.name ?? ""}
            onChange={(e) => updateRow(idx, { name: e.currentTarget.value })}
          />
          <TextInput
            size="xs"
            w={80}
            placeholder="Rating"
            value={r.rating ?? ""}
            onChange={(e) => updateRow(idx, { rating: e.currentTarget.value })}
          />
          <TextInput
            size="xs"
            className="flex-1"
            placeholder="Key Benefit"
            value={r.highlight ?? ""}
            onChange={(e) => updateRow(idx, { highlight: e.currentTarget.value })}
          />
          <TextInput
            size="xs"
            w={85}
            placeholder="Price"
            value={r.price ?? ""}
            onChange={(e) => updateRow(idx, { price: e.currentTarget.value })}
          />
          <TextInput
            size="xs"
            w={100}
            placeholder="{target}"
            value={r.ctaUrl ?? "{target}"}
            onChange={(e) => updateRow(idx, { ctaUrl: e.currentTarget.value })}
          />
          <Button
            type="button"
            size="xs"
            variant="subtle"
            color="red"
            onClick={() => onChange({ ...props, rows: rows.filter((_, i) => i !== idx) })}
          >
            ×
          </Button>
        </Group>
      ))}
    </Stack>
  );
}

export function VersusBoxEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  return (
    <Stack gap="xs">
      <TextInput
        size="sm"
        label="Heading"
        value={strProp(props, "heading")}
        onChange={(e) => onChange({ ...props, heading: e.currentTarget.value })}
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label="Left Product"
          value={strProp(props, "leftName")}
          onChange={(e) => onChange({ ...props, leftName: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Right Product"
          value={strProp(props, "rightName")}
          onChange={(e) => onChange({ ...props, rightName: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Left Score"
          value={strProp(props, "leftScore")}
          onChange={(e) => onChange({ ...props, leftScore: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Right Score"
          value={strProp(props, "rightScore")}
          onChange={(e) => onChange({ ...props, rightScore: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Left CTA URL"
          value={strProp(props, "leftCtaUrl", "{target}")}
          onChange={(e) => onChange({ ...props, leftCtaUrl: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Right CTA URL"
          value={strProp(props, "rightCtaUrl", "{target}")}
          onChange={(e) => onChange({ ...props, rightCtaUrl: e.currentTarget.value })}
        />
      </div>
    </Stack>
  );
}

export function SocialProofEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  const reviews = arrProp<Record<string, string>>(props, "reviews");
  const updateRev = (idx: number, patch: Record<string, string>) => {
    const next = [...reviews];
    next[idx] = { ...next[idx], ...patch };
    onChange({ ...props, reviews: next });
  };
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="flex-end">
        <TextInput
          size="sm"
          className="flex-1"
          label="Heading"
          value={strProp(props, "heading")}
          onChange={(e) => onChange({ ...props, heading: e.currentTarget.value })}
        />
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() =>
            onChange({
              ...props,
              reviews: [...reviews, { author: "Verified Reader", rating: "5.0", quote: "Great value!" }],
            })
          }
        >
          + Add Review
        </Button>
      </Group>
      {reviews.map((r, idx) => (
        <Group key={idx} gap="xs" wrap="wrap">
          <TextInput
            size="xs"
            w={120}
            placeholder="Author"
            value={r.author ?? ""}
            onChange={(e) => updateRev(idx, { author: e.currentTarget.value })}
          />
          <TextInput
            size="xs"
            w={64}
            placeholder="5.0"
            value={r.rating ?? ""}
            onChange={(e) => updateRev(idx, { rating: e.currentTarget.value })}
          />
          <TextInput
            size="xs"
            className="flex-1"
            placeholder="Quote"
            value={r.quote ?? ""}
            onChange={(e) => updateRev(idx, { quote: e.currentTarget.value })}
          />
          <Button
            type="button"
            size="xs"
            variant="subtle"
            color="red"
            onClick={() => onChange({ ...props, reviews: reviews.filter((_, i) => i !== idx) })}
          >
            ×
          </Button>
        </Group>
      ))}
    </Stack>
  );
}
