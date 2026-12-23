/**
 * @module web/src/components/SmartTrackingConfigCard
 * Self-configurable smart tracking script settings + live Offer URL Sub ID preview.
 */
import { useMemo, useState } from "react";
import { Badge, Group, Paper, Stack, Switch, Text, TextInput } from "@mantine/core";
import type { TrackingConfig } from "../../../shared/landing-modular";
import { AFFILIATE_NETWORK_OPTIONS, injectSubIdAfterOfferId } from "../../../shared/smart-subid";
import StackedSelect from "./StackedSelect";

const PLACEMENT_OPTIONS = [
  { value: "after_offer_id", label: "紧跟在 Offer ID 参数后（推荐）" },
  { value: "append", label: "追加到查询参数末尾" },
];

const CLICK_ID_SOURCE_OPTIONS = [
  { value: "auto", label: "自动（优先 URL click_id/subid，缺失则生成 UUID）" },
  { value: "url_or_uuid", label: "URL 参数优先 + 会话 UUID" },
  { value: "uuid", label: "始终使用会话 UUID" },
];

const SAMPLE_OFFER_URL = "https://track.hasoffers.com/aff_c?offer_id=88421&aff_id=4012&source=lp";

function SmartTrackingFieldsGrid({
  tracking,
  network,
  placement,
  onChange,
}: {
  tracking: TrackingConfig;
  network: string;
  placement: "after_offer_id" | "append";
  onChange: (next: TrackingConfig) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <StackedSelect
        size="xs"
        label="联盟匹配模式"
        data={AFFILIATE_NETWORK_OPTIONS as Array<{ value: string; label: string }>}
        value={network}
        onChange={(v) => onChange({ ...tracking, affiliateNetwork: v || "auto" })}
        searchable
      />
      <TextInput
        size="xs"
        label="自定义 Sub ID 参数名（留空则自动匹配）"
        placeholder="例如 subId1 / clickref / aff_sub"
        value={tracking.customSubIdParam ?? ""}
        onChange={(e) => onChange({ ...tracking, customSubIdParam: e.currentTarget.value })}
      />
      <StackedSelect
        size="xs"
        label="Sub ID 写入位置"
        data={PLACEMENT_OPTIONS}
        value={placement}
        onChange={(v) => onChange({ ...tracking, subIdPlacement: v === "append" ? "append" : "after_offer_id" })}
      />
      <StackedSelect
        size="xs"
        label="Click ID 来源"
        data={CLICK_ID_SOURCE_OPTIONS}
        value={tracking.clickIdSource || "auto"}
        onChange={(v) =>
          onChange({
            ...tracking,
            clickIdSource: v === "uuid" || v === "url_or_uuid" ? v : "auto",
          })
        }
      />
      <TextInput
        size="xs"
        label="Offer 链接选择器 (CSS Selector)"
        value={tracking.offerLinkSelector ?? "a[data-lp-cta], a[data-tc-direct], a[data-offer-link]"}
        onChange={(e) => onChange({ ...tracking, offerLinkSelector: e.currentTarget.value })}
      />
      <TextInput
        size="xs"
        label="点击打点端点 (Beacon URL)"
        value={tracking.beaconEndpoint ?? "/cta/beacon"}
        onChange={(e) => onChange({ ...tracking, beaconEndpoint: e.currentTarget.value })}
      />
    </div>
  );
}

function SmartTrackingPreviewBox({
  sampleUrl,
  onSampleUrlChange,
  network,
  customSubIdParam,
  placement,
}: {
  sampleUrl: string;
  onSampleUrlChange: (value: string) => void;
  network: string;
  customSubIdParam?: string;
  placement: "after_offer_id" | "append";
}) {
  const preview = useMemo(
    () =>
      injectSubIdAfterOfferId(sampleUrl, "clk_demo_8821", {
        networkHint: network,
        customSubIdParam,
        placement,
      }),
    [sampleUrl, network, customSubIdParam, placement],
  );

  return (
    <Paper withBorder p="xs" radius="xs" bg="var(--tc-surface)">
      <Stack gap={4}>
        <Group justify="space-between" gap="xs">
          <Text size="xs" fw={500}>
            Offer URL 智能匹配实时预览
          </Text>
          <Badge size="xs" variant="outline" color="teal">
            {preview.match.networkName} · {preview.match.subIdParam}
            {preview.insertedAfterKey ? ` (紧跟 ${preview.insertedAfterKey} 后)` : ""}
          </Badge>
        </Group>
        <TextInput
          size="xs"
          aria-label="测试 Offer URL"
          value={sampleUrl}
          onChange={(e) => onSampleUrlChange(e.currentTarget.value)}
          styles={{ input: { fontFamily: "monospace", fontSize: 11 } }}
        />
        <Text
          size="xs"
          c="dimmed"
          style={{ fontFamily: "monospace", wordBreak: "break-all" }}
          data-testid="smart-tracking-preview-url"
        >
          {preview.url}
        </Text>
      </Stack>
    </Paper>
  );
}

export function SmartTrackingConfigCard({
  tracking,
  onChange,
}: {
  tracking: TrackingConfig;
  onChange: (next: TrackingConfig) => void;
}) {
  const [sampleUrl, setSampleUrl] = useState(SAMPLE_OFFER_URL);
  const autoEnabled = tracking.autoSubIdEnabled !== false;
  const network = tracking.affiliateNetwork || "auto";
  const placement = tracking.subIdPlacement || "after_offer_id";

  return (
    <Paper withBorder p="xs" radius="sm" data-testid="smart-tracking-config-card">
      <Stack gap="xs">
        <Group justify="space-between" wrap="wrap" gap="xs">
          <Switch
            size="xs"
            label="智能联盟 Sub ID 匹配与点击自动注入"
            checked={autoEnabled}
            onChange={(e) => onChange({ ...tracking, autoSubIdEnabled: e.currentTarget.checked })}
          />
          <Badge size="xs" variant="light" color={autoEnabled ? "teal" : "gray"}>
            {autoEnabled ? "已启用" : "已关闭"}
          </Badge>
        </Group>

        {autoEnabled && (
          <>
            <SmartTrackingFieldsGrid
              tracking={tracking}
              network={network}
              placement={placement}
              onChange={onChange}
            />
            <SmartTrackingPreviewBox
              sampleUrl={sampleUrl}
              onSampleUrlChange={setSampleUrl}
              network={network}
              customSubIdParam={tracking.customSubIdParam}
              placement={placement}
            />
          </>
        )}
      </Stack>
    </Paper>
  );
}
