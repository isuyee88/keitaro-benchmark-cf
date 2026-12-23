import { useState } from "react";
import { Button, Group, NumberInput, Stack, Switch, Text, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { FloatingConfig, LandingThemeId, TrackingConfig, TrafficChannelId } from "../../../shared/landing-modular";
import { apiFetch } from "../lib/api";
import Modal from "./Modal";
import { SmartTrackingConfigCard } from "./SmartTrackingConfigCard";
import StackedSelect from "./StackedSelect";

export interface SavedTemplateRecord {
  id: string;
  name: string;
  channel: string;
  description: string;
  theme: string;
  template_url: string | null;
  modular_content_json: string;
}

const CHANNEL_OPTIONS = [
  { value: "cps", label: "CPS 评测 / 榜单" },
  { value: "native", label: "Native 原生广告" },
  { value: "search", label: "Search 搜索广告" },
  { value: "push", label: "Push 推送广告" },
  { value: "custom", label: "通用自定义" },
];

function StickyBarInputs({ floating, onChange }: { floating: FloatingConfig; onChange: (n: FloatingConfig) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-4">
      <TextInput
        size="xs"
        label="Bar Copy"
        value={floating.stickyBarText}
        onChange={(e) => onChange({ ...floating, stickyBarText: e.currentTarget.value })}
      />
      <TextInput
        size="xs"
        label="Price Tag"
        value={floating.stickyBarPrice}
        onChange={(e) => onChange({ ...floating, stickyBarPrice: e.currentTarget.value })}
      />
      <TextInput
        size="xs"
        label="Button Text"
        value={floating.stickyBarCtaText}
        onChange={(e) => onChange({ ...floating, stickyBarCtaText: e.currentTarget.value })}
      />
      <TextInput
        size="xs"
        label="CTA URL ({target})"
        value={floating.stickyBarCtaUrl}
        onChange={(e) => onChange({ ...floating, stickyBarCtaUrl: e.currentTarget.value })}
      />
    </div>
  );
}

export function FloatingSettingsSection({
  floating,
  onChange,
}: {
  floating: FloatingConfig;
  onChange: (next: FloatingConfig) => void;
}) {
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Switch
          label="Sticky Bottom CTA Bar (REHub Mobile Panel)"
          checked={floating.stickyBarEnabled}
          onChange={(e) => onChange({ ...floating, stickyBarEnabled: e.currentTarget.checked })}
        />
        <Switch
          label="Show Only After Scroll"
          checked={floating.showAfterScroll}
          onChange={(e) => onChange({ ...floating, showAfterScroll: e.currentTarget.checked })}
        />
      </Group>
      {floating.stickyBarEnabled ? <StickyBarInputs floating={floating} onChange={onChange} /> : null}
      <Group justify="space-between">
        <Switch
          label="Top Countdown Bar"
          checked={floating.countdownEnabled}
          onChange={(e) => onChange({ ...floating, countdownEnabled: e.currentTarget.checked })}
        />
        <Switch
          label="Sticky TOC Anchor Bar"
          checked={floating.stickyTocEnabled}
          onChange={(e) => onChange({ ...floating, stickyTocEnabled: e.currentTarget.checked })}
        />
      </Group>
      {floating.countdownEnabled ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <TextInput
            size="xs"
            label="Countdown Label"
            value={floating.countdownText}
            onChange={(e) => onChange({ ...floating, countdownText: e.currentTarget.value })}
          />
          <NumberInput
            size="xs"
            label="Minutes"
            min={1}
            max={1440}
            value={floating.countdownMinutes}
            onChange={(v) => onChange({ ...floating, countdownMinutes: Number(v) || 15 })}
          />
        </div>
      ) : null}
    </Stack>
  );
}

export function TrackingSettingsSection({
  tracking,
  onChange,
}: {
  tracking: TrackingConfig;
  onChange: (next: TrackingConfig) => void;
}) {
  const subid = tracking.subIdParams?.subid ?? "{click_id}";
  const sub1 = tracking.subIdParams?.sub1 ?? "{block}";
  const updateSub = (key: string, val: string) => {
    const next = { ...(tracking.subIdParams ?? {}), [key]: val };
    if (!val.trim()) delete next[key];
    onChange({ ...tracking, subIdParams: next });
  };
  return (
    <Stack gap="xs">
      <SmartTrackingConfigCard tracking={tracking} onChange={onChange} />
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="xs"
          label="SubID Param (?subid=...)"
          placeholder="{click_id}"
          value={subid}
          onChange={(e) => updateSub("subid", e.currentTarget.value)}
        />
        <TextInput
          size="xs"
          label="Block Source Param (?sub1=...)"
          placeholder="{block}"
          value={sub1}
          onChange={(e) => updateSub("sub1", e.currentTarget.value)}
        />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="xs"
          label="Meta Pixel ID"
          placeholder="123456789012345"
          value={tracking.metaPixelId}
          onChange={(e) => onChange({ ...tracking, metaPixelId: e.currentTarget.value })}
        />
        <TextInput
          size="xs"
          label="Google Ads ID (AW-... / G-...)"
          placeholder="AW-123456789"
          value={tracking.googleAdsId}
          onChange={(e) => onChange({ ...tracking, googleAdsId: e.currentTarget.value })}
        />
        <TextInput
          size="xs"
          label="Taboola Account ID"
          placeholder="1234567"
          value={tracking.taboolaPixelId}
          onChange={(e) => onChange({ ...tracking, taboolaPixelId: e.currentTarget.value })}
        />
        <TextInput
          size="xs"
          label="TikTok Pixel ID"
          placeholder="C123456789"
          value={tracking.tiktokPixelId}
          onChange={(e) => onChange({ ...tracking, tiktokPixelId: e.currentTarget.value })}
        />
      </div>
    </Stack>
  );
}

