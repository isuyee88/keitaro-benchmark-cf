/**
 * @module web/src/components/CampaignQuickLaunchModal
 * 1-page Campaign Quick Launch wizard: pick Offer + optional Traffic Source + 0/1/2 Landings
 * (for direct, single-lander, or 50/50 A/B split) and create Campaign + active independent Flow
 * in a single click with copyable tracking link output.
 */
import { useState } from "react";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Checkbox, Group, Stack, Text, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { apiFetch } from "../lib/api";
import { buildQuickLaunchPayloads } from "../lib/campaign-quick-launch";
import { getEntity } from "../lib/entities";
import Modal from "./Modal";
import RelationSelect from "./RelationSelect";
import { TcCopyButton } from "./ui-blocks/barrel";

interface CreatedResult {
  campaignId: string;
  campaignName: string;
  flowId: string | null;
  trackingUrl: string;
  mode: "direct" | "single_landing" | "ab_split";
}

interface QuickLaunchFormState {
  offerId: string;
  sourceId: string;
  landingAId: string;
  landingBId: string;
  customName: string;
  bindAbVisitors: boolean;
}

const INITIAL_STATE: QuickLaunchFormState = {
  offerId: "",
  sourceId: "",
  landingAId: "",
  landingBId: "",
  customName: "",
  bindAbVisitors: true,
};

