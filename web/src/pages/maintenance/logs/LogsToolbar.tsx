/**
 * @module web/src/pages/maintenance/logs/LogsToolbar
 * Mantine v9 search/filter/action toolbar for Maintenance → Logs.
 */
import { Button, NativeSelect, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";

import type { LogsUrlState } from "../../../lib/maintenance-url";
import { KNOWN_POSTBACK_ACTIONS, type Tab } from "./types";

interface SystemFiltersProps {
  category: string;
  action: string;
  level: string;
  availableCategories: string[];
  onUpdateUrl: (patch: Partial<LogsUrlState>, options?: { replace?: boolean }) => void;
}

function SystemFilters({ category, action, level, availableCategories, onUpdateUrl }: SystemFiltersProps) {
  const { t } = useTranslation();

  return (
    <>
      <NativeSelect
        aria-label={t("maintenance.logs.categoryAria", { defaultValue: "Log category" })}
        className="w-full sm:w-[160px]"
        size="sm"
        data-testid="logs-category"
        value={category}
        onChange={(e) => {
          const nextCategory = e.target.value;
          const nextAction = nextCategory !== "" && nextCategory !== "postback" ? "" : action;
          onUpdateUrl({ category: nextCategory, action: nextAction }, { replace: true });
        }}
        data={[
          { value: "", label: t("maintenance.logs.allCategories", { defaultValue: "All categories" }) },
          ...availableCategories.map((c) => ({ value: c, label: c })),
        ]}
      />
      <NativeSelect
        aria-label={t("maintenance.logs.actionAria", { defaultValue: "Log action" })}
        className="w-full sm:w-[170px]"
        size="sm"
        data-testid="logs-action"
        value={action}
        onChange={(e) => onUpdateUrl({ action: e.target.value }, { replace: true })}
        data={[
          { value: "", label: t("maintenance.logs.allActions", { defaultValue: "All actions" }) },
          ...KNOWN_POSTBACK_ACTIONS.map((a) => ({ value: a, label: a })),
        ]}
      />
      <NativeSelect
        aria-label={t("maintenance.logs.levelAria", { defaultValue: "Log level" })}
        className="w-full sm:w-[130px]"
        size="sm"
        data-testid="logs-level"
        value={level}
        onChange={(e) => onUpdateUrl({ level: e.target.value as "" | "ok" | "error" }, { replace: true })}
        data={[
          { value: "", label: t("maintenance.logs.allLevels", { defaultValue: "All levels" }) },
          { value: "ok", label: t("maintenance.logs.levelOk", { defaultValue: "OK" }) },
          { value: "error", label: t("maintenance.logs.levelError", { defaultValue: "Error" }) },
        ]}
      />
    </>
  );
}

interface LogsToolbarProps {
  tab: Tab;
  search: string;
  category: string;
  action: string;
  level: string;
  availableCategories: string[];
  hasActiveQuery: boolean;
  canClean: boolean;
  cleanTitle: string;
  onUpdateUrl: (patch: Partial<LogsUrlState>, options?: { replace?: boolean }) => void;
  onReload: () => void;
  onOpenClean: () => void;
}

export function LogsToolbar({
  tab,
  search,
  category,
  action,
  level,
  availableCategories,
  hasActiveQuery,
  canClean,
  cleanTitle,
  onUpdateUrl,
  onReload,
  onOpenClean,
}: LogsToolbarProps) {
  const { t } = useTranslation();
  const activeFilterCount =
    (search.trim() ? 1 : 0) + (tab === "System" ? (category ? 1 : 0) + (action ? 1 : 0) + (level ? 1 : 0) : 0);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <TextInput
        aria-label={t("maintenance.logs.searchAria", { defaultValue: "Log search" })}
        className="w-full sm:w-[320px]"
        size="sm"
        placeholder={
          tab === "System"
            ? t("maintenance.logs.searchPlaceholderSystem", {
                defaultValue: "Search category, action, URL, subid, error, or metadata",
              })
            : t("maintenance.logs.searchPlaceholderOther", { defaultValue: "Search by ID" })
        }
        value={search}
        maxLength={64}
        onChange={(e) => onUpdateUrl({ q: e.target.value }, { replace: true })}
      />
      {tab === "System" && (
        <SystemFilters
          category={category}
          action={action}
          level={level}
          availableCategories={availableCategories}
          onUpdateUrl={onUpdateUrl}
        />
      )}
      {activeFilterCount > 0 && (
        <Button
          type="button"
          variant="subtle"
          size="sm"
          data-testid="logs-filters-clear"
          onClick={() => onUpdateUrl({ q: "", category: "", action: "", level: "" }, { replace: true })}
        >
          {t("maintenance.logs.clearFilters", { defaultValue: "Clear" })}{" "}
          <span className="tabular-nums">({activeFilterCount})</span>
        </Button>
      )}
      <Button variant="default" size="sm" className="ml-auto" onClick={onReload} disabled={!hasActiveQuery}>
        {t("maintenance.logs.reload", { defaultValue: "Reload" })}
      </Button>
      <Button color="red" variant="outline" size="sm" disabled={!canClean} title={cleanTitle} onClick={onOpenClean}>
        {t("maintenance.logs.clean", { defaultValue: "Clean log" })}
      </Button>
    </div>
  );
}