async function postTemplateSave(payload: {
  name: string;
  channel: TrafficChannelId;
  description: string;
  theme: LandingThemeId;
  template_url: string | null;
  modular_content_json: string;
}): Promise<SavedTemplateRecord> {
  const json = await apiFetch<{ ok?: boolean; template?: SavedTemplateRecord; error?: string }>(
    "/api/admin/landings/templates",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (!json.ok || !json.template) throw new Error(json.error || "Save failed");
  return json.template;
}

function SaveTemplateFields({
  name,
  channel,
  description,
  err,
  onName,
  onChannel,
  onDescription,
}: {
  name: string;
  channel: TrafficChannelId;
  description: string;
  err: string | null;
  onName: (v: string) => void;
  onChannel: (v: TrafficChannelId) => void;
  onDescription: (v: string) => void;
}) {
  return (
    <>
      <TextInput
        size="sm"
        label="模板名称"
        placeholder="例如：Native 健康软文 + Offer Box"
        value={name}
        onChange={(e) => onName(e.currentTarget.value)}
        data-testid="save-template-name"
        required
      />
      <StackedSelect
        size="sm"
        label="适用流量渠道"
        data-testid="save-template-channel"
        value={channel}
        data={CHANNEL_OPTIONS}
        onChange={(v) => onChannel((v as TrafficChannelId) || "custom")}
      />
      <TextInput
        size="sm"
        label="备注说明"
        placeholder="简述适用 Offer 与注意事项"
        value={description}
        onChange={(e) => onDescription(e.currentTarget.value)}
      />
      {err ? (
        <Text size="xs" c="red" role="alert" data-testid="save-template-error">
          {err}
        </Text>
      ) : null}
    </>
  );
}

function useSaveTemplateForm({
  theme,
  templateUrl,
  modularContentJson,
  onSaved,
  onClose,
}: {
  theme: LandingThemeId;
  templateUrl: string;
  modularContentJson: string;
  onSaved: (tpl: SavedTemplateRecord) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<TrafficChannelId>("cps");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSave = async () => {
    if (!name.trim()) return;
    setSaving(true);
    setErr(null);
    try {
      const tpl = await postTemplateSave({
        name: name.trim(),
        channel,
        description: description.trim(),
        theme,
        template_url: templateUrl.trim() || null,
        modular_content_json: modularContentJson,
      });
      onSaved(tpl);
      setName("");
      setDescription("");
      onClose();
    } catch {
      // 不回显上游错误原文；保存失败统一走安全文案，详细原因留在网络/日志层。
      setErr(
        t("landingModular.saveTemplateFailed", {
          defaultValue: "Could not save the template. Check the name and retry.",
        }),
      );
    } finally {
      setSaving(false);
    }
  };
  return { name, setName, channel, setChannel, description, setDescription, saving, err, handleSave };
}

function SaveTemplateFooter({
  saving,
  canSave,
  onClose,
  onSave,
}: {
  saving: boolean;
  canSave: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <Group justify="flex-end">
      <Button
        type="button"
        size="sm"
        variant="default"
        onClick={onClose}
        disabled={saving}
        data-testid="save-template-cancel"
      >
        取消
      </Button>
      <Button
        type="button"
        size="sm"
        loading={saving}
        disabled={!canSave}
        onClick={onSave}
        data-testid="save-template-submit"
      >
        保存模板
      </Button>
    </Group>
  );
}

export function SaveTemplateModal({
  opened,
  onClose,
  theme,
  templateUrl,
  modularContentJson,
  onSaved,
}: {
  opened: boolean;
  onClose: () => void;
  theme: LandingThemeId;
  templateUrl: string;
  modularContentJson: string;
  onSaved: (tpl: SavedTemplateRecord) => void;
}) {
  const form = useSaveTemplateForm({ theme, templateUrl, modularContentJson, onSaved, onClose });
  if (!opened) return null;
  return (
    <Modal
      title="另存为可复用模板 (Save as Template)"
      onClose={onClose}
      closeDisabled={form.saving}
      width={500}
      footer={
        <SaveTemplateFooter
          saving={form.saving}
          canSave={Boolean(form.name.trim())}
          onClose={onClose}
          onSave={form.handleSave}
        />
      }
    >
      <Stack gap="sm">
        <SaveTemplateFields
          name={form.name}
          channel={form.channel}
          description={form.description}
          err={form.err}
          onName={form.setName}
          onChannel={form.setChannel}
          onDescription={form.setDescription}
        />
      </Stack>
    </Modal>
  );
}
