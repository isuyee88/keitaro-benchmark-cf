// OfferMetadataCard — Offer 电商结构化商品元数据与主图/规格配置卡片。
import { Button, NumberInput, Paper, Stack, Text, TextInput } from "@mantine/core";
import type { OfferMetadata } from "../../../shared/offer-metadata";
import { OfferSpecsEditor } from "./OfferSpecsPanel";

export function OfferMetadataCard({
  meta,
  commitMeta,
  onOpenMedia,
}: {
  meta: OfferMetadata;
  commitMeta: (patch: Partial<OfferMetadata>) => void;
  onOpenMedia: () => void;
}) {
  return (
    <Paper withBorder p="md" radius="sm">
      <Stack gap="sm">
        <Text fw={600} size="sm">
          电商商品结构化信息（自动内联至着陆页 Offer / 对比模块）
        </Text>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <TextInput
            label="商品展示标题 (Product Title)"
            placeholder="例如：Ergonomic Mesh Office Chair Pro"
            value={meta.productTitle ?? ""}
            onChange={(e) => commitMeta({ productTitle: e.currentTarget.value || undefined })}
          />
          <TextInput
            label="优惠码 (Coupon Code)"
            placeholder="例如：SAVE30"
            value={meta.couponCode ?? ""}
            onChange={(e) => commitMeta({ couponCode: e.currentTarget.value || undefined })}
          />
          <TextInput
            label="现价 (Price)"
            placeholder="例如：$199.00"
            value={meta.price ?? ""}
            onChange={(e) => commitMeta({ price: e.currentTarget.value || undefined })}
          />
          <TextInput
            label="原价 (Old Price)"
            placeholder="例如：$299.00"
            value={meta.oldPrice ?? ""}
            onChange={(e) => commitMeta({ oldPrice: e.currentTarget.value || undefined })}
          />
          <NumberInput
            label="评分 (Rating, 0 - 5)"
            min={0}
            max={5}
            step={0.1}
            decimalScale={1}
            value={meta.rating ?? ""}
            onChange={(v) => commitMeta({ rating: typeof v === "number" ? v : undefined })}
          />
          <div className="flex items-end gap-2">
            <TextInput
              className="flex-1"
              label="商品主图 URL (R2 / HTTPS)"
              placeholder="https://..."
              value={meta.imageUrl ?? ""}
              onChange={(e) => commitMeta({ imageUrl: e.currentTarget.value || undefined })}
            />
            <Button type="button" size="sm" variant="default" onClick={onOpenMedia}>
              R2 媒体库
            </Button>
          </div>
        </div>
        {meta.imageUrl && (
          <img
            src={meta.imageUrl}
            alt={meta.productTitle || "Offer preview"}
            className="h-24 w-24 rounded border border-[var(--tc-border)] object-cover"
          />
        )}
        <OfferSpecsEditor specs={meta.specs} onSpecsChange={(specs) => commitMeta({ specs })} />
      </Stack>
    </Paper>
  );
}
