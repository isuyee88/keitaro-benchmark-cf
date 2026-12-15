import { useContext, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, MultiSelect, NativeSelect, SegmentedControl, TextInput } from "@mantine/core";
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
  useEscapeLayer(() => setOpen(false), open);
  return (
    <MultiSelect
      size="xs"
      searchable
      clearable
      disabled={disabled}
      aria-label={`Filter values select ${number}`}
      placeholder={`Select ${label}…`}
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

function readDraft(value: string) {
  const parsed = parseFlowFilters(value);
  return {
    source: value,
    rows: parsed.ok ? parsed.config.rows.map(draftRow) : [],
    mode: parsed.ok ? parsed.config.mode : ("AND" as FilterRelation),
    error: parsed.ok ? "" : parsed.issues.map((issue) => issue.message).join("; "),
  };
}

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
  const [draft, setDraft] = useState(() => readDraft(value));
  const [insertionError, setInsertionError] = useState("");
  if (draft.source !== value) setDraft(readDraft(value));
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
          Loading Geo profiles… Manual filters remain available.
        </p>
      ) : profiles.isError ? (
        <div role="alert" className="text-sm text-[var(--tc-neg)]">
          Geo profiles could not be loaded. Manual filters remain available.
          <Button
            size="xs"
            variant="default"
            type="button"
            className="ml-2"
            disabled={profiles.isFetching}
            onClick={() => void profiles.refetch()}
          >
            Reload Geo profiles
          </Button>
        </div>
      ) : geoProfiles.length === 0 ? (
        <p role="status" className="text-sm text-[var(--tc-muted)]">
          No Geo profiles available. Enter countries manually.
        </p>
      ) : null}
      <div data-testid="flow-filter-capabilities" className="space-y-1 text-xs text-[var(--tc-muted)]">
        <p>
          A condition with missing counter, Geo or provider data will not match. Unavailable decisions skip the Flow and
          record a warning.
        </p>
        <p>
          Text matching supports exact, contains, or a safe whole-value mask: * matches any span, ? matches one digit
          (0–9). Use @empty to match an empty value. Regular expressions are unavailable. Numeric fields support =, ≠,
          &gt;, ≥, &lt; and ≤; a missing request value skips the Flow instead of matching zero.
        </p>
        {FLOW_FILTER_CATALOG.filter((definition) => definition.availability === "provider_required").map(
          (definition) => (
            <p key={definition.type}>
              {definition.label}: {definition.unavailableReason}
            </p>
          ),
        )}
      </div>
      {draft.error ? (
        <div className="space-y-2" data-testid="flow-filters-invalid">
          <p role="alert" className="text-sm text-[var(--tc-danger)]">
            {draft.error} The original configuration is kept; correct its JSON before saving.
          </p>
          <textarea
            aria-label="Filter configuration JSON"
            rows={7}
            className="tc-input h-auto w-full py-2 font-mono text-xs"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 text-sm">
            <span>Logical relation between rows</span>
            <div className="tc-seg" role="group" aria-label="Logical relation">
              {(["AND", "OR"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={draft.mode === mode}
                  data-testid={`flow-filters-mode-${mode.toLowerCase()}`}
                  onClick={() => commit(draft.rows, mode)}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>
          {draft.rows.map((row, index) => {
            const number = index + 1;
            const definition = flowFilterDefinition(row.type);
            const unavailable = definition?.availability === "provider_required";
            const error = filterRowEditorError(row);
            const textMatching = definition?.control === "text" || definition?.control === "parameter";
            const numericMatching = definition?.control === "number";
            return (
              <fieldset
                key={index}
                data-testid={`flow-filter-row-${number}`}
                className="space-y-2 rounded border border-[var(--tc-border)] p-3"
              >
                <legend className="px-1 text-xs">Condition {number}</legend>
                <div className="flex flex-wrap items-center gap-2">
                  <NativeSelect
                    aria-label={`Filter type ${number}`}
                    className="min-w-40 flex-1"
                    value={row.type}
                    disabled={unavailable}
                    onChange={(event) =>
                      commit(
                        draft.rows.map((current, position) =>
                          position === index ? newRow(event.currentTarget.value) : current,
                        ),
                      )
                    }
                  >
                    {!definition && <option value={row.type}>{row.type} (unsupported)</option>}
                    {groups.map((group) => (
                      <optgroup key={group} label={group}>
                        {FLOW_FILTER_CATALOG.filter((item) => item.group === group).map((item) => (
                          <option
                            key={item.type}
                            value={item.type}
                            disabled={item.availability === "provider_required"}
                            title={item.unavailableReason}
                          >
                            {item.label}
                            {item.availability === "provider_required" ? " (provider required)" : ""}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </NativeSelect>
                  <NativeSelect
                    aria-label={`Filter mode ${number}`}
                    value={row.mode === "IS_NOT" ? "reject" : "accept"}
                    disabled={unavailable}
                    onChange={(event) =>
                      update(index, { mode: event.currentTarget.value === "reject" ? "IS_NOT" : "IS" })
                    }
                  >
                    <option value="accept">IS</option>
                    <option value="reject">IS NOT</option>
                  </NativeSelect>
                  <Button
                    size="xs"
                    variant="default"
                    type="button"
                    aria-label={`Remove filter ${number}`}
                    onClick={() => commit(draft.rows.filter((_, position) => position !== index))}
                  >
                    Remove
                  </Button>
                </div>
                {row.type === "parameter" && (
                  <TextInput
                    label="Query parameter or canonical field name"
                    size="xs"
                    aria-label={`Filter parameter ${number}`}
                    value={row.parameter ?? ""}
                    onChange={(event) => update(index, { parameter: event.currentTarget.value })}
                  />
                )}
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-40 flex-1 space-y-1 text-xs">
                    <label htmlFor={`filter-values-${number}`} className="block">
                      <span>Values</span>
                    </label>
                    {definition?.control === "boolean" && (
                      <div className="mb-1">
                        <SegmentedControl
                          size="xs"
                          disabled={unavailable}
                          aria-label={`Filter boolean quick ${number}`}
                          data={[
                            { label: "true", value: "true" },
                            { label: "false", value: "false" },
                            { label: "custom", value: "custom" },
                          ]}
                          value={
                            row.values.length === 1 && (row.values[0] === "true" || row.values[0] === "false")
                              ? row.values[0]
                              : "custom"
                          }
                          onChange={(next) => {
                            if (next === "true" || next === "false") {
                              update(index, { text: next, values: [next] });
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
                            label={definition?.label ?? row.type}
                            data={closedOpts}
                            value={row.values}
                            disabled={unavailable}
                            onChange={(next) =>
                              update(index, {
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
                      aria-label={`Filter values ${number}`}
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
                        update(index, {
                          text: event.currentTarget.value,
                          values: normalizeFilterValues(event.currentTarget.value),
                        })
                      }
                    />
                  </div>
                  <label className="space-y-1 text-xs">
                    <span>Relation within values</span>
                    <NativeSelect
                      aria-label={`Filter value relation ${number}`}
                      disabled={unavailable}
                      value={row.valueMode}
                      onChange={(event) => update(index, { valueMode: event.currentTarget.value as FilterRelation })}
                    >
                      <option value="OR">OR</option>
                      <option value="AND">AND</option>
                    </NativeSelect>
                  </label>
                  {textMatching && (
                    <label className="space-y-1 text-xs">
                      <span>Match</span>
                      <NativeSelect
                        aria-label={`Filter match ${number}`}
                        value={row.match}
                        onChange={(event) => update(index, { match: event.currentTarget.value as FilterMatch })}
                      >
                        <option value="exact">Exact</option>
                        <option value="contains">Contains</option>
                        <option value="mask">Safe mask (*, ?)</option>
                      </NativeSelect>
                    </label>
                  )}
                  {numericMatching && (
                    <label className="space-y-1 text-xs">
                      <span>Comparison</span>
                      <NativeSelect
                        aria-label={`Filter comparison ${number}`}
                        value={row.match}
                        onChange={(event) => update(index, { match: event.currentTarget.value as FilterMatch })}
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
                {!error && row.values.length === 0 && (
                  <p className="text-xs text-[var(--tc-muted)]">No values selected. This condition is ignored.</p>
                )}
                {definition?.control === "boolean" && (
                  <p className="text-xs text-[var(--tc-muted)]">
                    Enter true or false, separated by commas. OR accepts any listed value; AND requires every listed
                    value. Comparing both true and false with AND cannot match a Boolean value.
                  </p>
                )}
                {row.type === "country" && geoProfiles.length > 0 && (
                  <NativeSelect
                    aria-label={`Insert from a list ${number}`}
                    size="xs"
                    value=""
                    onChange={(event) => {
                      const profile = geoProfiles.find((item) => item.id === event.currentTarget.value);
                      if (!profile) return;
                      const insertion = countryProfileInsertion(row.values, profile.countries);
                      setInsertionError(insertion.ok ? "" : insertion.error);
                      if (insertion.ok) update(index, { values: insertion.values, text: insertion.values.join(", ") });
                    }}
                  >
                    <option value="">Insert from a list…</option>
                    {geoProfiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
                {["date", "day_of_week", "time_of_day"].includes(row.type) && (
                  <TextInput
                    label="Timezone (IANA)"
                    size="xs"
                    aria-label={`Filter timezone ${number}`}
                    value={row.timezone ?? "UTC"}
                    placeholder="UTC or Asia/Shanghai"
                    onChange={(event) => update(index, { timezone: event.currentTarget.value })}
                  />
                )}
                {row.type === "date" && (
                  <p className="text-xs text-[var(--tc-muted)]">YYYY-MM-DD or inclusive YYYY-MM-DD..YYYY-MM-DD.</p>
                )}
                {row.type === "day_of_week" && (
                  <p className="text-xs text-[var(--tc-muted)]">
                    ISO weekdays: Monday=1 through Sunday=7; separate values with commas.
                  </p>
                )}
                {row.type === "time_of_day" && (
                  <p className="text-xs text-[var(--tc-muted)]">
                    HH:mm-HH:mm; start included, end excluded. Overnight ranges are supported; equal endpoints cover a
                    full day.
                  </p>
                )}
                {row.type === "ip" && (
                  <p className="text-xs text-[var(--tc-muted)]">
                    IPv4 / IPv6 address, CIDR, or full start-end address range. Request IP uses trusted edge data.
                  </p>
                )}
                {row.type === "limit_clicks" && (
                  <>
                    <label className="block space-y-1 text-xs">
                      <span>Click-count window</span>
                      <NativeSelect
                        aria-label={`Filter click window ${number}`}
                        size="xs"
                        value={row.window ?? "rolling_24h"}
                        onChange={(event) => update(index, { window: event.currentTarget.value as LimitClicksWindow })}
                      >
                        <option value="per_hour">Previous 60 minutes</option>
                        <option value="rolling_24h">Rolling 24 hours</option>
                        <option value="all_time">Lifetime total</option>
                      </NativeSelect>
                    </label>
                    <p data-testid={`flow-click-limit-help-${number}`} className="text-xs text-[var(--tc-muted)]">
                      {row.window === "per_hour"
                        ? "Counts the preceding 60 minutes."
                        : row.window === "all_time"
                          ? "Uses receipt-backed hourly history since this Flow was created plus the current-hour estimate. Missing history cannot satisfy this limit; other OR filters can still match."
                          : "Counts the preceding rolling 24 hours."}{" "}
                      This is a soft limit; delayed or concurrent counts can exceed it.
                    </p>
                  </>
                )}
                {error && (
                  <p
                    role="alert"
                    data-testid={`flow-filter-error-${number}`}
                    className="text-sm text-[var(--tc-danger)]"
                  >
                    {error}
                  </p>
                )}
              </fieldset>
            );
          })}
          <Button
            size="xs"
            variant="default"
            type="button"
            aria-label="Add filter"
            data-testid="flow-filters-add"
            disabled={draft.rows.length >= 50}
            onClick={() => commit([...draft.rows, newRow()])}
          >
            Add filter
          </Button>
          <p className="text-xs text-[var(--tc-muted)]">
            Up to 50 rows; duplicate filter types are allowed. Supported rows with no values are ignored.
          </p>
        </>
      )}
    </div>
  );
}
