import { ActionIcon, Button, MultiSelect, NativeSelect, TextInput, UnstyledButton } from "@mantine/core";
import { useContext, useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  FILTER_FIELDS,
  MAX_FILTER_RULES,
  parseFilterRules,
  type FilterField,
  type FilterOperator,
  type FilterRule,
  type FilterScope,
} from "../../../shared/table-filters";
import { listEntitiesPage } from "../lib/entities";
import { RANGES, rangeLabel } from "../lib/report";
import { L } from "../lib/ui-label";
import { formatCustomRange } from "../lib/calendar";
import { DialogDepth, popupZIndex } from "../lib/dialog-layer";
import { defaultRangeForScope } from "../lib/log-query";
import DateRange, { type DateRangeValue } from "./DateRange";
import Modal from "./Modal";

const UNARY = new Set<FilterOperator>(["IS_SET", "IS_NOT_SET"]);
const MULTIPLE = new Set<FilterOperator>(["IN_LIST", "NOT_IN_LIST"]);
const OPERATOR_LABELS: Record<FilterOperator, string> = {
  EQUALS: "Equals",
  NOT_EQUALS: "Does not equal",
  IN_LIST: "In list",
  NOT_IN_LIST: "Not in list",
  CONTAINS: "Contains",
  NOT_CONTAINS: "Does not contain",
  GREATER_THAN: "Greater than",
  GREATER_OR_EQUAL: "At least (≥)",
  LESS_THAN: "Less than",
  LESS_OR_EQUAL: "At most (≤)",
  IS_SET: "Is set",
  IS_NOT_SET: "Is not set",
};

/** English parse errors from the shared contract → semantic locale keys (#1549). */
const FILTER_ERROR_KEYS: Record<string, string> = {
  "Filters are too large": "filter.error.tooLarge",
  "Filters must be valid JSON": "filter.error.invalidJson",
  "Filters must contain at most 20 rules": "filter.error.tooManyRules",
  "Invalid filter rule": "filter.error.invalidRule",
  "Unknown filter property": "filter.error.unknownProperty",
  "Unsupported filter field": "filter.error.unsupportedField",
  "Unsupported filter operator": "filter.error.unsupportedOperator",
  "Filter values must be strings": "filter.error.valuesNotStrings",
  "A list filter requires 1 to 20 values": "filter.error.listValues",
  "This operator takes no values": "filter.error.unaryValues",
  "This operator requires exactly one value": "filter.error.singleValue",
  "Filter value is empty or too long": "filter.error.valueEmptyOrLong",
  "Filter value must be a finite number": "filter.error.notNumber",
  "Unsupported filter value": "filter.error.unsupportedValue",
  "At most 64 filter values are allowed": "filter.error.tooManyValues",
};

