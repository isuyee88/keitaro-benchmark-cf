import { useContext, useState } from "react";
import { Accordion, Badge, Group, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import { DialogDepth, popupZIndex } from "../lib/dialog-layer";
import { parseOfferMetadata, type OfferMetadata } from "../../../shared/offer-metadata";

export type OfferBindingMode = "dynamic" | "snapshot";

interface OfferListItem {
  id: number | string;
  name?: string | null;
  url?: string | null;
  values_json?: string | null;
}

export interface OfferBindingValue {
  offerId?: string;
  mode?: OfferBindingMode;
  lockedFields?: string[];
}

function buildBoundProps(
  offer: OfferListItem,
  meta: OfferMetadata | undefined,
  mode: OfferBindingMode,
): Record<string, string> {
  const oid = String(offer.id);
  if (mode === "dynamic") {
    return {
      title: `{{offer:${oid}:title}}`,
      price: `{{offer:${oid}:price}}`,
      oldPrice: `{{offer:${oid}:oldPrice}}`,
      couponCode: `{{offer:${oid}:couponCode}}`,
      rating: `{{offer:${oid}:rating}}`,
      image: `{{offer:${oid}:imageUrl}}`,
      ctaUrl: `{{offer:${oid}:url}}`,
    };
  }
  const s = (v: unknown) => (v == null ? "" : String(v));
  return {
    title: s(meta?.productTitle ?? offer.name),
    price: s(meta?.price),
    oldPrice: s(meta?.oldPrice),
    couponCode: s(meta?.couponCode),
    rating: s(meta?.rating),
    image: s(meta?.imageUrl),
    ctaUrl: s(offer.url),
  };
}

function OfferSpecsPreview({ meta }: { meta: OfferMetadata | undefined }) {
  if (!meta || meta.specs.length === 0) return null;
  return (
    <Accordion variant="contained" radius="sm">
      <Accordion.Item value="specs">
        <Accordion.Control>
          <Text size="xs">Offer 规格参数 ({meta.specs.length})</Text>
        </Accordion.Control>
        <Accordion.Panel>
          <Stack gap={4}>
            {meta.specs.map((s) => (
              <Group key={s.key} justify="space-between" gap={8}>
                <Text size="xs" c="dimmed">
                  {s.key}
                </Text>
                <Text size="xs" fw={500}>
                  {s.value}
                </Text>
              </Group>
            ))}
          </Stack>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

export function OfferBindingControl({
  value,
  onChange,
  onApplyFields,
}: {
  value: unknown;
  onChange: (next: OfferBindingValue) => void;
  onApplyFields?: (fields: Record<string, string>) => void;
}) {
  const current: OfferBindingValue =
    value && typeof value === "object" ? (value as OfferBindingValue) : { mode: "dynamic" };
  const mode: OfferBindingMode = current.mode === "snapshot" ? "snapshot" : "dynamic";
  const depth = useContext(DialogDepth);
  const [selectedMeta, setSelectedMeta] = useState<OfferMetadata | undefined>(undefined);

  const offersQ = useQuery({
    queryKey: ["admin-offers-puck-binding"],
    queryFn: () => apiFetch<{ items?: OfferListItem[] }>("/api/admin/offers?limit=500"),
  });
  const offers = offersQ.data?.items ?? [];

  const applyOffer = (offerId: string | null, nextMode: OfferBindingMode) => {
    const nextVal: OfferBindingValue = { ...current, offerId: offerId ?? undefined, mode: nextMode };
    onChange(nextVal);
    if (!offerId) {
      setSelectedMeta(undefined);
      return;
    }
    const hit = offers.find((o) => String(o.id) === offerId);
    if (!hit) return;
    const meta = parseOfferMetadata(hit.values_json);
    setSelectedMeta(meta);
    onApplyFields?.(buildBoundProps(hit, meta, nextMode));
  };

  return (
    <Stack gap={8} data-testid="puck-offer-binding-field">
      <Group justify="space-between" gap={6}>
        <Text size="xs" fw={500}>
          绑定 Offer
        </Text>
        <Badge size="xs" variant="light" color={mode === "dynamic" ? "blue" : "gray"}>
          {mode === "dynamic" ? "动态同步" : "快照锁定"}
        </Badge>
      </Group>

      <Select
        size="xs"
        searchable
        clearable
        placeholder="选择要绑定的 Offer"
        comboboxProps={{ zIndex: popupZIndex(useContext(DialogDepth)), width: "min(320px, calc(100vw - 24px))" }}
        data={offers.map((o) => ({ value: String(o.id), label: `#${o.id} ${o.name ?? "Unnamed"}` }))}
        value={current.offerId ?? null}
        onChange={(id) => applyOffer(id, mode)}
      />

      <SegmentedControl
        size="xs"
        fullWidth
        value={mode}
        onChange={(m) => applyOffer(current.offerId ?? null, m as OfferBindingMode)}
        data={[
          { value: "dynamic", label: "动态占位 ({{offer:...}})" },
          { value: "snapshot", label: "静态快照" },
        ]}
      />

      <OfferSpecsPreview meta={selectedMeta} />
    </Stack>
  );
}

export const OFFER_BINDING_FIELD = {
  type: "custom" as const,
  label: "Offer 绑定",
  render: ({ value, onChange }: { value: unknown; onChange: (val: OfferBindingValue) => void }) => (
    <OfferBindingControl value={value} onChange={onChange} />
  ),
};
