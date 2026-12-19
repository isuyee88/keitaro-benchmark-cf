/**
 * @module web/src/pages/integrations/IntegrationsFilterBar
 * Compact category filter pills (All / Conversions API / Other) and live enabled CAPI summary badge.
 */
import { UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";

export type IntegrationCardFilter = "all" | "capi" | "static";

export interface IntegrationsFilterBarProps {
  filter: IntegrationCardFilter;
  totalCount: number;
  capiCount: number;
  staticCount: number;
  enabledCount: number;
  onFilterChange: (next: IntegrationCardFilter) => void;
}

export default function IntegrationsFilterBar({
  filter,
  totalCount,
  capiCount,
  staticCount,
  enabledCount,
  onFilterChange,
}: IntegrationsFilterBarProps) {
  const { t } = useTranslation();

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2" data-testid="integrations-filter-bar">
      <div
        className="tc-seg"
        role="group"
        aria-label={t("integrations.filter.aria", { defaultValue: "Filter integrations" })}
      >
        <UnstyledButton
          type="button"
          aria-pressed={filter === "all"}
          data-testid="integrations-filter-all"
          onClick={() => onFilterChange("all")}
        >
          {t("integrations.filter.all", { defaultValue: "All" })} <span className="tabular-nums">({totalCount})</span>
        </UnstyledButton>
        <UnstyledButton
          type="button"
          aria-pressed={filter === "capi"}
          data-testid="integrations-filter-capi"
          onClick={() => onFilterChange("capi")}
        >
          {t("integrations.filter.capi", { defaultValue: "Conversions API" })}{" "}
          <span className="tabular-nums">({capiCount})</span>
        </UnstyledButton>
        <UnstyledButton
          type="button"
          aria-pressed={filter === "static"}
          data-testid="integrations-filter-static"
          onClick={() => onFilterChange("static")}
        >
          {t("integrations.filter.other", { defaultValue: "Other" })}{" "}
          <span className="tabular-nums">({staticCount})</span>
        </UnstyledButton>
      </div>
      <span className="text-xs tabular-nums text-[var(--tc-text-muted)]" data-testid="integrations-enabled-summary">
        {t("integrations.filter.capiEnabledCount", {
          enabled: enabledCount,
          total: capiCount,
          defaultValue: `${enabledCount} / ${capiCount} CAPI enabled`,
        })}
      </span>
    </div>
  );
}
