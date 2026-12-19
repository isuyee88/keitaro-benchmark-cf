/**
 * @module web/src/components/LandingRoutingPanel
 * 着陆页内置「Flow 条件分流 + A/B Test 变体池」编辑面板，复用 FlowFiltersEditor 与 --tc-* 设计令牌。
 */
import { useId, useState } from "react";
import { Button, Checkbox, Group, NativeSelect, NumberInput, Textarea, TextInput } from "@mantine/core";
import ConfirmDialog from "./ConfirmDialog";
import StackedSelect from "./StackedSelect";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import FlowFiltersEditor from "./FlowFiltersEditor";
import { LANDING_VARIANT_TYPES, type LandingRoutingRule, type LandingVariant } from "../../../shared/landing-routing";
import VariantBody from "./LandingVariantBody";
import { parseLandingRoutingResult } from "../lib/entity-editor-json";

function emptyVariant(index: number, t: TFunction): LandingVariant {
  const name =
    index === 0
      ? t("landingRouting.variantA")
      : index === 1
        ? t("landingRouting.variantB")
        : t("landingRouting.variantN", { n: index + 1 });
  return {
    id: `v-${Date.now()}-${index}`,
    name,
    weight: 50,
    type: "local",
    html: "",
    url: null,
    redirect_type: "302",
    action_type: null,
    action_payload: null,
  };
}

function emptyRule(index: number, t: TFunction): LandingRoutingRule {
  return {
    id: `rule-${Date.now()}-${index}`,
    name: t("landingRouting.ruleName", { n: index + 1 }),
    enabled: true,
    filters: "",
    variants: [emptyVariant(0, t), emptyVariant(1, t)],
  };
}

function VariantOfferOverrideBar({
  variant,
  offerOptions,
  onChange,
}: {
  variant: LandingVariant;
  offerOptions: Array<{ value: string; label: string }>;
  onChange: (next: LandingVariant) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <StackedSelect
        size="xs"
        style={{ width: 220 }}
        placeholder="跟随 Campaign 默认 Offer"
        data={[
          { value: "", label: "跟随 Campaign 默认" },
          { value: "__none__", label: "无 Offer (禁用)" },
          ...offerOptions,
        ]}
        value={variant.offer_id ?? ""}
        onChange={(val) => onChange({ ...variant, offer_id: val || null })}
      />
      <Checkbox
        size="xs"
        label="Hide Referer"
        checked={Boolean(variant.hide_referer)}
        onChange={(e) => onChange({ ...variant, hide_referer: e.currentTarget.checked })}
      />
    </div>
  );
}

function VariantCard({
  variant,
  canRemove,
  offerOptions,
  onChange,
  onRemove,
}: {
  variant: LandingVariant;
  canRemove: boolean;
  offerOptions: Array<{ value: string; label: string }>;
  onChange: (next: LandingVariant) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3">
      <Group gap="xs" wrap="wrap">
        <TextInput
          size="xs"
          w={160}
          placeholder={t("landingRouting.variantNamePlaceholder")}
          value={variant.name}
          onChange={(e) => onChange({ ...variant, name: e.currentTarget.value })}
        />
        <Group gap={6} wrap="nowrap">
          <span className="text-xs text-[var(--tc-muted)]">{t("landingRouting.weight")}</span>
          <NumberInput
            size="xs"
            w={84}
            min={0}
            max={10000}
            hideControls
            value={variant.weight}
            onChange={(val) => onChange({ ...variant, weight: Math.max(0, Number(val) || 0) })}
          />
        </Group>
        <NativeSelect
          size="xs"
          w={120}
          data={LANDING_VARIANT_TYPES.map((type) => ({
            value: type,
            label: t(`landingRouting.variantType.${type}`, { defaultValue: type }),
          }))}
          value={variant.type}
          onChange={(e) => {
            const nextType = e.currentTarget.value as LandingVariant["type"];
            onChange({
              ...variant,
              type: nextType,
              action_type: nextType === "action" ? (variant.action_type ?? "show_404") : null,
            });
          }}
        />
        {canRemove && (
          <Button variant="subtle" color="red" size="xs" ml="auto" onClick={onRemove}>
            {t("common.remove")}
          </Button>
        )}
      </Group>
      <VariantOfferOverrideBar variant={variant} offerOptions={offerOptions} onChange={onChange} />
      <VariantBody variant={variant} onChange={onChange} />
    </div>
  );
}

