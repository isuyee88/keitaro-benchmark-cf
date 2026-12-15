import { useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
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
import { RANGES } from "../lib/report";
import { formatCustomRange } from "../lib/calendar";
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
  return (
    <div className="min-w-0 space-y-2">
      <input
        aria-label={`Search ${field.label}`}
        placeholder={`Search ${field.label}`}
        className="tc-input w-full"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <select
        aria-label={`Filter value ${index + 1}`}
        className="tc-select w-full"
        multiple={multiple}
        size={multiple ? 4 : undefined}
        style={multiple ? { height: "auto", minHeight: 100 } : undefined}
        value={multiple ? rule.values : (rule.values[0] ?? "")}
        onChange={(event) =>
          onChange(Array.from(event.target.selectedOptions, (option) => option.value).filter(Boolean))
        }
      >
        {!multiple && <option value="">Select {field.label}</option>}
        {rule.values
          .filter((value) => !options.some((row) => row.id === value))
          .map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        {options.map((row) => (
          <option key={row.id} value={row.id}>
            {String(row.name ?? row.id)} ({row.id})
          </option>
        ))}
      </select>
      <input
        aria-label={`Enter ${field.label} ID`}
        placeholder={multiple ? "Or enter IDs separated by commas" : "Or enter ID (including archived objects)"}
        className="tc-input w-full"
        value={rule.values.join(multiple ? "," : "")}
        onChange={(event) =>
          onChange(multiple ? event.target.value.split(",").map((s) => s.trim()) : [event.target.value])
        }
      />
      {multiple && (
        <div className="flex flex-wrap gap-1.5" aria-label={`Quick toggle ${field.label}`}>
          {options.slice(0, 12).map((row) => {
            const active = rule.values.includes(row.id);
            return (
              <button
                key={row.id}
                type="button"
                aria-pressed={active}
                className={`tc-btn min-h-[36px] px-2.5 text-xs ${active ? "bg-[var(--tc-active)] font-medium border-[var(--tc-border-strong)]" : ""}`}
                onClick={() => {
                  const next = active
                    ? rule.values.filter((v) => v !== row.id)
                    : [...rule.values.filter(Boolean), row.id];
                  onChange(next);
                }}
              >
                {String(row.name ?? row.id)}
              </button>
            );
          })}
        </div>
      )}
      {query.isFetching && (
        <p className="text-xs text-[var(--tc-muted)]" role="status">
          Loading options…
        </p>
      )}
      {query.error && (
        <p className="text-xs text-[var(--tc-neg)]" role="alert">
          Could not load options.
          <button type="button" className="ml-2 underline" onClick={() => void query.refetch()}>
            Retry
          </button>
        </p>
      )}
      {query.hasNextPage && (
        <button
          type="button"
          className="tc-btn"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Load more options
        </button>
      )}
      {multiple && <p className="text-xs text-[var(--tc-muted)]">Select multiple values with Ctrl / ⌘.</p>}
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
}: {
  scope: FilterScope;
  value: FilterRule[];
  onApply: (rules: FilterRule[], dateRange?: DateRangeValue) => void;
  onClose: () => void;
  dateRange?: DateRangeValue;
}) {
  const [rows, setRows] = useState(() =>
    value.map((rule, id) => ({ id, rule: { ...rule, values: [...rule.values] } })),
  );
  const [nextId, setNextId] = useState(value.length);
  // #1538: a log dialog without an explicit draft still starts from the shared scope default.
  const [dateDraft, setDateDraft] = useState(
    () => dateRange ?? (scope === "report" ? undefined : defaultRangeForScope(scope)),
  );
  const [dateOpen, setDateOpen] = useState(false);
  const fields = FILTER_FIELDS[scope];
  let error = "";
  let validated: FilterRule[] = [];
  try {
    validated = parseFilterRules(JSON.stringify(rows.map((row) => row.rule)), scope);
    if (scope === "report" && new Set(validated.map((rule) => rule.field)).size !== validated.length) {
      error = "Choose each report field only once.";
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : "Complete each filter before applying.";
  }
  const update = (id: number, rule: FilterRule) =>
    setRows((current) => current.map((row) => (row.id === id ? { id, rule } : row)));
  return (
    <Modal
      title="Filters"
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="mr-auto min-h-[44px] px-1 text-sm text-[var(--tc-link)] sm:min-h-0"
            onClick={() => {
              setRows([]);
              // #1538: "Reset filters" only clears filters; it must never shorten the user's
              // current date window (conversions default to 7d while clicks default to 24h).
              setDateOpen(false);
            }}
          >
            Reset filters
          </button>
          <button type="button" className="tc-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="tc-btn tc-btn-primary"
            disabled={Boolean(error)}
            onClick={() => {
              onApply(validated, dateDraft);
              onClose();
            }}
          >
            Apply
          </button>
        </div>
      }
    >
      {dateDraft && (
        <div className="relative mb-6">
          <button
            type="button"
            className="tc-select min-w-52 max-w-full whitespace-normal px-3 py-2 text-left"
            style={{ height: "auto", minHeight: 32 }}
            aria-label="Date range"
            aria-expanded={dateOpen}
            onClick={() => setDateOpen((open) => !open)}
          >
            {dateDraft.kind === "custom"
              ? formatCustomRange(dateDraft.range.sinceIso, dateDraft.range.untilIso)
              : RANGES.find((range) => range.key === dateDraft.key)?.label}
          </button>
          {dateOpen && (
            <DateRange
              ariaLabel="Date range"
              value={dateDraft}
              onChange={setDateDraft}
              onClose={() => setDateOpen(false)}
            />
          )}
        </div>
      )}
      <p className="mb-4 text-sm text-[var(--tc-muted)]">Match all conditions.</p>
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
              <select
                aria-label={`Filter field ${index + 1}`}
                className="tc-select w-full"
                value={rule.field}
                onChange={(event) => {
                  const next = fields.find((candidate) => candidate.key === event.target.value);
                  update(id, { field: next?.key ?? "", operator: next?.operators[0] ?? "EQUALS", values: [] });
                }}
              >
                <option value="">Name</option>
                {fields.map((candidate) => (
                  <option
                    key={candidate.key}
                    value={candidate.key}
                    disabled={
                      scope === "report" && rows.some((row) => row.id !== id && row.rule.field === candidate.key)
                    }
                  >
                    {candidate.label}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Filter operator ${index + 1}`}
                className="tc-select w-full"
                disabled={!field}
                value={rule.operator}
                onChange={(event) =>
                  update(id, { ...rule, operator: event.target.value as FilterOperator, values: [] })
                }
              >
                {!field && <option value="EQUALS">Operator</option>}
                {field?.operators.map((operator) => (
                  <option key={operator} value={operator}>
                    {OPERATOR_LABELS[operator]}
                  </option>
                ))}
              </select>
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
                    <select
                      aria-label={`Filter value ${index + 1}`}
                      className="tc-select w-full"
                      multiple={multiple}
                      size={multiple ? 4 : undefined}
                      style={multiple ? { height: "auto", minHeight: 100 } : undefined}
                      value={multiple ? rule.values : (rule.values[0] ?? "")}
                      onChange={(event) =>
                        update(id, {
                          ...rule,
                          values: Array.from(event.target.selectedOptions, (option) => option.value).filter(Boolean),
                        })
                      }
                    >
                      {!multiple && <option value="">Select {field.label}</option>}
                      {field.options.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <>
                      <input
                        aria-label={`Filter value ${index + 1}`}
                        className="tc-input w-full"
                        type={field.type === "number" && !multiple ? "number" : "text"}
                        step={field.type === "number" ? "any" : undefined}
                        placeholder={multiple ? "Values separated by commas" : field.label}
                        value={rule.values.join(multiple ? "," : "")}
                        onChange={(event) =>
                          update(id, {
                            ...rule,
                            values: multiple ? event.target.value.split(",") : [event.target.value],
                          })
                        }
                      />
                      {multiple && <p className="mt-1 text-xs text-[var(--tc-muted)]">Separate values with commas.</p>}
                    </>
                  ))}
              </div>
              <button
                type="button"
                aria-label={`Remove filter ${index + 1}`}
                className="tc-btn tc-icon-btn text-[var(--tc-link)]"
                onClick={() => setRows((current) => current.filter((row) => row.id !== id))}
              >
                −
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="tc-btn mt-5"
        disabled={rows.length >= (scope === "report" ? fields.length : MAX_FILTER_RULES)}
        onClick={() => {
          setRows((current) => [...current, { id: nextId, rule: { field: "", operator: "EQUALS", values: [] } }]);
          setNextId((id) => id + 1);
        }}
      >
        Add filter
      </button>
      {error && (
        <p role="status" className="mt-3 text-sm text-[var(--tc-muted)]">
          {error}
        </p>
      )}
    </Modal>
  );
}