function EntityValue({
  field,
  rule,
  index,
  onChange,
}: {
  field: FilterField;
  rule: FilterRule;
  index: number;
  onChange: (values: string[]) => void;
}) {
  const { t } = useTranslation();
  const depth = useContext(DialogDepth);
  const fieldLabel = L(field.label);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const query = useInfiniteQuery({
    queryKey: ["entities", field.entity, "table-filter-options", debouncedSearch],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      listEntitiesPage(field.entity!, { search: debouncedSearch, offset: pageParam, limit: 100, signal }),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.rows.length, 0);
      return last.rows.length && loaded < last.total ? loaded : undefined;
    },
    staleTime: 30_000,
    retry: false,
  });
  const options = [
    ...new Map((query.data?.pages.flatMap((page) => page.rows) ?? []).map((row) => [row.id, row])).values(),
  ];
  const multiple = MULTIPLE.has(rule.operator);
  const selectOptions = [
    ...rule.values
      .filter((value) => !options.some((row) => row.id === value))
      .map((value) => ({ value, label: value })),
    ...options.map((row) => ({ value: row.id, label: `${String(row.name ?? row.id)} (${row.id})` })),
  ];
  return (
    <div className="min-w-0 space-y-2">
      <TextInput
        aria-label={t("filter.searchField", { label: fieldLabel, defaultValue: `Search ${fieldLabel}` })}
        placeholder={t("filter.searchField", { label: fieldLabel, defaultValue: `Search ${fieldLabel}` })}
        className="w-full"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {multiple ? (
        <MultiSelect
          aria-label={t("filter.value", { n: index + 1, defaultValue: `Filter value ${index + 1}` })}
          className="w-full"
          placeholder={t("filter.selectField", { label: fieldLabel, defaultValue: `Select ${fieldLabel}` })}
          value={rule.values}
          onChange={(values) => onChange(values.filter(Boolean))}
          data={selectOptions}
          comboboxProps={{ zIndex: popupZIndex(depth) }}
        />
      ) : (
        <NativeSelect
          aria-label={t("filter.value", { n: index + 1, defaultValue: `Filter value ${index + 1}` })}
          className="w-full"
          value={rule.values[0] ?? ""}
          onChange={(event) => onChange(event.target.value ? [event.target.value] : [])}
          data={[
            { value: "", label: t("filter.selectField", { label: fieldLabel, defaultValue: `Select ${fieldLabel}` }) },
            ...selectOptions,
          ]}
        />
      )}
      <TextInput
        aria-label={t("filter.enterId", { label: fieldLabel, defaultValue: `Enter ${fieldLabel} ID` })}
        placeholder={
          multiple
            ? t("filter.orEnterIds", { defaultValue: "Or enter IDs separated by commas" })
            : t("filter.orEnterId", { defaultValue: "Or enter ID (including archived objects)" })
        }
        className="w-full"
        value={rule.values.join(multiple ? "," : "")}
        onChange={(event) =>
          onChange(multiple ? event.target.value.split(",").map((s) => s.trim()) : [event.target.value])
        }
      />
      {multiple && (
        <div
          className="flex flex-wrap gap-1.5"
          aria-label={t("filter.quickToggle", { label: fieldLabel, defaultValue: `Quick toggle ${fieldLabel}` })}
        >
          {options.slice(0, 12).map((row) => {
            const active = rule.values.includes(row.id);
            return (
              <Button
                key={row.id}
                type="button"
                size="xs"
                variant={active ? "filled" : "default"}
                aria-pressed={active}
                onClick={() => {
                  const next = active
                    ? rule.values.filter((v) => v !== row.id)
                    : [...rule.values.filter(Boolean), row.id];
                  onChange(next);
                }}
              >
                {String(row.name ?? row.id)}
              </Button>
            );
          })}
        </div>
      )}
      {query.isFetching && (
        <p className="text-xs text-[var(--tc-muted)]" role="status">
          {t("filter.loadingOptions", { defaultValue: "Loading options…" })}
        </p>
      )}
      {query.error && (
        <p className="text-xs text-[var(--tc-neg)]" role="alert">
          {t("filter.loadOptionsError", { defaultValue: "Could not load options." })}
          <UnstyledButton type="button" className="ml-2 underline" onClick={() => void query.refetch()}>
            {t("filter.retry", { defaultValue: "Retry" })}
          </UnstyledButton>
        </p>
      )}
      {query.hasNextPage && (
        <Button
          type="button"
          variant="default"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t("filter.loadMore", { defaultValue: "Load more options" })}
        </Button>
      )}
      {multiple && (
        <p className="text-xs text-[var(--tc-muted)]">
          {t("filter.multiHint", { defaultValue: "Select multiple values with Ctrl / ⌘." })}
        </p>
      )}
    </div>
  );
}

