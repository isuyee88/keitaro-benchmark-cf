import { useId } from "react";
import {
  Badge,
  Button,
  Group,
  NativeSelect,
  NumberInput,
  Paper,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { useTranslation } from "react-i18next";
import FlowFiltersEditor from "./FlowFiltersEditor";
import {
  MIDDLEWARE_VARIANT_MODES,
  type MiddlewareRoutingRule,
  type MiddlewareVariant,
  type MiddlewareVariantMode,
} from "../../../shared/middleware-routing";
import { FLOW_ACTION_TYPES } from "../../../shared/flow-schema";

function makeVariant(index: number): MiddlewareVariant {
  return {
    id: `mv-${Date.now()}-${index}`,
    name: index === 0 ? "Variant A" : index === 1 ? "Variant B" : `Variant ${index + 1}`,
    weight: 50,
    mode: index === 0 ? "landing_page" : "redirect_302",
    landingId: null,
    html: null,
    actionType: null,
    actionPayload: null,
  };
}

function makeRule(index: number): MiddlewareRoutingRule {
  return {
    id: `mr-${Date.now()}-${index}`,
    name: `Rule #${index + 1}`,
    enabled: true,
    filters: "",
    variants: [makeVariant(0), makeVariant(1)],
  };
}

function VariantExtraFields({
  variant,
  onChange,
}: {
  variant: MiddlewareVariant;
  onChange: (next: MiddlewareVariant) => void;
}) {
  const { t } = useTranslation();
  if (variant.mode === "landing_page") {
    return (
      <Stack gap="xs">
        <TextInput
          size="sm"
          label={t("middlewareRouting.landingId", {
            defaultValue: "Landing ID (optional, uses modular Pages template or D1 HTML)",
          })}
          placeholder="e.g. 12"
          value={variant.landingId ?? ""}
          onChange={(e) => onChange({ ...variant, landingId: e.currentTarget.value.trim() || null })}
        />
        <Textarea
          size="sm"
          minRows={3}
          autosize
          classNames={{ input: "font-mono text-xs" }}
          label={t("middlewareRouting.inlineHtml", {
            defaultValue: "Inline intermediate HTML (optional, overrides Landing ID; supports {target})",
          })}
          placeholder="<!doctype html><html><body><a href='{target}'>Continue</a></body></html>"
          value={variant.html ?? ""}
          onChange={(e) => onChange({ ...variant, html: e.currentTarget.value || null })}
        />
      </Stack>
    );
  }
  if (variant.mode === "action") {
    return (
      <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
        <NativeSelect
          size="sm"
          aria-label={t("middlewareRouting.actionType", { defaultValue: "Action type" })}
          value={variant.actionType ?? "show_html"}
          data={FLOW_ACTION_TYPES.map((a) => ({ value: a, label: a }))}
          onChange={(e) =>
            onChange({ ...variant, actionType: e.currentTarget.value as MiddlewareVariant["actionType"] })
          }
        />
        <TextInput
          size="sm"
          placeholder={t("middlewareRouting.actionPayload", { defaultValue: "Action payload / HTML / URL ({target})" })}
          value={variant.actionPayload ?? ""}
          onChange={(e) => onChange({ ...variant, actionPayload: e.currentTarget.value || null })}
        />
      </div>
    );
  }
  return null;
}

function VariantEditor({
  variant,
  onChange,
  onRemove,
  canRemove,
}: {
  variant: MiddlewareVariant;
  onChange: (next: MiddlewareVariant) => void;
  onRemove: () => void;
  canRemove: boolean;
}) {
  const { t } = useTranslation();
  const modeOptions = MIDDLEWARE_VARIANT_MODES.map((m) => ({
    value: m,
    label:
      m === "hosted_jump"
        ? t("middlewareRouting.modeHostedJump", { defaultValue: "Hosted Jump (Meta/JS)" })
        : m === "redirect_302"
          ? t("middlewareRouting.mode302", { defaultValue: "302 Direct Redirect" })
          : m === "landing_page"
            ? t("middlewareRouting.modeLanding", { defaultValue: "Landing Page" })
            : t("middlewareRouting.modeAction", { defaultValue: "Action Payload" }),
  }));

  return (
    <Paper withBorder p="sm" radius="sm" className="bg-[var(--tc-bg)]">
      <Stack gap="xs">
        <Group justify="space-between" wrap="wrap" gap="xs">
          <div className="grid flex-1 gap-2 sm:grid-cols-[1fr_110px_170px]">
            <TextInput
              size="sm"
              aria-label={t("middlewareRouting.variantName", { defaultValue: "Variant name" })}
              placeholder={t("middlewareRouting.variantName", { defaultValue: "Variant name" })}
              value={variant.name}
              onChange={(e) => onChange({ ...variant, name: e.currentTarget.value })}
            />
            <NumberInput
              size="sm"
              aria-label={t("middlewareRouting.weight", { defaultValue: "Weight" })}
              min={0}
              max={10000}
              value={variant.weight}
              onChange={(val) => onChange({ ...variant, weight: Number(val) || 0 })}
            />
            <NativeSelect
              size="sm"
              aria-label={t("middlewareRouting.mode", { defaultValue: "Middleware mode" })}
              value={variant.mode}
              data={modeOptions}
              onChange={(e) => onChange({ ...variant, mode: e.currentTarget.value as MiddlewareVariantMode })}
            />
          </div>
          {canRemove && (
            <Button type="button" size="sm" variant="subtle" color="red" onClick={onRemove}>
              {t("common.remove", { defaultValue: "Remove" })}
            </Button>
          )}
        </Group>
        <VariantExtraFields variant={variant} onChange={onChange} />
      </Stack>
    </Paper>
  );
}

function RoutingRuleHeader({
  rule,
  totalWeight,
  onUpdate,
  onRemove,
}: {
  rule: MiddlewareRoutingRule;
  totalWeight: number;
  onUpdate: (next: MiddlewareRoutingRule) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Group justify="space-between" wrap="wrap" gap="xs">
      <Group gap="xs" className="flex-1">
        <Switch
          size="sm"
          checked={rule.enabled}
          aria-label={t("middlewareRouting.enableRule", { defaultValue: "Enable rule" })}
          onChange={(e) => onUpdate({ ...rule, enabled: e.currentTarget.checked })}
        />
        <TextInput
          size="sm"
          className="min-w-[180px] flex-1"
          value={rule.name}
          aria-label={t("middlewareRouting.ruleName", { defaultValue: "Rule name" })}
          onChange={(e) => onUpdate({ ...rule, name: e.currentTarget.value })}
        />
        <Badge size="sm" variant="light" color={totalWeight === 100 ? "teal" : "blue"}>
          {t("middlewareRouting.totalWeight", { defaultValue: "Total weight: {{w}}", w: totalWeight })}
        </Badge>
      </Group>
      <Button type="button" size="sm" variant="subtle" color="red" onClick={onRemove}>
        {t("common.delete", { defaultValue: "Delete" })}
      </Button>
    </Group>
  );
}

function RoutingRuleCard({
  rule,
  rIdx,
  onUpdate,
  onRemove,
}: {
  rule: MiddlewareRoutingRule;
  rIdx: number;
  onUpdate: (next: MiddlewareRoutingRule) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const totalWeight = rule.variants.reduce((sum, v) => sum + (Number(v.weight) || 0), 0);

  return (
    <Paper withBorder p="sm" radius="sm" data-testid={`middleware-rule-${rIdx}`}>
      <Stack gap="sm">
        <RoutingRuleHeader rule={rule} totalWeight={totalWeight} onUpdate={onUpdate} onRemove={onRemove} />

        <div>
          <Text size="xs" fw={500} mb={4}>
            {t("middlewareRouting.filtersLabel", { defaultValue: "Traffic Filter Conditions (Flow Filters)" })}
          </Text>
          <FlowFiltersEditor
            active={rule.enabled}
            value={rule.filters ?? ""}
            onChange={(nextFilters) => onUpdate({ ...rule, filters: nextFilters })}
          />
        </div>

        <Stack gap="xs">
          <Group justify="space-between">
            <Text size="xs" fw={500}>
              {t("middlewareRouting.variantsLabel", { defaultValue: "A/B Middleware Variants" })}
            </Text>
            <Button
              type="button"
              size="sm"
              variant="light"
              onClick={() => onUpdate({ ...rule, variants: [...rule.variants, makeVariant(rule.variants.length)] })}
            >
              {t("middlewareRouting.addVariant", { defaultValue: "+ Add Variant" })}
            </Button>
          </Group>
          {rule.variants.map((variant, vIdx) => (
            <VariantEditor
              key={variant.id}
              variant={variant}
              canRemove={rule.variants.length > 1}
              onChange={(nextVar) => {
                const nextVars = [...rule.variants];
                nextVars[vIdx] = nextVar;
                onUpdate({ ...rule, variants: nextVars });
              }}
              onRemove={() => onUpdate({ ...rule, variants: rule.variants.filter((_, i) => i !== vIdx) })}
            />
          ))}
        </Stack>
      </Stack>
    </Paper>
  );
}

export default function MiddlewareRoutingPanel({
  value,
  onChange,
}: {
  value: MiddlewareRoutingRule[];
  onChange: (next: MiddlewareRoutingRule[]) => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const rules = Array.isArray(value) ? value : [];

  return (
    <Paper withBorder p="md" radius="md" className="bg-[var(--tc-surface)]" aria-labelledby={headingId}>
      <Stack gap="md">
        <Group justify="space-between" wrap="wrap">
          <div>
            <Text id={headingId} fw={600} size="sm">
              {t("middlewareRouting.title", { defaultValue: "Middleware Conditional A/B Routing (/lp-go)" })}
            </Text>
            <Text size="xs" c="dimmed">
              {t("middlewareRouting.subtitle", {
                defaultValue:
                  "Evaluate Flow conditions on /lp-go and deterministically split traffic between Landing Pages, 302 redirects, or Actions.",
              })}
            </Text>
          </div>
          <Button
            type="button"
            size="sm"
            variant="default"
            data-testid="middleware-routing-add-rule"
            onClick={() => onChange([...rules, makeRule(rules.length)])}
          >
            {t("middlewareRouting.addRule", { defaultValue: "+ Add Routing Rule" })}
          </Button>
        </Group>

        {rules.length === 0 && (
          <Text size="xs" c="dimmed">
            {t("middlewareRouting.empty", {
              defaultValue:
                "No conditional rules configured. All /lp-go requests will use the default hosted jump page.",
            })}
          </Text>
        )}

        {rules.map((rule, rIdx) => (
          <RoutingRuleCard
            key={rule.id}
            rule={rule}
            rIdx={rIdx}
            onUpdate={(next) => {
              const copy = [...rules];
              copy[rIdx] = next;
              onChange(copy);
            }}
            onRemove={() => onChange(rules.filter((_, i) => i !== rIdx))}
          />
        ))}
      </Stack>
    </Paper>
  );
}
