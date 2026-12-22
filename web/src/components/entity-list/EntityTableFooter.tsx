/**
 * @module web/src/components/entity-list/EntityTableFooter
 * Empty-state actions, pagination footer, totals row, and selection summary for EntityListTable.
 */
import { Link } from "react-router";
import { Button, Group, NumberInput, Pagination, Text } from "@mantine/core";

import StackedSelect from "../StackedSelect";
import {
  clearCampaignListFilters,
  fromRowPage,
  hasActiveCampaignListFilters,
  type CampaignListState,
} from "../../lib/campaign-list-state";
import type { EntityConfig, EntityName } from "../../lib/entities";
import { metricTone, totalsText } from "../../lib/entity-metrics";
import type { ListColumn } from "../../lib/entity-ui";
import i18n from "../../lib/i18n";
import { createPrefetchHandlers } from "../../lib/prefetch";
import type { ReportRow } from "../../lib/report";
import { L } from "../../lib/ui-label";

import { PAGE_SIZE_OPTIONS, entityTr, type EntityUiSpec } from "./types";

/** Props for `EntityEmptyActions`. */
export interface EntityEmptyActionsProps {
  name: EntityName;
  config: EntityConfig;
  ui: EntityUiSpec;
  writable: boolean;
  urlState: CampaignListState;
  writeSearch: (next: string) => void;
  writeListState: (patch: Partial<CampaignListState>, options?: { replace?: boolean }) => void;
  clearSelection: () => void;
}

/**
 * Renders empty-state filter reset and create actions when no rows match.
 */
export function EntityEmptyActions({
  name,
  config,
  ui,
  writable,
  urlState,
  writeSearch,
  writeListState,
  clearSelection,
}: EntityEmptyActionsProps) {
  const hasFilters = hasActiveCampaignListFilters(urlState);
  if (!hasFilters && !writable) return null;
  return (
    <Group gap="xs" wrap="wrap" data-testid={`${name}-empty-actions`}>
      {hasFilters && (
        <>
          <Text size="xs" c="dimmed">
            {L("No records match the current filters.")}
          </Text>
          <Button
            size="xs"
            variant="default"
            data-testid={`${name}-empty-clear-filters`}
            onClick={() => {
              writeListState(clearCampaignListFilters(urlState));
              writeSearch("");
              clearSelection();
            }}
          >
            {L("Clear filters")}
          </Button>
        </>
      )}
      {writable && (
        <Button
          component={Link}
          to={`${config.path}/new`}
          size="xs"
          variant="light"
          data-testid={`${name}-empty-create`}
        >
          {L(ui.createLabel)}
        </Button>
      )}
    </Group>
  );
}

type EntityPageJumpProps = {
  pages: number;
  jumpValue: string;
  setJumpValue: (value: string) => void;
  goToPage: (next: number, mark?: boolean) => void;
  applyJump: () => void;
};

function EntityPageJump({ pages, jumpValue, setJumpValue, goToPage, applyJump }: EntityPageJumpProps) {
  return (
    <Group gap="xs" wrap="nowrap" data-testid="page-jump">
      <Text size="xs" style={{ color: "var(--tc-text-muted)" }}>
        {L("Go to page")}
      </Text>
      <NumberInput
        aria-label={L("Jump to page")}
        data-testid="page-jump-input"
        min={1}
        max={pages}
        w={64}
        size="xs"
        value={jumpValue === "" || Number.isNaN(Number(jumpValue)) ? "" : Number(jumpValue)}
        onChange={(value) => setJumpValue(value == null ? "" : String(value))}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            applyJump();
          } else if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            goToPage(event.key === "Home" ? 0 : pages - 1);
            setJumpValue("");
          }
        }}
      />
      <Button size="xs" variant="default" data-testid="page-jump-go" onClick={applyJump}>
        {L("Go")}
      </Button>
    </Group>
  );
}

/** Props for `EntityPaginationFooter`. */
export interface EntityPaginationFooterProps extends EntityPageJumpProps {
  name: EntityName;
  offersReadable: boolean;
  total: number;
  page: number;
  pageSize: number;
  exportBusy: boolean;
  writeListState: (patch: Partial<CampaignListState>, options?: { replace?: boolean }) => void;
  prefetchPage: (targetPage: number) => void;
  clearSelection: () => void;
  onExportCsv: () => Promise<void>;
}

/**
 * Renders page-size selector, pagination controls, page jump input, and CSV export button.
 */
