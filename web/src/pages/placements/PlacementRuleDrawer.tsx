/**
 * @module web/src/pages/placements/PlacementRuleDrawer
 * Mantine Drawer for editing per-campaign (or default) L1/L2/L3 stop-loss rules.
 */
import { Button, Drawer, Group, NumberInput, Select, Stack, Switch, Text, TextInput } from "@mantine/core";
import { useState } from "react";
import { savePlacementRule, type PlacementRuleMode, type PlacementStopLossRule } from "../../lib/placements-api";

export interface PlacementRuleDrawerProps {
  opened: boolean;
  onClose: () => void;
  initialRule: PlacementStopLossRule | null;
  onSaved: () => void;
}

const MODE_DATA: Array<{ value: PlacementRuleMode; label: string }> = [
  { value: "dry_run", label: "Dry Run (Observe & Alert Only)" },
  { value: "semi_auto", label: "Semi-Auto (Strong Alert + Feishu Proposal)" },
  { value: "auto", label: "Auto (Execute Platform API Blacklist)" },
];

const PLATFORM_DATA: Array<{ value: PlacementStopLossRule["platform"]; label: string }> = [
  { value: "", label: "None (Manual Copy-to-Exclude)" },
  { value: "oddbytes", label: "OddBytes (REST API v1)" },
  { value: "trillion", label: "Trillion Direct (bl_subid)" },
  { value: "taboola", label: "Taboola (Backstage)" },
  { value: "outbrain", label: "Outbrain (Amplify)" },
  { value: "meta", label: "Meta Ads" },
  { value: "custom", label: "Custom Webhook" },
];

interface RuleDraft {
  campaignId: string;
  enabled: boolean;
  mode: PlacementRuleMode;
  platform: PlacementStopLossRule["platform"];
  l1MinClicks: number;
  l1MaxAvgDwellSec: number;
  l1MinInteractivePct: number;
  l2MinClicks: number;
  l2MinScrollPct: number;
  l3PayoutMultiplier: number;
  l3DefaultPayout: number;
}

const DEFAULT_DRAFT: RuleDraft = {
  campaignId: "*",
  enabled: true,
  mode: "dry_run",
  platform: "",
  l1MinClicks: 60,
  l1MaxAvgDwellSec: 3,
  l1MinInteractivePct: 15,
  l2MinClicks: 120,
  l2MinScrollPct: 20,
  l3PayoutMultiplier: 1.5,
  l3DefaultPayout: 30,
};