function QuickLaunchResultView({ result, onClose }: { result: CreatedResult; onClose: () => void }) {
  const modeLabel =
    result.mode === "ab_split"
      ? "50/50 A/B 着陆页分流 + slo 访客绑定"
      : result.mode === "single_landing"
        ? "单着陆页独立池 Flow"
        : "直链模式";
  return (
    <Stack gap="sm" data-testid="quick-launch-result">
      <Group gap="xs">
        <Badge color="teal" variant="light">
          已创建并激活
        </Badge>
        <Badge color="blue" variant="light">
          {modeLabel}
        </Badge>
      </Group>
      <Text size="sm" fw={600}>
        {result.campaignName}（Campaign #{result.campaignId}
        {result.flowId ? ` · Flow #${result.flowId}` : ""}）
      </Text>
      <code className="block break-all rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-2 font-mono text-xs">
        {result.trackingUrl}
      </code>
      <Group justify="space-between" mt="xs">
        <TcCopyButton
          value={result.trackingUrl}
          size="sm"
          label="复制推广链接"
          copiedLabel="已复制"
          testId="quick-launch-copy-url"
        />
        <Group gap="xs">
          <Button component={Link} to={`/campaigns/${result.campaignId}`} size="sm" variant="default" onClick={onClose}>
            打开 Campaign
          </Button>
          <Button size="sm" onClick={onClose}>
            完成
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}

function QuickLaunchFormView({
  form,
  busy,
  onPatch,
  onCancel,
  onSubmit,
}: {
  form: QuickLaunchFormState;
  busy: boolean;
  onPatch: (patch: Partial<QuickLaunchFormState>) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <Stack gap="sm" data-testid="quick-launch-form">
      <Text size="xs" c="dimmed">
        选择 Offer 与着陆页（选 2 个即自动建立 50/50 A/B 独立池分流），系统自动命名并一键激活。
      </Text>
      <RelationSelect
        label="推广 Offer（必填）"
        entity="offers"
        value={form.offerId}
        state="active"
        testId="quick-launch-offer"
        onChange={(offerId) => onPatch({ offerId })}
      />
      <RelationSelect
        label="流量源（可选，如 Taboola / Outbrain）"
        entity="sources"
        value={form.sourceId}
        testId="quick-launch-source"
        onChange={(sourceId) => onPatch({ sourceId })}
      />
      <div className="grid gap-3 md:grid-cols-2">
        <RelationSelect
          label="着陆页 A（可选，留空直链）"
          entity="landings"
          value={form.landingAId}
          state="active"
          testId="quick-launch-landing-a"
          onChange={(landingAId) => onPatch({ landingAId })}
        />
        <RelationSelect
          label="着陆页 B（可选，自动 50/50 A/B）"
          entity="landings"
          value={form.landingBId}
          state="active"
          testId="quick-launch-landing-b"
          onChange={(landingBId) => onPatch({ landingBId })}
        />
      </div>
      <Checkbox
        label="开启 A/B 访客强绑定（slo · 7 天 TTL，防止复访污染测试样本）"
        checked={form.bindAbVisitors}
        onChange={(e) => onPatch({ bindAbVisitors: e.currentTarget.checked })}
        data-testid="quick-launch-bind-visitors"
      />
      <TextInput
        label="Campaign 名称（可留空自动命名）"
        placeholder="留空则自动按 [国家] Offer - 流量源 生成"
        value={form.customName}
        onChange={(e) => onPatch({ customName: e.currentTarget.value })}
        data-testid="quick-launch-name"
      />
      <Group justify="flex-end" mt="xs">
        <Button variant="default" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button size="sm" loading={busy} disabled={!form.offerId} data-testid="quick-launch-submit" onClick={onSubmit}>
          一键创建并获取链接
        </Button>
      </Group>
    </Stack>
  );
}

function strField(row: Record<string, unknown> | null, key: string): string | undefined {
  const val = row?.[key];
  return typeof val === "string" ? val : undefined;
}

function createdIdOf(res: { row?: { id?: string | number }; id?: string | number }): string {
  return String(res.row?.id ?? res.id ?? "");
}

async function executeQuickLaunch(form: QuickLaunchFormState): Promise<CreatedResult> {
  const [offer, source] = await Promise.all([
    getEntity("offers", form.offerId),
    form.sourceId ? getEntity("sources", form.sourceId).catch(() => null) : Promise.resolve(null),
  ]);
  const plan = buildQuickLaunchPayloads({
    offerId: form.offerId,
    offerName: strField(offer, "name"),
    offerCountry: strField(offer, "country"),
    sourceId: form.sourceId || undefined,
    sourceName: strField(source, "name"),
    landingAId: form.landingAId || undefined,
    landingBId: form.landingBId || undefined,
    customName: form.customName,
    bindAbVisitors: form.bindAbVisitors,
  });

  const campRes = await apiFetch<{ row?: { id?: string | number }; id?: string | number }>("/api/admin/campaigns", {
    method: "POST",
    body: JSON.stringify(plan.campaignBody),
  });
  const campaignId = createdIdOf(campRes);
  if (!campaignId) throw new Error("campaign_create_missing_id");

  let flowId: string | null = null;
  if (plan.buildFlowBody) {
    const flowRes = await apiFetch<{ row?: { id?: string | number }; id?: string | number }>("/api/admin/flows", {
      method: "POST",
      body: JSON.stringify(plan.buildFlowBody(campaignId)),
    });
    flowId = createdIdOf(flowRes) || null;
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return {
    campaignId,
    campaignName: plan.campaignName,
    flowId,
    trackingUrl: `${origin}/c/${campaignId}`,
    mode: plan.mode,
  };
}

function useQuickLaunchMutation(form: QuickLaunchFormState, onCreated: (res: CreatedResult) => void) {
  const qc = useQueryClient();
  return useMutation<CreatedResult, Error, void>({
    mutationFn: () => executeQuickLaunch(form),
    onSuccess: (res) => {
      onCreated(res);
      void qc.invalidateQueries({ queryKey: ["entities", "campaigns"] });
      void qc.invalidateQueries({ queryKey: ["entities", "flows"] });
      notifications.show({ title: "快速开跑成功", message: `已创建 Campaign #${res.campaignId}`, color: "teal" });
    },
    onError: () => {
      notifications.show({
        title: "快速开跑失败",
        message: "请确认所选 Offer 与着陆页均为 active 状态（本地着陆页需含 {offer} CTA），然后重试。",
        color: "red",
      });
    },
  });
}

export default function CampaignQuickLaunchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form, setForm] = useState<QuickLaunchFormState>(INITIAL_STATE);
  const [created, setCreated] = useState<CreatedResult | null>(null);
  const launch = useQuickLaunchMutation(form, setCreated);

  const resetAndClose = () => {
    setCreated(null);
    setForm(INITIAL_STATE);
    onClose();
  };

  if (!open) return null;

  return (
    <Modal title="快速开跑（1 页建流 · 支持 50/50 A/B）" onClose={resetAndClose} width={640}>
      {created ? (
        <QuickLaunchResultView result={created} onClose={resetAndClose} />
      ) : (
        <QuickLaunchFormView
          form={form}
          busy={launch.isPending}
          onPatch={(patch) => setForm((cur) => ({ ...cur, ...patch }))}
          onCancel={resetAndClose}
          onSubmit={() => launch.mutate()}
        />
      )}
    </Modal>
  );
}
