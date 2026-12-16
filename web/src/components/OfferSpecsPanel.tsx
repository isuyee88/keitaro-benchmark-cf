import { useContext, useState } from "react";
import {
  Badge,
  Button,
  Group,
  NumberInput,
  Paper,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import {
  parseOfferMetadata,
  parseOfferProbeStatus,
  parseSpecsFromText,
  serializeOfferMetadata,
  type OfferMetadata,
  type OfferOnDeadLink,
  type OfferOutboundMode,
  type OfferProbeStatus,
} from "../../../shared/offer-metadata";
import { getToken } from "../lib/auth";
import { DialogDepth, popupZIndex } from "../lib/dialog-layer";
import { R2MediaPickerModal } from "./R2MediaPickerModal";

export interface OfferSpecsPanelProps {
  offerId?: string;
  metadataJson: string;
  onMetadataChange: (next: string) => void;
  outboundMode: OfferOutboundMode;
  onOutboundModeChange: (next: OfferOutboundMode) => void;
  hideReferer: boolean;
  onHideRefererChange: (next: boolean) => void;
  onDeadLink: OfferOnDeadLink;
  onDeadLinkChange: (next: OfferOnDeadLink) => void;
  probeStatusJson?: string;
  onProbeUpdated?: (nextProbeJson: string) => void;
}

function OfferPolicyCard({
  outboundMode,
  onOutboundModeChange,
  hideReferer,
  onHideRefererChange,
  onDeadLink,
  onDeadLinkChange,
}: Pick<
  OfferSpecsPanelProps,
  "outboundMode" | "onOutboundModeChange" | "hideReferer" | "onHideRefererChange" | "onDeadLink" | "onDeadLinkChange"
>) {
  const depth = useContext(DialogDepth);
  return (
    <Paper withBorder p="md" radius="sm">
      <Stack gap="sm">
        <Text fw={600} size="sm">
          出站追踪、Referer 与链路风控策略
        </Text>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Select
            label="出站模式 (Outbound Mode)"
            description="直跳模式由着陆页轻量 JS 附带 click_id UUID 并异步 sendBeacon 打点，减少一次跳转延迟"
            comboboxProps={{ zIndex: popupZIndex(depth) }}
            data={[
              { value: "direct", label: "直跳 + UUID 异步打点 (Direct, 推荐)" },
              { value: "redirect_302", label: "服务端 302 跳转 (Legacy 302)" },
            ]}
            value={outboundMode}
            onChange={(v) => onOutboundModeChange(v === "redirect_302" ? "redirect_302" : "direct")}
            allowDeselect={false}
          />
          <Select
            label="死链探测异常动作 (Dead-link Policy)"
            description="新建/改链或手动探测失败时的处理动作（异常必发飞书告警）"
            comboboxProps={{ zIndex: popupZIndex(depth) }}
            data={[
              { value: "pause_and_fallback", label: "自动暂停并切换备选 Offer + 飞书告警" },
              { value: "alert_only", label: "仅发送飞书告警（保持在跑）" },
              { value: "ignore", label: "仅记录状态，不告警不暂停" },
            ]}
            value={onDeadLink}
            onChange={(v) => onDeadLinkChange(v === "alert_only" || v === "ignore" ? v : "pause_and_fallback")}
            allowDeselect={false}
          />
        </div>
        <Switch
          label="隐藏 Referer (Hide Referer)"
          description="默认关闭；开启后着陆页出站链接自动附加 rel='noreferrer noopener' 与 meta referrer 控制"
          checked={hideReferer}
          onChange={(e) => onHideRefererChange(e.currentTarget.checked)}
        />
      </Stack>
    </Paper>
  );
}

function ProbeResultSummary({ probe }: { probe: OfferProbeStatus }) {
  const statusLabel = probe.ok ? `健康 HTTP ${probe.statusCode ?? 200}` : `异常 ${probe.statusCode ?? "ERR"}`;
  return (
    <div className="space-y-1.5 text-xs text-[var(--tc-text-muted)]">
      <Group gap="xs">
        <Badge color={probe.ok ? "green" : "red"} variant="light">
          {statusLabel}
        </Badge>
        <span>跳数: {probe.hopCount}</span>
        <span>最近检测: {probe.checkedAt}</span>
      </Group>
      <div>
        首跳联盟域 (preconnect): <code>{probe.firstHopDomain || "—"}</code> · 末跳官网域 (preconnect):{" "}
        <code>{probe.lastHopDomain || "—"}</code>
      </div>
      {probe.domains.length > 2 && (
        <div>
          中间跳域名 (dns-prefetch): <code>{probe.domains.slice(1, probe.domains.length - 1).join(", ")}</code>
        </div>
      )}
      {probe.finalUrl && (
        <div className="truncate">
          最终落地 URL: <code>{probe.finalUrl}</code>
        </div>
      )}
      {probe.error && <div className="text-[var(--tc-neg)]">错误详情: {probe.error}</div>}
    </div>
  );
}

function OfferProbeCard({
  offerId,
  probe,
  onProbeUpdated,
}: {
  offerId?: string;
  probe: OfferProbeStatus | null;
  onProbeUpdated?: (nextProbeJson: string) => void;
}) {
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);

  const handleRunProbe = async () => {
    if (!offerId) return;
    setProbing(true);
    setProbeError(null);
    try {
      const token = getToken();
      const res = await fetch(`/api/admin/offers/${encodeURIComponent(offerId)}/probe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const json = (await res.json()) as { ok?: boolean; probe?: OfferProbeStatus; error?: string };
      if (!res.ok || !json.probe) throw new Error(json.error || `Probe failed (${res.status})`);
      onProbeUpdated?.(JSON.stringify(json.probe));
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : "Probe request failed");
    } finally {
      setProbing(false);
    }
  };

  return (
    <Paper withBorder p="md" radius="sm">
      <Stack gap="sm">
        <Group justify="space-between">
          <Text fw={600} size="sm">
            追踪链路探测与预连接域名 (Preconnect / DNS-Prefetch)
          </Text>
          <Button
            type="button"
            size="xs"
            variant="light"
            disabled={!offerId || probing}
            loading={probing}
            onClick={() => void handleRunProbe()}
            data-testid="offer-probe-trigger"
          >
            {offerId ? "立即检测链路" : "保存 Offer 后可检测"}
          </Button>
        </Group>
        {probeError && (
          <Text size="xs" c="red">
            {probeError}
          </Text>
        )}
        {probe ? (
          <ProbeResultSummary probe={probe} />
        ) : (
          <Text size="xs" c="dimmed">
            尚未探测链路。保存或点击“立即检测链路”后，系统将自动识别跳转域名并优化着陆页 preconnect。
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

function OfferSpecsBulkBox({
  specs,
  onMerge,
}: {
  specs: OfferMetadata["specs"];
  onMerge: (next: OfferMetadata["specs"]) => void;
}) {
  const [bulkText, setBulkText] = useState("");
  const handleApply = () => {
    const parsed = parseSpecsFromText(bulkText);
    if (parsed.length === 0) return;
    const map = new Map<string, { key: string; value: string }>();
    for (const item of specs) {
      if (item.key.trim()) map.set(item.key.trim().toLowerCase(), item);
    }
    for (const item of parsed) map.set(item.key.trim().toLowerCase(), item);
    onMerge(Array.from(map.values()).slice(0, 50));
    setBulkText("");
  };
  return (
    <Stack gap="xs" className="rounded border border-[var(--tc-border)] p-3">
      <Textarea
        label="粘贴多行规格（支持 `尺寸: 120cm`、`重量：3kg` 或 Tab 分隔）"
        minRows={3}
        value={bulkText}
        onChange={(e) => setBulkText(e.currentTarget.value)}
        placeholder={"尺寸: 120 x 60 cm\n材质：透气网布 + 铝合金\n质保: 3年"}
      />
      <Group justify="flex-end">
        <Button type="button" size="xs" onClick={handleApply}>
          解析并合并
        </Button>
      </Group>
    </Stack>
  );
}

function OfferSpecsEditor({
  specs,
  onSpecsChange,
}: {
  specs: OfferMetadata["specs"];
  onSpecsChange: (next: OfferMetadata["specs"]) => void;
}) {
  const [bulkOpen, setBulkOpen] = useState(false);
  const updateSpec = (idx: number, field: "key" | "value", val: string) => {
    onSpecsChange(specs.map((row, i) => (i === idx ? { ...row, [field]: val } : row)));
  };

  return (
    <>
      <Group justify="space-between" mt="xs">
        <Text fw={500} size="xs">
          商品规格参数表 (Specs KV，最多 50 条)
        </Text>
        <Group gap="xs">
          <Button type="button" size="xs" variant="subtle" onClick={() => setBulkOpen((v) => !v)}>
            {bulkOpen ? "收起批量粘贴" : "批量粘贴解析"}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="light"
            onClick={() => specs.length < 50 && onSpecsChange([...specs, { key: "", value: "" }])}
            disabled={specs.length >= 50}
          >
            + 新增规格行
          </Button>
        </Group>
      </Group>
      {bulkOpen && (
        <OfferSpecsBulkBox
          specs={specs}
          onMerge={(next) => {
            onSpecsChange(next);
            setBulkOpen(false);
          }}
        />
      )}
      {specs.length === 0 ? (
        <Text size="xs" c="dimmed">
          暂无商品规格。可点击“新增规格行”或“批量粘贴解析”。
        </Text>
      ) : (
        <Stack gap="xs">
          {specs.map((row, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <TextInput
                className="w-1/3"
                size="xs"
                placeholder="规格名（如 尺寸）"
                value={row.key}
                onChange={(e) => updateSpec(idx, "key", e.currentTarget.value)}
              />
              <TextInput
                className="flex-1"
                size="xs"
                placeholder="规格值（如 120 x 60 cm）"
                value={row.value}
                onChange={(e) => updateSpec(idx, "value", e.currentTarget.value)}
              />
              <Button
                type="button"
                size="xs"
                variant="subtle"
                color="red"
                onClick={() => onSpecsChange(specs.filter((_, i) => i !== idx))}
              >
                删除
              </Button>
            </div>
          ))}
        </Stack>
      )}
    </>
  );
}

function OfferMetadataCard({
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

export function OfferSpecsPanel(props: OfferSpecsPanelProps) {
  const meta = parseOfferMetadata(props.metadataJson);
  const probe = parseOfferProbeStatus(props.probeStatusJson);
  const [mediaOpen, setMediaOpen] = useState(false);

  const commitMeta = (patch: Partial<OfferMetadata>) => {
    props.onMetadataChange(serializeOfferMetadata({ ...meta, ...patch }) ?? "");
  };

  return (
    <Stack gap="md" data-testid="offer-specs-panel">
      <OfferPolicyCard {...props} />
      <OfferProbeCard offerId={props.offerId} probe={probe} onProbeUpdated={props.onProbeUpdated} />
      <OfferMetadataCard meta={meta} commitMeta={commitMeta} onOpenMedia={() => setMediaOpen(true)} />
      <R2MediaPickerModal
        opened={mediaOpen}
        onClose={() => setMediaOpen(false)}
        onSelect={(url) => {
          commitMeta({ imageUrl: url });
          setMediaOpen(false);
        }}
      />
    </Stack>
  );
}