function RuleItem({
  rule,
  open,
  offerOptions,
  onToggle,
  onUpdate,
  onDelete,
}: {
  rule: LandingRoutingRule;
  open: boolean;
  offerOptions: Array<{ value: string; label: string }>;
  onToggle: () => void;
  onUpdate: (patch: Partial<LandingRoutingRule>) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const totalWeight = rule.variants.reduce((s, v) => s + Math.max(0, v.weight), 0);
  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-bg)] p-3">
      <Group gap="xs" wrap="wrap">
        <Checkbox
          size="xs"
          checked={rule.enabled}
          aria-label={t("landingRouting.enableRuleAria")}
          onChange={(e) => onUpdate({ enabled: e.currentTarget.checked })}
        />
        <TextInput size="xs" w={200} value={rule.name} onChange={(e) => onUpdate({ name: e.currentTarget.value })} />
        <span className="text-xs text-[var(--tc-muted)]">
          {t("landingRouting.variantsSummary", { count: rule.variants.length, weight: totalWeight })}
        </span>
        <Group gap="xs" ml="auto">
          <Button variant="default" size="xs" onClick={onToggle}>
            {open ? t("landingRouting.collapse") : t("landingRouting.expand")}
          </Button>
          <Button variant="subtle" color="red" size="xs" onClick={onDelete}>
            {t("common.delete")}
          </Button>
        </Group>
      </Group>

      {open && (
        <div className="mt-3 space-y-4 border-t border-[var(--tc-border)] pt-3">
          <div>
            <h4 className="mb-2 text-xs font-medium text-[var(--tc-text)]">{t("landingRouting.step1")}</h4>
            <FlowFiltersEditor value={rule.filters} active onChange={(filters) => onUpdate({ filters })} />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-medium text-[var(--tc-text)]">{t("landingRouting.step2")}</h4>
              <Button
                variant="default"
                size="xs"
                onClick={() => onUpdate({ variants: [...rule.variants, emptyVariant(rule.variants.length, t)] })}
              >
                {t("landingRouting.addVariant")}
              </Button>
            </div>
            <div className="space-y-2">
              {rule.variants.map((variant, vIdx) => (
                <VariantCard
                  key={variant.id}
                  variant={variant}
                  canRemove={rule.variants.length > 1}
                  offerOptions={offerOptions}
                  onChange={(nextVar) =>
                    onUpdate({ variants: rule.variants.map((item, idx) => (idx === vIdx ? nextVar : item)) })
                  }
                  onRemove={() => onUpdate({ variants: rule.variants.filter((_, idx) => idx !== vIdx) })}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** #1540/F-FORM-03：非法存量 routing_rules 不静默回退为「无规则」，保留原文并显式修复。 */
function LandingRoutingRepair({ value, onChange }: { value: string; onChange: (nextJson: string | null) => void }) {
  const { t } = useTranslation();
  const repairErrorId = useId();
  return (
    <div className="space-y-2" data-testid="landing-routing-repair">
      <p id={repairErrorId} role="alert" className="text-sm text-[var(--tc-danger)]">
        {t("landingRouting.repair")}
      </p>
      <Textarea
        aria-label={t("landingRouting.repairAria")}
        aria-invalid
        aria-describedby={repairErrorId}
        autosize
        minRows={5}
        styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value === "" ? null : e.currentTarget.value)}
      />
    </div>
  );
}

function DeleteRuleConfirm({
  ruleName,
  open,
  onConfirm,
  onCancel,
}: {
  ruleName: string;
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={open}
      title={t("landingRouting.deleteConfirmTitle", { defaultValue: "Delete routing rule" })}
      message={t("landingRouting.deleteConfirmMessage", {
        name: ruleName,
        defaultValue: `Delete routing rule "${ruleName}"?`,
      })}
      confirmLabel={t("common.delete", { defaultValue: "Delete" })}
      tone="danger"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

function LandingRoutingHeader({ canAdd, onAdd }: { canAdd: boolean; onAdd: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tc-border)] pb-3">
      <div>
        <h3 className="text-sm font-medium text-[var(--tc-text)]">{t("landingRouting.title")}</h3>
        <p className="text-xs text-[var(--tc-muted)]">{t("landingRouting.description")}</p>
      </div>
      <Button size="xs" data-testid="landing-add-routing-rule" hidden={!canAdd} onClick={onAdd}>
        {t("landingRouting.addRule")}
      </Button>
    </div>
  );
}

/** 着陆页 Flow 条件分流与 A/B Test 变体池编辑器。 */
export default function LandingRoutingPanel({
  value,
  onChange,
}: {
  value: string;
  onChange: (nextJson: string | null) => void;
}) {
  const { t } = useTranslation();
  const offersQ = useQuery({
    queryKey: ["admin-offers-routing-options"],
    queryFn: () =>
      apiFetch<{ items?: Array<{ id: number | string; name?: string | null }> }>("/api/admin/offers?limit=500"),
  });
  const offerOptions = (offersQ.data?.items ?? []).map((o) => ({
    value: String(o.id),
    label: `#${o.id} ${o.name ?? "Unnamed"}`,
  }));
  const parsed = parseLandingRoutingResult(value);
  const [rules, setRules] = useState<LandingRoutingRule[]>(() => (parsed.ok ? parsed.rules : []));
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(() =>
    parsed.ok ? (parsed.rules[0]?.id ?? null) : null,
  );
  const [pendingDeleteIndex, setPendingDeleteIndex] = useState<number | null>(null);
  // 渲染期重置（React 官方推荐，替代 effect 内 setState）：修复/回滚外部 value 时同步本地规则。
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    const next = parseLandingRoutingResult(value);
    setRules(next.ok ? next.rules : []);
  }
  const commit = (next: LandingRoutingRule[]) => {
    setRules(next);
    onChange(next.length ? JSON.stringify(next) : null);
  };
  return (
    <section
      data-testid="landing-routing-panel"
      className="space-y-4 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
    >
      <LandingRoutingHeader
        canAdd={parsed.ok}
        onAdd={() => {
          const added = emptyRule(rules.length, t);
          commit([...rules, added]);
          setExpandedRuleId(added.id);
        }}
      />
      {!parsed.ok ? (
        <LandingRoutingRepair value={value} onChange={onChange} />
      ) : rules.length === 0 ? (
        <p className="rounded border border-dashed border-[var(--tc-border)] px-4 py-6 text-center text-xs text-[var(--tc-muted)]">
          {t("landingRouting.empty")}
        </p>
      ) : (
        <div className="space-y-3">
          {rules.map((rule, rIdx) => (
            <RuleItem
              key={rule.id}
              rule={rule}
              open={expandedRuleId === rule.id}
              offerOptions={offerOptions}
              onToggle={() => setExpandedRuleId(expandedRuleId === rule.id ? null : rule.id)}
              onUpdate={(patch) => commit(rules.map((r, i) => (i === rIdx ? { ...r, ...patch } : r)))}
              onDelete={() => setPendingDeleteIndex(rIdx)}
            />
          ))}
        </div>
      )}
      <DeleteRuleConfirm
        open={pendingDeleteIndex !== null}
        ruleName={pendingDeleteIndex !== null ? (rules[pendingDeleteIndex]?.name ?? "") : ""}
        onConfirm={() => {
          if (pendingDeleteIndex === null) return;
          commit(rules.filter((_, i) => i !== pendingDeleteIndex));
          setPendingDeleteIndex(null);
        }}
        onCancel={() => setPendingDeleteIndex(null)}
      />
    </section>
  );
}
