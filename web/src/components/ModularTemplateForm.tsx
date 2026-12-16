import { lazy, Suspense, useState } from "react";
import { Button, Group, NumberInput, Paper, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  modularContentSchema,
  parseModularContent,
  type ModularContent,
  type ModularListItem,
} from "../../../shared/landing-modular";
import { R2MediaPickerModal } from "./RichMediaEditor";

const LazyRichMediaEditor = lazy(() => import("./RichMediaEditor"));

function emptyContent(): ModularContent {
  return modularContentSchema.parse({});
}

function emptyItem(rank: number): ModularListItem {
  return {
    rank,
    title: `Option #${rank}`,
    badge: "",
    rating: "9.5",
    image: "",
    summary: "",
    pros: [],
    ctaText: "Visit Site",
    ctaUrl: "{target}",
  };
}

function ModularHeroFields({
  parsed,
  onCommit,
  onOpenMedia,
}: {
  parsed: ModularContent;
  onCommit: (next: ModularContent) => void;
  onOpenMedia: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Stack gap="sm">
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label={t("landingModular.heroTitle", { defaultValue: "Hero Title (data-slot='hero.title')" })}
          value={parsed.title}
          onChange={(e) => onCommit({ ...parsed, title: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label={t("landingModular.heroBadge", { defaultValue: "Hero Badge (data-slot='hero.badge')" })}
          value={parsed.badge}
          onChange={(e) => onCommit({ ...parsed, badge: e.currentTarget.value })}
        />
      </div>
      <TextInput
        size="sm"
        label={t("landingModular.heroSubtitle", { defaultValue: "Hero Subtitle (data-slot='hero.subtitle')" })}
        value={parsed.subtitle}
        onChange={(e) => onCommit({ ...parsed, subtitle: e.currentTarget.value })}
      />
      <Group align="flex-end" gap="xs">
        <TextInput
          size="sm"
          className="flex-1"
          label={t("landingModular.heroImage", { defaultValue: "Hero Image URL (data-slot='hero.image')" })}
          value={parsed.heroImage}
          onChange={(e) => onCommit({ ...parsed, heroImage: e.currentTarget.value })}
        />
        <Button type="button" size="sm" variant="light" onClick={onOpenMedia}>
          {t("landingModular.pickMedia", { defaultValue: "Pick R2 Image" })}
        </Button>
      </Group>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label={t("landingModular.ctaText", { defaultValue: "Hero CTA Text" })}
          value={parsed.ctaText}
          onChange={(e) => onCommit({ ...parsed, ctaText: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label={t("landingModular.ctaUrl", { defaultValue: "Hero CTA URL ({target})" })}
          value={parsed.ctaUrl}
          onChange={(e) => onCommit({ ...parsed, ctaUrl: e.currentTarget.value })}
        />
      </div>
    </Stack>
  );
}

function ModularListItemCard({
  item,
  onChange,
  onRemove,
}: {
  item: ModularListItem;
  onChange: (next: ModularListItem) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Paper withBorder p="xs" radius="sm">
      <Stack gap="xs">
        <Group justify="space-between" gap="xs">
          <div className="grid flex-1 gap-2 sm:grid-cols-[80px_1fr_120px_90px]">
            <NumberInput
              size="sm"
              min={1}
              max={100}
              aria-label="Rank"
              value={item.rank}
              onChange={(val) => onChange({ ...item, rank: Number(val) || 1 })}
            />
            <TextInput
              size="sm"
              placeholder="Item title"
              value={item.title}
              onChange={(e) => onChange({ ...item, title: e.currentTarget.value })}
            />
            <TextInput
              size="sm"
              placeholder="Badge"
              value={item.badge}
              onChange={(e) => onChange({ ...item, badge: e.currentTarget.value })}
            />
            <TextInput
              size="sm"
              placeholder="9.8"
              value={item.rating}
              onChange={(e) => onChange({ ...item, rating: e.currentTarget.value })}
            />
          </div>
          <Button type="button" size="sm" variant="subtle" color="red" onClick={onRemove}>
            {t("common.remove", { defaultValue: "Remove" })}
          </Button>
        </Group>
        <Textarea
          size="sm"
          minRows={2}
          autosize
          placeholder="Summary"
          value={item.summary}
          onChange={(e) => onChange({ ...item, summary: e.currentTarget.value })}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <TextInput
            size="sm"
            placeholder="CTA text"
            value={item.ctaText}
            onChange={(e) => onChange({ ...item, ctaText: e.currentTarget.value })}
          />
          <TextInput
            size="sm"
            placeholder="{target}"
            value={item.ctaUrl}
            onChange={(e) => onChange({ ...item, ctaUrl: e.currentTarget.value })}
          />
        </div>
      </Stack>
    </Paper>
  );
}

function ModularListSection({
  items,
  onAdd,
  onUpdate,
  onRemove,
}: {
  items: ModularListItem[];
  onAdd: () => void;
  onUpdate: (idx: number, nextItem: ModularListItem) => void;
  onRemove: (idx: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text size="xs" fw={500}>
          {t("landingModular.topNItems", { defaultValue: "Top N Listicle Items (data-slot='items.list')" })}
        </Text>
        <Button type="button" size="sm" variant="default" onClick={onAdd}>
          {t("landingModular.addItem", { defaultValue: "+ Add List Item" })}
        </Button>
      </Group>
      {items.map((item, idx) => (
        <ModularListItemCard
          key={idx}
          item={item}
          onChange={(nextItem) => onUpdate(idx, nextItem)}
          onRemove={() => onRemove(idx)}
        />
      ))}
    </Stack>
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
  const [heroMediaOpen, setHeroMediaOpen] = useState(false);
  const parsed = parseModularContent(modularContentJson) ?? emptyContent();

  const commit = (next: ModularContent) => {
    onChangeModularContentJson(JSON.stringify(next));
  };

  const updateItem = (idx: number, nextItem: ModularListItem) => {
    const items = [...(parsed.items ?? [])];
    items[idx] = nextItem;
    commit({ ...parsed, items });
  };

  return (
    <Paper withBorder p="md" radius="md" className="bg-[var(--tc-bg)]" data-testid="modular-template-form">
      <Stack gap="sm">
        <Text fw={600} size="sm">
          {t("landingModular.sectionTitle", {
            defaultValue: "Pages Static Skeleton + Modular Content (Top N / Rich Media)",
          })}
        </Text>
        <TextInput
          size="sm"
          label={t("landingModular.templateUrl", { defaultValue: "Cloudflare Pages Template URL (https://...)" })}
          placeholder="https://templates.pages.dev/top5-listicle.html"
          value={templateUrl}
          onChange={(e) => onChangeTemplateUrl(e.currentTarget.value)}
        />
        <ModularHeroFields parsed={parsed} onCommit={commit} onOpenMedia={() => setHeroMediaOpen(true)} />
        <div>
          <Text size="xs" fw={500} mb={4}>
            {t("landingModular.richBody", { defaultValue: "Rich Body Content (data-slot='rich.body')" })}
          </Text>
          <Suspense
            fallback={
              <Text size="xs" c="dimmed">
                Loading rich editor...
              </Text>
            }
          >
            <LazyRichMediaEditor
              value={parsed.richBodyHtml}
              onChange={(nextHtml) => commit({ ...parsed, richBodyHtml: nextHtml })}
            />
          </Suspense>
        </div>
        <ModularListSection
          items={parsed.items ?? []}
          onAdd={() =>
            commit({ ...parsed, items: [...(parsed.items ?? []), emptyItem((parsed.items?.length ?? 0) + 1)] })
          }
          onUpdate={updateItem}
          onRemove={(idx) => commit({ ...parsed, items: (parsed.items ?? []).filter((_, i) => i !== idx) })}
        />
        <TextInput
          size="sm"
          label={t("landingModular.disclaimer", { defaultValue: "Disclaimer (data-slot='disclaimer')" })}
          value={parsed.disclaimer}
          onChange={(e) => commit({ ...parsed, disclaimer: e.currentTarget.value })}
        />
      </Stack>
      <R2MediaPickerModal
        opened={heroMediaOpen}
        onClose={() => setHeroMediaOpen(false)}
        onSelect={(url) => commit({ ...parsed, heroImage: url })}
      />
    </Paper>
  );
}