/** Draft state lives only in this mounted dialog; every close discards unapplied edits. */
export default function FilterDialog({
  scope,
  value,
  onApply,
  onClose,
  dateRange,
  excludeKeys,
  allowedKeys,
}: {
  scope: FilterScope;
  value: FilterRule[];
  onApply: (rules: FilterRule[], dateRange?: DateRangeValue) => void;
  onClose: () => void;
  dateRange?: DateRangeValue;
  excludeKeys?: readonly string[];
  allowedKeys?: readonly string[];
}) {
  const { t } = useTranslation();
  const depth = useContext(DialogDepth);
  const [rows, setRows] = useState(() =>
    value.map((rule, id) => ({ id, rule: { ...rule, values: [...rule.values] } })),
  );
  const [nextId, setNextId] = useState(value.length);
  // #1538: a log dialog without an explicit draft still starts from the shared scope default.
  const [dateDraft, setDateDraft] = useState(
    () => dateRange ?? (scope === "report" ? undefined : defaultRangeForScope(scope)),
  );
  const [dateOpen, setDateOpen] = useState(false);
  const excludeSet = excludeKeys ? new Set(excludeKeys) : undefined;
  const allowSet = allowedKeys ? new Set(allowedKeys) : undefined;
  const fields = FILTER_FIELDS[scope].filter(
    (candidate) => (!excludeSet || !excludeSet.has(candidate.key)) && (!allowSet || allowSet.has(candidate.key)),
  );
  let error = "";
  let validated: FilterRule[] = [];
  try {
    validated = parseFilterRules(JSON.stringify(rows.map((row) => row.rule)), scope);
    if (validated.some((rule) => !fields.some((candidate) => candidate.key === rule.field))) {
      error = t("filter.error.unsupportedField", { defaultValue: "Unsupported filter field" });
    } else if (scope === "report" && new Set(validated.map((rule) => rule.field)).size !== validated.length) {
      error = t("filter.eachFieldOnce", { defaultValue: "Choose each report field only once." });
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    const key = FILTER_ERROR_KEYS[message];
    error = key
      ? t(key, { defaultValue: message })
      : message || t("filter.incomplete", { defaultValue: "Complete each filter before applying." });
  }
  const update = (id: number, rule: FilterRule) =>
    setRows((current) => current.map((row) => (row.id === id ? { id, rule } : row)));
  return (
    <Modal
      title={t("filter.title", { defaultValue: "Filters" })}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <UnstyledButton
            type="button"
            className="mr-auto min-h-[44px] px-1 text-sm text-[var(--tc-link)] sm:min-h-0"
            onClick={() => {
              setRows([]);
              // #1538: "Reset filters" only clears filters; it must never shorten the user's
              // current date window (conversions default to 7d while clicks default to 24h).
              setDateOpen(false);
            }}
          >
            {t("filter.reset", { defaultValue: "Reset filters" })}
          </UnstyledButton>
          <Button type="button" variant="default" onClick={onClose}>
            {t("common.cancel", { defaultValue: "Cancel" })}
          </Button>
          <Button
            type="button"
            disabled={Boolean(error)}
            onClick={() => {
              onApply(validated, dateDraft);
              onClose();
            }}
          >
            {t("common.apply", { defaultValue: "Apply" })}
          </Button>
        </div>
      }
    >
      {dateDraft && (
        <div className="relative mb-6">
          <Button
            type="button"
            variant="default"
            className="min-w-52 max-w-full whitespace-normal text-left font-normal"
            aria-label={t("common.dateRange", { defaultValue: "Date range" })}
            aria-expanded={dateOpen}
            onClick={() => setDateOpen((open) => !open)}
          >
            {dateDraft.kind === "custom"
              ? formatCustomRange(
                  dateDraft.range.sinceIso,
                  dateDraft.range.untilIso,
                  t("dateRange.customSuffix", { defaultValue: "(UTC+8; end exclusive)" }),
                )
              : rangeLabel(dateDraft.key, RANGES.find((range) => range.key === dateDraft.key)?.label ?? "")}
          </Button>
          {dateOpen && (
            <DateRange
              ariaLabel={t("common.dateRange", { defaultValue: "Date range" })}
              value={dateDraft}
              onChange={setDateDraft}
              onClose={() => setDateOpen(false)}
            />
          )}
        </div>
      )}
      <p className="mb-4 text-sm text-[var(--tc-muted)]">
        {t("filter.matchAll", { defaultValue: "Match all conditions." })}
      </p>
      <div className="space-y-4">
        {rows.map(({ id, rule }, index) => {
          const field = fields.find((candidate) => candidate.key === rule.field);
          const multiple = MULTIPLE.has(rule.operator);
          return (
            <div
              key={id}
              data-testid="filter-row"
              className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,.8fr)_minmax(0,1.2fr)_auto]"
            >
              <NativeSelect
                aria-label={t("filter.field", { n: index + 1, defaultValue: `Filter field ${index + 1}` })}
                className="w-full"
                value={rule.field}
                onChange={(event) => {
                  const next = fields.find((candidate) => candidate.key === event.target.value);
                  update(id, { field: next?.key ?? "", operator: next?.operators[0] ?? "EQUALS", values: [] });
                }}
                data={[
                  { value: "", label: t("filter.name", { defaultValue: "Name" }) },
                  ...fields.map((candidate) => ({
                    value: candidate.key,
                    label: L(candidate.label),
                    disabled:
                      scope === "report" && rows.some((row) => row.id !== id && row.rule.field === candidate.key),
                  })),
                ]}
              />
              <NativeSelect
                aria-label={t("filter.operatorN", { n: index + 1, defaultValue: `Filter operator ${index + 1}` })}
                className="w-full"
                disabled={!field}
                value={rule.operator}
                onChange={(event) =>
                  update(id, { ...rule, operator: event.target.value as FilterOperator, values: [] })
                }
                data={
                  !field
                    ? [{ value: "EQUALS", label: t("filter.operator", { defaultValue: "Operator" }) }]
                    : field.operators.map((operator) => ({
                        value: operator,
                        label: t(`filter.operator.${operator}`, { defaultValue: OPERATOR_LABELS[operator] }),
                      }))
                }
              />
              <div className="min-w-0">
                {field &&
                  !UNARY.has(rule.operator) &&
                  (field.entity ? (
                    <EntityValue
                      key={`${id}:${field.key}:${rule.operator}`}
                      field={field}
                      rule={rule}
                      index={index}
                      onChange={(values) => update(id, { ...rule, values })}
                    />
                  ) : field.options ? (
                    multiple ? (
                      <MultiSelect
                        aria-label={t("filter.value", { n: index + 1, defaultValue: `Filter value ${index + 1}` })}
                        className="w-full"
                        placeholder={t("filter.selectField", {
                          label: L(field.label),
                          defaultValue: `Select ${L(field.label)}`,
                        })}
                        value={rule.values}
                        onChange={(values) => update(id, { ...rule, values: values.filter(Boolean) })}
                        data={field.options.map((option) => ({ value: option.value, label: L(option.label) }))}
                        comboboxProps={{ zIndex: popupZIndex(depth) }}
                      />
                    ) : (
                      <NativeSelect
                        aria-label={t("filter.value", { n: index + 1, defaultValue: `Filter value ${index + 1}` })}
                        className="w-full"
                        value={rule.values[0] ?? ""}
                        onChange={(event) =>
                          update(id, {
                            ...rule,
                            values: event.target.value ? [event.target.value] : [],
                          })
                        }
                        data={[
                          {
                            value: "",
                            label: t("filter.selectField", {
                              label: L(field.label),
                              defaultValue: `Select ${L(field.label)}`,
                            }),
                          },
                          ...field.options.map((option) => ({ value: option.value, label: L(option.label) })),
                        ]}
                      />
                    )
                  ) : (
                    <>
                      <TextInput
                        aria-label={t("filter.value", { n: index + 1, defaultValue: `Filter value ${index + 1}` })}
                        className="w-full"
                        type={field.type === "number" && !multiple ? "number" : "text"}
                        step={field.type === "number" ? "any" : undefined}
                        placeholder={
                          multiple
                            ? t("filter.valuesComma", { defaultValue: "Values separated by commas" })
                            : L(field.label)
                        }
                        value={rule.values.join(multiple ? "," : "")}
                        onChange={(event) =>
                          update(id, {
                            ...rule,
                            values: multiple ? event.target.value.split(",") : [event.target.value],
                          })
                        }
                      />
                      {multiple && (
                        <p className="mt-1 text-xs text-[var(--tc-muted)]">
                          {t("filter.separateCommas", { defaultValue: "Separate values with commas." })}
                        </p>
                      )}
                    </>
                  ))}
              </div>
              <ActionIcon
                variant="default"
                size="lg"
                aria-label={t("filter.remove", { n: index + 1, defaultValue: `Remove filter ${index + 1}` })}
                className="text-[var(--tc-link)]"
                onClick={() => setRows((current) => current.filter((row) => row.id !== id))}
              >
                −
              </ActionIcon>
            </div>
          );
        })}
      </div>
      <Button
        type="button"
        variant="default"
        className="mt-5"
        disabled={rows.length >= (scope === "report" ? fields.length : MAX_FILTER_RULES)}
        onClick={() => {
          setRows((current) => [...current, { id: nextId, rule: { field: "", operator: "EQUALS", values: [] } }]);
          setNextId((id) => id + 1);
        }}
      >
        {t("filter.add", { defaultValue: "Add filter" })}
      </Button>
      {error && (
        <p role="status" className="mt-3 text-sm text-[var(--tc-muted)]">
          {error}
        </p>
      )}
    </Modal>
  );
}
