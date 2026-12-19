/**
 * @module web/src/components/FlowFiltersEditor
 * Flow 流量过滤规则可视化编辑器，支持条件组逻辑关系与多行规则配置。
 */
import { useCallback, useContext, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ActionIcon, Button, MultiSelect, NativeSelect, Popover, SegmentedControl, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  FLOW_FILTER_CATALOG,
  flowFilterDefinition,
  parseFlowFilters,
  type FilterRelation,
  type FilterMatch,
  type FlowFilterRow,
  type LimitClicksWindow,
} from "../../../shared/flow-filters";
import { closedFilterOptionsFor, normalizeFilterValues } from "../lib/flow-filter-options";
import { filterRowEditorError } from "../lib/flow-filter-form";
import { fetchGeoProfiles, geoProfilesQueryKey } from "../lib/geo-profiles";
import { countryProfileInsertion } from "../../../shared/countries";
import type { FlowFilterDraftCount } from "../lib/flow-display";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";
import { FilterFavoritesPicker } from "./FavoritesBatchPicker";
import {
  flowFilterCatalogLabel,
  flowFilterGroupLabel,
  flowFilterOptionLabel,
  flowFilterUnavailableReason,
  type FlowFilterLabelResolver,
} from "../lib/flow-filter-labels";

type DraftRow = FlowFilterRow & { text: string };
const draftRow = (row: FlowFilterRow): DraftRow => ({ ...row, text: row.values.join(", ") });
const newRow = (type = "country"): DraftRow => {
  const definition = flowFilterDefinition(type);
  return draftRow({
    type,
    values: definition?.control === "boolean" ? ["true"] : [],
    mode: "IS",
    valueMode: "OR",
    match: definition?.defaultMatch ?? "exact",
    ...(type === "parameter" ? { parameter: "" } : {}),
    ...(type === "limit_clicks" ? { window: "rolling_24h" as const } : {}),
    ...(["date", "day_of_week", "time_of_day"].includes(type) ? { timezone: "UTC" } : {}),
  });
};
const groups = [...new Set(FLOW_FILTER_CATALOG.map((definition) => definition.group))];

function useFlowFilterLabel(): FlowFilterLabelResolver {
  const { t } = useTranslation();
  return useCallback<FlowFilterLabelResolver>((key, defaultValue, values) => t(key, defaultValue, values ?? {}), [t]);
}

/**
 * #1545：Mantine MultiSelect 的 dropdown 默认不进入 dialog-layer 栈，整页编辑器的 capture 级 Esc 会抢先
 * 关掉编辑器。这里用受控 dropdownOpened 把展开态注册为更高层：Esc 只收起下拉，再按 Esc 才轮到下层。
 */
