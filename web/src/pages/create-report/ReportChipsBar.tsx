/**
 * @module web/src/pages/create-report/ReportChipsBar
 * Quick-filter chip bar (with Mantine Popover, NativeSelect, TextInput, Button) and DateRange trigger.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { Button, NativeSelect, Popover, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";

import DateRange, { type DateRangeValue } from "../../components/DateRange";
import { Icon } from "../../components/icons";
import { customRangeToQueryValues } from "../../lib/calendar";
import { Z_INDEX, useEscapeLayer } from "../../lib/dialog-layer";
import { RANGES, type FilterableDim, type ReportFilters } from "../../lib/report";
import {
  CHIPS,
  REPORT_FILTER_OPERATORS,
  encodeReportFilter,
  isRumCompatibleFilterDim,
  splitReportFilter,
  type ChipDefinition,
  type ReportFilterOperator,
} from "./types";

/** Props for {@link ReportChipsBar}. */
export interface ReportChipsBarProps {
  filters: ReportFilters;
  draftRumOnly: boolean;
  hasAeOnlyDraft: boolean;
  dateRange: DateRangeValue;
  dateOpen: boolean;
  onDateOpenChange: (open: boolean) => void;
  onDateRangeChange: (value: DateRangeValue) => void;
  onApplyFilters: (next: ReportFilters) => void;
}

function formatDateRangeText(dateRange: DateRangeValue): string {
  if (dateRange.kind === "custom") {
    const values = customRangeToQueryValues(dateRange.range);
    return `${values.since} → ${values.until}`;
  }
  return RANGES.find((r) => r.key === dateRange.key)?.label ?? "Today";
}

function DisabledChipButton({ i18nKey }: { i18nKey: string }) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="default"
      size="sm"
      aria-disabled="true"
      aria-label={`${t(i18nKey)} — ${t("report.chip.notCaptured", { label: t(i18nKey) })}`}
      style={{ color: "var(--tc-border-strong)", background: "var(--tc-active)", cursor: "not-allowed" }}
      onClick={(event) => event.preventDefault()}
      title={t("report.chip.notCaptured", { label: t(i18nKey) })}
    >
      {t(i18nKey)}
    </Button>
  );
}

