/**
 * @module web/src/pages/trends/TrendsDateTrigger
 * Mantine Button trigger and DateRange popover for the Trends header.
 */
import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";
import DateRange, { type DateRangeValue } from "../../components/DateRange";
import { Icon } from "../../components/icons";
import { isoToDateTimeLocal } from "../../lib/calendar";
import { RANGES, rangeLabel } from "../../lib/report";

/**
 * Props for {@link TrendsDateTrigger}.
 */
export interface TrendsDateTriggerProps {
  dateValue: DateRangeValue;
  dateOpen: boolean;
  setDateOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  onChange: (value: DateRangeValue) => void;
}

/**
 * Renders the Trends date-range picker button and dropdown popover.
 */
export function TrendsDateTrigger({ dateValue, dateOpen, setDateOpen, onChange }: TrendsDateTriggerProps) {
  const { t } = useTranslation();
  const dateText =
    dateValue.kind === "custom"
      ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
      : rangeLabel(dateValue.key, RANGES.find((range) => range.key === dateValue.key)?.label ?? "");

  return (
    <div className="relative">
      <Button
        type="button"
        variant="default"
        aria-label={
          dateText
            ? `${t("trends.timeRange", { defaultValue: "Time range" })}: ${dateText}`
            : t("trends.timeRange", { defaultValue: "Time range" })
        }
        className="w-[190px] justify-between font-normal"
        classNames={{ inner: "w-full justify-between", label: "truncate" }}
        aria-expanded={dateOpen}
        rightSection={<Icon name="chevron" width={14} height={14} className="shrink-0 text-[var(--tc-muted)]" />}
        onClick={() => setDateOpen((open) => !open)}
      >
        {dateText}
      </Button>
      {dateOpen && (
        <DateRange
          ariaLabel={t("trends.timeRange", { defaultValue: "Time range" })}
          value={dateValue}
          onChange={onChange}
          onClose={() => setDateOpen(false)}
        />
      )}
    </div>
  );
}