function FilterValuesMultiSelect({
  number,
  label,
  data,
  value,
  disabled,
  onChange,
}: {
  number: number;
  label: string;
  data: { value: string; label: string }[];
  value: string[];
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const depth = useContext(DialogDepth);
  const tr = useFlowFilterLabel();
  useEscapeLayer(() => setOpen(false), open);
  return (
    <MultiSelect
      size="xs"
      searchable
      clearable
      disabled={disabled}
      aria-label={tr("flowFilters.valuesSelectAria", "Filter values select {{number}}", { number })}
      placeholder={tr("flowFilters.selectPlaceholder", "Select {{label}}…", { label })}
      data={data}
      value={value}
      dropdownOpened={open}
      onDropdownOpen={() => setOpen(true)}
      onDropdownClose={() => setOpen(false)}
      onChange={onChange}
      comboboxProps={{ zIndex: popupZIndex(depth) }}
    />
  );
}

function readDraft(value: string, tr: FlowFilterLabelResolver) {
  const parsed = parseFlowFilters(value, tr);
  return {
    source: value,
    rows: parsed.ok ? parsed.config.rows.map(draftRow) : [],
    mode: parsed.ok ? parsed.config.mode : ("AND" as FilterRelation),
    error: parsed.ok ? "" : parsed.issues.map((issue) => issue.message).join("; "),
  };
}

function FlowFilterRowEditor({
  row,
  index,
  geoProfiles,
  onUpdate,
  onReplaceRow,
  onRemove,
  setInsertionError,
}: {
  row: DraftRow;
  index: number;
  geoProfiles: Array<{ id: string; name: string; countries: string[] }>;
  onUpdate: (patch: Partial<DraftRow>) => void;
  onReplaceRow: (type: string) => void;
  onRemove: () => void;
  setInsertionError: (message: string) => void;
}) {
  const tr = useFlowFilterLabel();
  const number = index + 1;
  const definition = flowFilterDefinition(row.type);
  const unavailable = definition?.availability === "provider_required";
  const error = filterRowEditorError(row, tr);
  const textMatching = definition?.control === "text" || definition?.control === "parameter";
  const numericMatching = definition?.control === "number";
  return (
    <fieldset
      data-testid={`flow-filter-row-${number}`}
      className="space-y-2 rounded border border-[var(--tc-border)] p-3"
    >
      <legend className="px-1 text-xs">{tr("flowFilters.condition", "Condition {{number}}", { number })}</legend>
      <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <NativeSelect
          aria-label={tr("flowFilters.typeAria", "Filter type {{number}}", { number })}
          className="w-full min-w-0"
          value={row.type}
          disabled={unavailable}
          onChange={(event) => onReplaceRow(event.currentTarget.value)}
        >
          {!definition && (
            <option value={row.type}>
              {tr("flowFilters.unsupportedType", "{{type}} (unsupported)", { type: row.type })}
            </option>
          )}
          {groups.map((group) => (
            <optgroup key={group} label={flowFilterGroupLabel(group, tr)}>
              {FLOW_FILTER_CATALOG.filter((item) => item.group === group).map((item) => (
                <option
                  key={item.type}
                  value={item.type}
                  disabled={item.availability === "provider_required"}
                  title={flowFilterUnavailableReason(item, tr)}
                >
                  {flowFilterOptionLabel(item, tr)}
                </option>
              ))}
            </optgroup>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label={tr("flowFilters.modeAria", "Filter mode {{number}}", { number })}
          className="w-full sm:w-28"
          value={row.mode === "IS_NOT" ? "reject" : "accept"}
          disabled={unavailable}
          onChange={(event) => onUpdate({ mode: event.currentTarget.value === "reject" ? "IS_NOT" : "IS" })}
        >
          <option value="accept">{tr("flowFilters.modeIs", "IS")}</option>
          <option value="reject">{tr("flowFilters.modeIsNot", "IS NOT")}</option>
        </NativeSelect>
        <Button
          size="xs"
          variant="default"
          type="button"
          aria-label={tr("flowFilters.removeAria", "Remove filter {{number}}", { number })}
          onClick={onRemove}
        >
          {tr("flowFilters.remove", "Remove")}
        </Button>
      </div>
      {row.type === "parameter" && (
        <TextInput
          label={tr("flowFilters.parameterLabel", "Query parameter or canonical field name")}
          placeholder="utm_source, sub_id_1"
          size="xs"
          aria-label={tr("flowFilters.parameterAria", "Filter parameter {{number}}", { number })}
          value={row.parameter ?? ""}
          onChange={(event) => onUpdate({ parameter: event.currentTarget.value })}
        />
      )}
      <div
        className={`grid grid-cols-1 items-end gap-2 ${
          textMatching || numericMatching
            ? "sm:grid-cols-[minmax(0,1fr)_auto_auto]"
            : "sm:grid-cols-[minmax(0,1fr)_auto]"
        }`}
      >
        <div className="min-w-0 space-y-1 text-xs">
          <label htmlFor={`filter-values-${number}`} className="block">
            <span>{tr("flowFilters.valuesLabel", "Values")}</span>
          </label>
          {definition?.control === "boolean" && (
            <div className="mb-1">
              <SegmentedControl
                size="xs"
                disabled={unavailable}
                aria-label={tr("flowFilters.booleanQuickAria", "Filter boolean quick {{number}}", { number })}
                data={[
                  { label: "true", value: "true" },
                  { label: "false", value: "false" },
                  { label: tr("flowFilters.booleanCustom", "custom"), value: "custom" },
                ]}
                value={
                  row.values.length === 1 && (row.values[0] === "true" || row.values[0] === "false")
                    ? row.values[0]
                    : "custom"
                }
                onChange={(next) => {
                  if (next === "true" || next === "false") {
                    onUpdate({ text: next, values: [next] });
                  }
                }}
              />
            </div>
          )}
          {(() => {
            const closedOpts = closedFilterOptionsFor(row.type, row.values);
            if (!closedOpts) return null;
            return (
              <div className="mb-1">
                <FilterValuesMultiSelect
                  number={number}
                  label={definition ? flowFilterCatalogLabel(definition, tr) : row.type}
                  data={closedOpts}
                  value={row.values}
                  disabled={unavailable}
                  onChange={(next) =>
                    onUpdate({
                      values: next,
                      text: next.join(", "),
                    })
                  }
                />
              </div>
            );
          })()}
          <TextInput
            id={`filter-values-${number}`}
            aria-label={tr("flowFilters.valuesAria", "Filter values {{number}}", { number })}
            type={row.type === "limit_clicks" ? "number" : "text"}
            min={row.type === "limit_clicks" ? 1 : undefined}
            step={row.type === "limit_clicks" ? 1 : undefined}
            disabled={unavailable}
            size="xs"
            value={row.text}
            placeholder={
              row.type === "country"
                ? "US, DE, @empty"
                : definition?.control === "boolean"
                  ? "true, false"
                  : "value1, value2"
            }
            onChange={(event) =>
              onUpdate({
                text: event.currentTarget.value,
                values: normalizeFilterValues(event.currentTarget.value),
              })
            }
          />
        </div>
        <label className="space-y-1 text-xs">
          <span className="block whitespace-nowrap">
            {tr("flowFilters.valueRelationLabel", "Relation within values")}
          </span>
          <NativeSelect
            aria-label={tr("flowFilters.valueRelationAria", "Filter value relation {{number}}", { number })}
            disabled={unavailable}
            value={row.valueMode}
            onChange={(event) => onUpdate({ valueMode: event.currentTarget.value as FilterRelation })}
          >
            <option value="OR">OR</option>
            <option value="AND">AND</option>
          </NativeSelect>
        </label>
        {textMatching && (
          <label className="space-y-1 text-xs">
            <span className="block whitespace-nowrap">{tr("flowFilters.matchLabel", "Match")}</span>
            <NativeSelect
              aria-label={tr("flowFilters.matchAria", "Filter match {{number}}", { number })}
              value={row.match}
              onChange={(event) => onUpdate({ match: event.currentTarget.value as FilterMatch })}
            >
              <option value="exact">{tr("flowFilters.match.exact", "Exact")}</option>
              <option value="contains">{tr("flowFilters.match.contains", "Contains")}</option>
              <option value="mask">{tr("flowFilters.match.mask", "Safe mask (*, ?)")}</option>
            </NativeSelect>
          </label>
        )}
        {numericMatching && (
          <label className="space-y-1 text-xs">
            <span className="block whitespace-nowrap">{tr("flowFilters.comparisonLabel", "Comparison")}</span>
            <NativeSelect
              aria-label={tr("flowFilters.comparisonAria", "Filter comparison {{number}}", { number })}
              value={row.match}
              onChange={(event) => onUpdate({ match: event.currentTarget.value as FilterMatch })}
            >
              <option value="exact">=</option>
              <option value="neq">≠</option>
              <option value="gt">&gt;</option>
              <option value="gte">≥</option>
              <option value="lt">&lt;</option>
              <option value="lte">≤</option>
            </NativeSelect>
          </label>
        )}
      </div>
      {!error && row.values.length === 0 && !row.text.trim() && (
        <p className="text-xs text-[var(--tc-muted)]">
          {tr("flowFilters.noValues", "No values selected. This condition is ignored.")}
        </p>
      )}
      {definition?.control === "boolean" && (
        <p className="text-xs text-[var(--tc-muted)]">
          {tr(
            "flowFilters.booleanHelp",
            "Enter true or false, separated by commas. OR accepts any listed value; AND requires every listed value. Comparing both true and false with AND cannot match a Boolean value.",
          )}
        </p>
      )}
      {row.type === "country" && geoProfiles.length > 0 && (
        <NativeSelect
          aria-label={tr("flowFilters.insertListAria", "Insert from a list {{number}}", { number })}
          size="xs"
          value=""
          onChange={(event) => {
            const profile = geoProfiles.find((item) => item.id === event.currentTarget.value);
            if (!profile) return;
            const insertion = countryProfileInsertion(row.values, profile.countries, tr);
            setInsertionError(insertion.ok ? "" : insertion.error);
            if (insertion.ok) onUpdate({ values: insertion.values, text: insertion.values.join(", ") });
          }}
        >
          <option value="">{tr("flowFilters.insertListPlaceholder", "Insert from a list…")}</option>
          {geoProfiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </NativeSelect>
      )}
      {["date", "day_of_week", "time_of_day"].includes(row.type) && (
        <TextInput
          label={tr("flowFilters.timezoneLabel", "Timezone (IANA)")}
          size="xs"
          aria-label={tr("flowFilters.timezoneAria", "Filter timezone {{number}}", { number })}
          value={row.timezone ?? "UTC"}
          placeholder="UTC or Asia/Shanghai"
          onChange={(event) => onUpdate({ timezone: event.currentTarget.value })}
        />
      )}
      {row.type === "date" && (
        <p className="text-xs text-[var(--tc-muted)]">
          {tr("flowFilters.dateHelp", "YYYY-MM-DD or inclusive YYYY-MM-DD..YYYY-MM-DD.")}
        </p>
      )}
      {row.type === "day_of_week" && (
        <p className="text-xs text-[var(--tc-muted)]">
          {tr("flowFilters.weekdayHelp", "ISO weekdays: Monday=1 through Sunday=7; separate values with commas.")}
        </p>
      )}
      {row.type === "time_of_day" && (
        <p className="text-xs text-[var(--tc-muted)]">
          {tr(
            "flowFilters.timeOfDayHelp",
            "HH:mm-HH:mm; start included, end excluded. Overnight ranges are supported; equal endpoints cover a full day.",
          )}
        </p>
      )}
      {row.type === "ip" && (
        <p className="text-xs text-[var(--tc-muted)]">
          {tr(
            "flowFilters.ipHelp",
            "IPv4 / IPv6 address, CIDR, or full start-end address range. Request IP uses trusted edge data.",
          )}
        </p>
      )}
      {row.type === "limit_clicks" && (
        <>
          <label className="block space-y-1 text-xs">
            <span>{tr("flowFilters.clickWindowLabel", "Click-count window")}</span>
            <NativeSelect
              aria-label={tr("flowFilters.clickWindowAria", "Filter click window {{number}}", { number })}
              size="xs"
              value={row.window ?? "rolling_24h"}
              onChange={(event) => onUpdate({ window: event.currentTarget.value as LimitClicksWindow })}
            >
              <option value="per_hour">{tr("flowFilters.clickWindow.perHour", "Previous 60 minutes")}</option>
              <option value="rolling_24h">{tr("flowFilters.clickWindow.rolling24h", "Rolling 24 hours")}</option>
              <option value="all_time">{tr("flowFilters.clickWindow.allTime", "Lifetime total")}</option>
            </NativeSelect>
          </label>
          <p data-testid={`flow-click-limit-help-${number}`} className="text-xs text-[var(--tc-muted)]">
            {row.window === "per_hour"
              ? tr("flowFilters.clickWindowHelp.perHour", "Counts the preceding 60 minutes.")
              : row.window === "all_time"
                ? tr(
                    "flowFilters.clickWindowHelp.allTime",
                    "Uses receipt-backed hourly history since this Flow was created plus the current-hour estimate. Missing history cannot satisfy this limit; other OR filters can still match.",
                  )
                : tr("flowFilters.clickWindowHelp.rolling24h", "Counts the preceding rolling 24 hours.")}{" "}
            {tr("flowFilters.softLimit", "This is a soft limit; delayed or concurrent counts can exceed it.")}
          </p>
        </>
      )}
      {error && (
        <p role="alert" data-testid={`flow-filter-error-${number}`} className="text-sm text-[var(--tc-danger)]">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** 渲染 Flow 过滤规则编辑器，支持 AND/OR 组合与 JSON 异常兜底编辑。 */
export default function FlowFiltersEditor({
  value,
  active,
  onChange,
  onCountChange,
}: {
  value: string;
  active: boolean;
  onChange: (next: string) => void;
  onCountChange?: (next: FlowFilterDraftCount) => void;
}) {
  const tr = useFlowFilterLabel();
  const [draft, setDraft] = useState(() => readDraft(value, tr));
  const [insertionError, setInsertionError] = useState("");
  if (draft.source !== value) setDraft(readDraft(value, tr));
  const profiles = useQuery({
    queryKey: geoProfilesQueryKey,
    enabled: active,
    // Let this small read-only projection finish and be reused across editor remounts.
    queryFn: () => fetchGeoProfiles(),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const geoProfiles = profiles.isError ? [] : (profiles.data ?? []);
  const commit = (rows: DraftRow[], mode = draft.mode) => {
    // Preserve intermediate drafts; the shared validator blocks invalid values at Save.
    const source = JSON.stringify({ version: 2, mode, rows: rows.map(({ text: _text, ...row }) => row) });
    setDraft({ source, rows, mode, error: "" });
    onChange(source);
    onCountChange?.({ source, status: "known", count: rows.length });
  };
  const update = (index: number, patch: Partial<DraftRow>) =>
    commit(draft.rows.map((row, current) => (current === index ? { ...row, ...patch } : row)));
  return (
    <div className="space-y-4" data-testid="flow-filters-editor">
      {insertionError && (
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {insertionError}
        </p>
      )}
      {profiles.isPending ? (
        <p role="status" className="text-sm text-[var(--tc-muted)]">
          {tr("flowFilters.loadingProfiles", "Loading Geo profiles… Manual filters remain available.")}
        </p>
      ) : profiles.isError ? (
        <div role="alert" className="text-sm text-[var(--tc-neg)]">
          {tr("flowFilters.profilesError", "Geo profiles could not be loaded. Manual filters remain available.")}
          <Button
            size="xs"
            variant="default"
            type="button"
            className="ml-2"
            disabled={profiles.isFetching}
            onClick={() => void profiles.refetch()}
          >
            {tr("flowFilters.reloadProfiles", "Reload Geo profiles")}
          </Button>
        </div>
      ) : geoProfiles.length === 0 ? (
        <p role="status" className="text-sm text-[var(--tc-muted)]">
          {tr("flowFilters.noProfiles", "No Geo profiles available. Enter countries manually.")}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {draft.rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="flow-filter-summary">
            {draft.rows.map((row, index) => {
              const definition = flowFilterDefinition(row.type);
              return (
                <span
                  key={`pill-${index}`}
                  className="inline-flex items-center gap-1 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] px-2 py-0.5 text-xs text-[var(--tc-text)]"
                >
                  <span className="font-medium">
                    {definition
                      ? flowFilterCatalogLabel(definition, tr)
                      : tr("flowFilters.unsupportedType", "{{type}} (unsupported)", { type: row.type })}
                  </span>
                  <span className="text-[var(--tc-muted)]">{row.mode}</span>
                  <span className="max-w-[160px] truncate font-mono">{row.values.join(", ") || "—"}</span>
                </span>
              );
            })}
          </div>
        )}
        <Popover width={440} position="bottom-end">
          <Popover.Target>
            <ActionIcon
              variant="default"
              size="sm"
              aria-label={tr("flowFilters.helpAria", "Filter syntax and capability notes")}
              data-testid="flow-filter-help-trigger"
            >
              ?
            </ActionIcon>
          </Popover.Target>
          <Popover.Dropdown>
            <div data-testid="flow-filter-capabilities" className="space-y-1.5 text-xs text-[var(--tc-muted)]">
              <p>
                {tr(
                  "flowFilters.capability.missingData",
                  "A condition with missing counter, Geo or provider data will not match. Unavailable decisions skip the Flow and record a warning.",
                )}
              </p>
              <p>
                {tr(
                  "flowFilters.capability.matching",
                  "Text matching supports exact, contains, or a safe whole-value mask: * matches any span, ? matches one digit (0–9). Use @empty to match an empty value. Regular expressions are unavailable. Numeric fields support =, ≠, >, ≥, < and ≤; a missing request value skips the Flow instead of matching zero.",
                )}
              </p>
              {FLOW_FILTER_CATALOG.filter((definition) => definition.availability === "provider_required").map(
                (definition) => (
                  <p key={definition.type}>
                    {flowFilterCatalogLabel(definition, tr)}: {flowFilterUnavailableReason(definition, tr)}
                  </p>
                ),
              )}
            </div>
          </Popover.Dropdown>
        </Popover>
      </div>
      {draft.error ? (
        <div className="space-y-2" data-testid="flow-filters-invalid">
          <p role="alert" className="text-sm text-[var(--tc-danger)]">
            {tr(
              "flowFilters.invalidConfig",
              "{{error}} The original configuration is kept; correct its JSON before saving.",
              { error: draft.error },
            )}
          </p>
          <textarea
            aria-label={tr("flowFilters.configJsonAria", "Filter configuration JSON")}
            rows={7}
            className="tc-input h-auto w-full py-2 font-mono text-xs"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 text-sm">
            <span>{tr("flowFilters.relationLabel", "Logical relation between rows")}</span>
            <div role="group" aria-label={tr("flowFilters.relationAria", "Logical relation")}>
              <Button.Group>
                {(["AND", "OR"] as const).map((mode) => (
                  <Button
                    key={mode}
                    type="button"
                    size="compact-xs"
                    variant={draft.mode === mode ? "filled" : "default"}
                    aria-pressed={draft.mode === mode}
                    data-testid={`flow-filters-mode-${mode.toLowerCase()}`}
                    onClick={() => commit(draft.rows, mode)}
                  >
                    {mode}
                  </Button>
                ))}
              </Button.Group>
            </div>
          </div>
          {draft.rows.map((row, index) => (
            <FlowFilterRowEditor
              key={index}
              row={row}
              index={index}
              geoProfiles={geoProfiles}
              onUpdate={(patch) => update(index, patch)}
              onReplaceRow={(type) =>
                commit(draft.rows.map((current, position) => (position === index ? newRow(type) : current)))
              }
              onRemove={() => commit(draft.rows.filter((_, position) => position !== index))}
              setInsertionError={setInsertionError}
            />
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="default"
              type="button"
              aria-label={tr("flowFilters.addFilterAria", "Add filter")}
              data-testid="flow-filters-add"
              disabled={draft.rows.length >= 50}
              onClick={() => commit([...draft.rows, newRow()])}
            >
              {tr("flowFilters.addFilter", "Add filter")}
            </Button>
            <FilterFavoritesPicker currentJson={value} onApplyPreset={(presetJson) => onChange(presetJson)} />
          </div>
          <p className="text-xs text-[var(--tc-muted)]">
            {tr(
              "flowFilters.footer",
              "Up to 50 rows; duplicate filter types are allowed. Supported rows with no values are ignored.",
            )}
          </p>
        </>
      )}
    </div>
  );
}