function ChipFilterPopoverBody({
  dim,
  i18nKey,
  chipOperator,
  chipDraft,
  chipPopoverRef,
  onOperatorChange,
  onDraftChange,
  onClear,
  onCommit,
}: {
  dim: FilterableDim;
  i18nKey: string;
  chipOperator: ReportFilterOperator;
  chipDraft: string;
  chipPopoverRef: RefObject<HTMLDivElement | null>;
  onOperatorChange: (op: ReportFilterOperator) => void;
  onDraftChange: (val: string) => void;
  onClear: (dim: FilterableDim) => void;
  onCommit: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Popover.Dropdown
      ref={chipPopoverRef}
      p="sm"
      className="border border-[var(--tc-border)] bg-[var(--tc-surface)]"
      style={{ maxWidth: "calc(100vw - 24px)" }}
    >
      <NativeSelect
        id={`chip-op-${dim}`}
        label={t("report.chip.operator", { label: t(i18nKey) })}
        size="sm"
        value={chipOperator}
        onChange={(e) => onOperatorChange(e.currentTarget.value as ReportFilterOperator)}
        data={REPORT_FILTER_OPERATORS.map((option) => ({ value: option.value, label: t(option.i18nKey) }))}
      />
      <TextInput
        id={`chip-${dim}`}
        label={t("report.chip.value", { label: t(i18nKey) })}
        size="sm"
        mt="xs"
        value={chipDraft}
        autoFocus
        onChange={(e) => onDraftChange(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && onCommit()}
      />
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" variant="default" size="xs" onClick={() => onClear(dim)}>
          {t("report.chip.clear")}
        </Button>
        <Button type="button" size="xs" onClick={onCommit}>
          {t("report.chip.apply")}
        </Button>
      </div>
    </Popover.Dropdown>
  );
}

function ChipFilterItem(props: {
  chip: ChipDefinition;
  isDisabled: boolean;
  isOpen: boolean;
  hasValue: boolean;
  chipOperator: ReportFilterOperator;
  chipDraft: string;
  chipPopoverRef: RefObject<HTMLDivElement | null>;
  onToggle: (dim: FilterableDim) => void;
  onClose: () => void;
  onOperatorChange: (op: ReportFilterOperator) => void;
  onDraftChange: (val: string) => void;
  onClear: (dim: FilterableDim) => void;
  onCommit: () => void;
}) {
  const { t } = useTranslation();
  if (props.isDisabled || !props.chip.dim) return <DisabledChipButton i18nKey={props.chip.i18nKey} />;
  const dim = props.chip.dim;
  return (
    <Popover
      opened={props.isOpen}
      onChange={(opened) => !opened && props.isOpen && props.onClose()}
      closeOnEscape={false}
      position="bottom-start"
      width={272}
      withinPortal={typeof document !== "undefined"}
      zIndex={Z_INDEX.popover}
      middlewares={{ flip: true, shift: { padding: 12 } }}
      shadow="lg"
    >
      <Popover.Target>
        <Button
          type="button"
          variant={props.hasValue ? "light" : "default"}
          size="sm"
          aria-expanded={props.isOpen}
          onClick={() => props.onToggle(dim)}
          rightSection={
            <span aria-hidden="true" className="text-xs text-[var(--tc-muted)]">
              ▾
            </span>
          }
        >
          {t(props.chip.i18nKey)}
        </Button>
      </Popover.Target>
      <ChipFilterPopoverBody
        dim={dim}
        i18nKey={props.chip.i18nKey}
        chipOperator={props.chipOperator}
        chipDraft={props.chipDraft}
        chipPopoverRef={props.chipPopoverRef}
        onOperatorChange={props.onOperatorChange}
        onDraftChange={props.onDraftChange}
        onClear={props.onClear}
        onCommit={props.onCommit}
      />
    </Popover>
  );
}

function DateRangeTrigger({
  dateRange,
  dateOpen,
  onToggle,
  onChange,
  onClose,
}: {
  dateRange: DateRangeValue;
  dateOpen: boolean;
  onToggle: () => void;
  onChange: (value: DateRangeValue) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dateText = formatDateRangeText(dateRange);
  return (
    <div className="relative ml-auto">
      <Button
        type="button"
        variant="default"
        size="sm"
        w={170}
        justify="space-between"
        fw={400}
        aria-label={`${t("report.create.calendar")}: ${dateText}`}
        aria-expanded={dateOpen}
        onClick={onToggle}
        rightSection={<Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />}
      >
        <span className="truncate">{dateText}</span>
      </Button>
      {dateOpen && (
        <DateRange ariaLabel={t("report.create.calendar")} value={dateRange} onChange={onChange} onClose={onClose} />
      )}
    </div>
  );
}

/**
 * Renders the quick-filter dimension chips and DateRange selector bar for CreateReport.
 */
function useChipPopoverState(
  filters: ReportFilters,
  onDateOpenChange: (open: boolean) => void,
  onApplyFilters: (next: ReportFilters) => void,
) {
  const [openChip, setOpenChip] = useState<FilterableDim | null>(null);
  const [chipDraft, setChipDraft] = useState("");
  const [chipOperator, setChipOperator] = useState<ReportFilterOperator>("eq");
  const chipContainerRef = useRef<HTMLDivElement>(null);
  const chipPopoverRef = useRef<HTMLDivElement>(null);

  const toggleChip = (dim: FilterableDim) => {
    if (openChip === dim) return setOpenChip(null);
    onDateOpenChange(false);
    setOpenChip(dim);
    const parsed = splitReportFilter(filters[dim]);
    setChipOperator(parsed.op);
    setChipDraft(parsed.value);
  };

  useEscapeLayer(() => setOpenChip(null), Boolean(openChip));

  useEffect(() => {
    if (!openChip) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (chipContainerRef.current?.contains(target) || chipPopoverRef.current?.contains(target)) return;
      setOpenChip(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openChip]);

  const commitChip = () => {
    if (!openChip) return;
    const next = { ...filters };
    const trimmed = chipDraft.trim();
    if (trimmed) next[openChip] = encodeReportFilter(chipOperator, trimmed);
    else delete next[openChip];
    onApplyFilters(next);
    setOpenChip(null);
  };

  return {
    openChip,
    setOpenChip,
    chipDraft,
    setChipDraft,
    chipOperator,
    setChipOperator,
    chipContainerRef,
    chipPopoverRef,
    toggleChip,
    commitChip,
  };
}

export function ReportChipsBar({
  filters,
  draftRumOnly,
  hasAeOnlyDraft,
  dateRange,
  dateOpen,
  onDateOpenChange,
  onDateRangeChange,
  onApplyFilters,
}: ReportChipsBarProps) {
  const {
    openChip,
    setOpenChip,
    chipDraft,
    setChipDraft,
    chipOperator,
    setChipOperator,
    chipContainerRef,
    chipPopoverRef,
    toggleChip,
    commitChip,
  } = useChipPopoverState(filters, onDateOpenChange, onApplyFilters);

  return (
    <div ref={chipContainerRef} className="flex flex-wrap items-center gap-2">
      {CHIPS.map((chip) => {
        const isDisabled =
          Boolean(chip.disabled) ||
          !chip.dim ||
          (draftRumOnly && !isRumCompatibleFilterDim(chip.dim)) ||
          (hasAeOnlyDraft && (chip.dim === "rumHost" || chip.dim === "rumPath"));
        return (
          <ChipFilterItem
            key={chip.i18nKey}
            chip={chip}
            isDisabled={isDisabled}
            isOpen={openChip === chip.dim}
            hasValue={Boolean(chip.dim && filters[chip.dim])}
            chipOperator={chipOperator}
            chipDraft={chipDraft}
            chipPopoverRef={chipPopoverRef}
            onToggle={toggleChip}
            onClose={() => setOpenChip(null)}
            onOperatorChange={setChipOperator}
            onDraftChange={setChipDraft}
            onClear={(dim) => {
              setChipDraft("");
              const next = { ...filters };
              delete next[dim];
              onApplyFilters(next);
              setOpenChip(null);
            }}
            onCommit={commitChip}
          />
        );
      })}
      <DateRangeTrigger
        dateRange={dateRange}
        dateOpen={dateOpen}
        onToggle={() => {
          setOpenChip(null);
          onDateOpenChange(!dateOpen);
        }}
        onChange={onDateRangeChange}
        onClose={() => onDateOpenChange(false)}
      />
    </div>
  );
}