function numOr(v: string | number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toDraft(rule: PlacementStopLossRule | null): RuleDraft {
  if (!rule) return { ...DEFAULT_DRAFT };
  return {
    campaignId: rule.campaignId || "*",
    enabled: rule.enabled,
    mode: rule.mode,
    platform: rule.platform,
    l1MinClicks: rule.l1MinClicks,
    l1MaxAvgDwellSec: Math.round(rule.l1MaxAvgDwellMs / 1000),
    l1MinInteractivePct: Math.round(rule.l1MinInteractiveRate * 100),
    l2MinClicks: rule.l2MinClicks,
    l2MinScrollPct: Math.round(rule.l2MinScrollRate * 100),
    l3PayoutMultiplier: rule.l3PayoutMultiplier,
    l3DefaultPayout: rule.l3DefaultPayout,
  };
}

function RuleThresholdFields({ draft, patch }: { draft: RuleDraft; patch: (next: Partial<RuleDraft>) => void }) {
  return (
    <>
      <Text fw={600} size="sm" mt="xs">
        L1 · Bot / Misclick Fuse
      </Text>
      <Group grow>
        <NumberInput
          label="Min Clicks"
          size="sm"
          min={5}
          value={draft.l1MinClicks}
          onChange={(v) => patch({ l1MinClicks: numOr(v, draft.l1MinClicks) })}
        />
        <NumberInput
          label="Min Active Dwell (s)"
          size="sm"
          min={0}
          value={draft.l1MaxAvgDwellSec}
          onChange={(v) => patch({ l1MaxAvgDwellSec: numOr(v, draft.l1MaxAvgDwellSec) })}
        />
      </Group>
      <NumberInput
        label="Min Interactive Rate (%)"
        size="sm"
        min={0}
        max={100}
        value={draft.l1MinInteractivePct}
        onChange={(v) => patch({ l1MinInteractivePct: numOr(v, draft.l1MinInteractivePct) })}
      />
      <Text fw={600} size="sm" mt="xs">
        L2 · Low-Intent Filter
      </Text>
      <Group grow>
        <NumberInput
          label="Min Clicks"
          size="sm"
          min={10}
          value={draft.l2MinClicks}
          onChange={(v) => patch({ l2MinClicks: numOr(v, draft.l2MinClicks) })}
        />
        <NumberInput
          label="Min Scroll #1 Reach (%)"
          size="sm"
          min={0}
          max={100}
          value={draft.l2MinScrollPct}
          onChange={(v) => patch({ l2MinScrollPct: numOr(v, draft.l2MinScrollPct) })}
        />
      </Group>
      <Text fw={600} size="sm" mt="xs">
        L3 · ROI Floor (0 Conversions)
      </Text>
      <Group grow>
        <NumberInput
          label="Spend / Payout Multiplier"
          size="sm"
          step={0.1}
          min={0.1}
          value={draft.l3PayoutMultiplier}
          onChange={(v) => patch({ l3PayoutMultiplier: numOr(v, draft.l3PayoutMultiplier) })}
        />
        <NumberInput
          label="Fallback Payout ($)"
          size="sm"
          min={0}
          value={draft.l3DefaultPayout}
          onChange={(v) => patch({ l3DefaultPayout: numOr(v, draft.l3DefaultPayout) })}
        />
      </Group>
    </>
  );
}

function buildRulePayload(draft: RuleDraft, initialRule: PlacementStopLossRule | null) {
  return {
    enabled: draft.enabled,
    mode: draft.mode,
    l1MinClicks: draft.l1MinClicks,
    l1MaxAvgDwellMs: draft.l1MaxAvgDwellSec * 1000,
    l1MinInteractiveRate: draft.l1MinInteractivePct / 100,
    l1RequireZeroLpCtr: initialRule?.l1RequireZeroLpCtr ?? true,
    l2MinClicks: draft.l2MinClicks,
    l2MinScrollRate: draft.l2MinScrollPct / 100,
    l2LpCtrRatioBelowAvg: initialRule?.l2LpCtrRatioBelowAvg ?? 0.5,
    l2Action: initialRule?.l2Action ?? "blacklist",
    l3PayoutMultiplier: draft.l3PayoutMultiplier,
    l3DefaultPayout: draft.l3DefaultPayout,
    cooldownMs: initialRule?.cooldownMs ?? 21_600_000,
    platform: draft.platform,
  };
}

function PlacementRuleForm({
  initialRule,
  onClose,
  onSaved,
}: {
  initialRule: PlacementStopLossRule | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<RuleDraft>(() => toDraft(initialRule));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const patch = (next: Partial<RuleDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  const handleSave = async () => {
    setSaving(true);
    setErr("");
    try {
      await savePlacementRule(draft.campaignId.trim() || "*", buildRulePayload(draft, initialRule));
      onSaved();
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack gap="sm">
      <TextInput
        label="Campaign ID (use '*' for global rule)"
        size="sm"
        value={draft.campaignId}
        onChange={(e) => patch({ campaignId: e.currentTarget.value })}
      />
      <Switch
        label="Rule Enabled"
        checked={draft.enabled}
        onChange={(e) => patch({ enabled: e.currentTarget.checked })}
      />
      <Select
        label="Execution Mode"
        size="sm"
        data={MODE_DATA}
        value={draft.mode}
        onChange={(v) => patch({ mode: (v as PlacementRuleMode) || "semi_auto" })}
      />
      <Select
        label="Ad Platform (for Auto mode)"
        size="sm"
        data={PLATFORM_DATA}
        value={draft.platform}
        onChange={(v) => patch({ platform: (v as PlacementStopLossRule["platform"]) ?? "" })}
      />
      <RuleThresholdFields draft={draft} patch={patch} />
      {err && (
        <Text c="red" size="sm">
          {err}
        </Text>
      )}
      <Group justify="flex-end" mt="md">
        <Button variant="default" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" loading={saving} onClick={handleSave}>
          Save Rule
        </Button>
      </Group>
    </Stack>
  );
}

export function PlacementRuleDrawer({ opened, onClose, initialRule, onSaved }: PlacementRuleDrawerProps) {
  const formKey = `${initialRule?.campaignId ?? "default"}:${opened ? "open" : "closed"}`;
  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="md" title="Stop-Loss Rule Configuration">
      {opened && <PlacementRuleForm key={formKey} initialRule={initialRule} onClose={onClose} onSaved={onSaved} />}
    </Drawer>
  );
}
