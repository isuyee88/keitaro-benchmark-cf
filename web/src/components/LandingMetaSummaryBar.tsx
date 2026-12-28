/**
 * @module web/src/components/LandingMetaSummaryBar
 * Collapsible top summary bar for LandingEditorWorkspace showing name, alias, gate, and rule badges.
 */
import { Badge, Button } from "@mantine/core";
import { useTranslation } from "react-i18next";

function extractMetaSummary(form: Record<string, unknown>, fallbackName: string) {
  return {
    nameText: String(form.name ?? "").trim() || fallbackName,
    typeText: String(form.type ?? "local"),
    stateText: String(form.state ?? "active"),
    campaignId: String(form.campaign_id ?? "").trim(),
    aliasText: String(form.alias ?? "").trim(),
    gateActive: Number(form.gate_enabled ?? 0) === 1 && String(form.gate_mode ?? "off") !== "off",
  };
}

function LandingMetaCollapsedBadges({
  form,
  routingRuleCount,
}: {
  form: Record<string, unknown>;
  routingRuleCount: number;
}) {
  const { t } = useTranslation();
  const { nameText, typeText, stateText, campaignId, aliasText, gateActive } = extractMetaSummary(
    form,
    t("landingWorkspace.unnamed", "未命名"),
  );

  return (
    <>
      <span className="text-[var(--tc-muted)]">·</span>
      <span className="truncate font-medium text-[var(--tc-text)]">{nameText}</span>
      {aliasText && (
        <>
          <span className="text-[var(--tc-muted)]">·</span>
          <code className="font-mono text-xs text-[var(--tc-muted)]">/lp/{aliasText}</code>
        </>
      )}
      {campaignId && (
        <>
          <span className="text-[var(--tc-muted)]">·</span>
          <span className="text-xs text-[var(--tc-muted)]">Camp #{campaignId}</span>
        </>
      )}
      <Badge size="xs" variant="light">
        {typeText}
      </Badge>
      <Badge size="xs" variant="light" color={stateText === "active" ? "teal" : "gray"}>
        {stateText === "active" ? "Active" : stateText}
      </Badge>
      {gateActive && (
        <Badge size="xs" variant="light" color="orange" data-testid="landing-meta-gate-badge">
          {t("landingWorkspace.gateActiveBadge", "门禁已开")}
        </Badge>
      )}
      {routingRuleCount > 0 && (
        <Badge size="xs" variant="light" color="blue">
          {t("landingWorkspace.rulesBadge", "Rules: {{count}}", { count: routingRuleCount })}
        </Badge>
      )}
    </>
  );
}

export default function LandingMetaSummaryBar({
  isNew,
  id,
  form,
  metaCollapsed,
  routingRuleCount,
  onToggle,
}: {
  isNew: boolean;
  id?: string;
  form: Record<string, unknown>;
  metaCollapsed: boolean;
  routingRuleCount: number;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const titleText = isNew ? t("landingWorkspace.newLanding", "新建 Landing") : `Landing #${id ?? ""}`;

  return (
    <div data-testid="landing-meta-header" className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <Button type="button" size="xs" variant="subtle" data-testid="landing-meta-toggle-btn" onClick={onToggle}>
          {metaCollapsed
            ? t("landingWorkspace.expandSettings", "▾ 展开基础配置与规则")
            : t("landingWorkspace.collapseSettings", "▴ 收起基础配置与规则")}
        </Button>
        <span className="font-medium text-[var(--tc-text)]">{titleText}</span>
        {metaCollapsed && <LandingMetaCollapsedBadges form={form} routingRuleCount={routingRuleCount} />}
      </div>
    </div>
  );
}