export function EntityPaginationFooter(props: EntityPaginationFooterProps) {
  const {
    name,
    offersReadable,
    total,
    pages,
    page,
    pageSize,
    exportBusy,
    writeListState,
    goToPage,
    prefetchPage,
    clearSelection,
    onExportCsv,
  } = props;
  const controlLabels: Record<string, [string, string, number]> = {
    first: ["common.firstPage", "First page", 0],
    last: ["common.lastPage", "Last page", Math.max(0, pages - 1)],
    previous: ["common.previousPage", "Previous page", page - 1],
    next: ["common.nextPage", "Next page", page + 1],
  };

  return (
    <Group justify="space-between" align="center" wrap="wrap" gap="sm" data-testid={`${name}-pagination`}>
      <Group gap="xs" align="center" wrap="wrap">
        <div data-testid={`${name}-page-size`}>
          <StackedSelect
            size="xs"
            aria-label={L("Rows")}
            data={PAGE_SIZE_OPTIONS.map(String)}
            value={String(pageSize)}
            onChange={(value) => {
              if (!value) return;
              writeListState({ size: Number(value), page: 0 });
              clearSelection();
            }}
            w={82}
          />
        </div>
        <Text size="xs" data-testid="page-range">
          {total === 0
            ? ""
            : `${Math.min(total, page * pageSize + 1)} - ${Math.min(total, (page + 1) * pageSize)} ${L("of")} ${total}`}
        </Text>
      </Group>
      <Pagination
        className="tc-pagination"
        total={Math.max(1, pages)}
        value={Math.min(page + 1, Math.max(1, pages))}
        onChange={(value) => goToPage(fromRowPage(value))}
        withEdges
        withControls
        getControlProps={(control) => {
          const [key, fallback, target] = controlLabels[control] ?? controlLabels.next;
          return {
            "aria-label": i18n.t(key, { defaultValue: fallback }),
            ...createPrefetchHandlers(() => prefetchPage(target)),
          };
        }}
      />
      {total > 0 && (
        <Text size="xs" data-testid="page-total" style={{ color: "var(--tc-text-muted)" }}>
          {Math.min(page + 1, pages)} / {pages}
        </Text>
      )}
      {total > 0 && pages > 1 && <EntityPageJump {...props} />}
      <Button
        size="xs"
        variant="default"
        ml="auto"
        data-testid={`${name}-export`}
        loading={exportBusy}
        disabled={!offersReadable}
        onClick={() => void onExportCsv()}
      >
        {L("Export")}
      </Button>
    </Group>
  );
}

/** Props for `EntityTableFooterSummary`. */
export interface EntityTableFooterSummaryProps {
  name: EntityName;
  metricColumns: ListColumn[];
  statsLoading: boolean;
  totals: ReportRow[];
  totalsReady: boolean;
  selectedCount: number;
  clearSelection: () => void;
}

function totalsToneClass(metric: ListColumn["metric"], totals: ReportRow[]): string {
  if (metric !== "profit" && metric !== "roi") return "";
  const sumProfit = totals.reduce((acc, row) => acc + (row.profit ?? 0), 0);
  if (metric === "profit") return metricTone("profit", sumProfit);
  const sumCost = totals.reduce((acc, row) => acc + (row.cost ?? 0), 0);
  return sumCost > 0 ? metricTone("roi", sumProfit / sumCost) : "";
}

/**
 * Renders the totals summary row and selected-count clear action below the table.
 */
export function EntityTableFooterSummary({
  name,
  metricColumns,
  statsLoading,
  totals,
  totalsReady,
  selectedCount,
  clearSelection,
}: EntityTableFooterSummaryProps) {
  return (
    <>
      <Group gap="md" wrap="wrap" data-testid={`${name}-totals`} aria-busy={statsLoading}>
        <Text size="xs" fw={700}>
          Σ
        </Text>
        {metricColumns.map((column) => {
          const text = column.metric && totalsReady ? (totalsText(column.metric, totals) ?? "—") : "—";
          const tone = totalsReady ? totalsToneClass(column.metric, totals) : "";
          return (
            <Text size="xs" key={column.key}>
              <Text span>{L(column.label)}: </Text>
              <Text span className={tone || undefined}>
                {text}
              </Text>
            </Text>
          );
        })}
      </Group>

      <Group justify="space-between">
        <Text size="xs">
          {selectedCount} {L("selected")}
        </Text>
        <Button
          size="xs"
          variant="subtle"
          disabled={selectedCount === 0}
          onClick={clearSelection}
          data-testid={`${name}-mantine-clear-selection`}
        >
          {entityTr("entityList.clearSelection", "Clear selection")}
        </Button>
      </Group>
    </>
  );
}
