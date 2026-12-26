/**
 * @module web/src/components/entity-list/EntityListToolbar
 * Single-row PageHeader with inline search, filter controls, date range picker, column popover, and actions.
 */
import { useState } from "react";
import { Link } from "react-router";
import { ActionIcon, Button, Checkbox, Group, TextInput, Tooltip } from "@mantine/core";

import CampaignQuickLaunchModal from "../../components/CampaignQuickLaunchModal";
import DateRange, { type DateRangeValue } from "../../components/DateRange";
import FlowFavouriteFilter from "../../components/FlowFavouriteFilter";
import { useHelp } from "../../components/HelpPanel";
import { Icon } from "../../components/icons";
import PageHeader from "../../components/PageHeader";
import StackedSelect from "../StackedSelect";
import { customRangeToQueryValues } from "../../lib/calendar";
import type { CampaignListState } from "../../lib/campaign-list-state";
import type { EntityConfig, EntityName, EntityRow } from "../../lib/entities";
import { entityHelpTopic } from "../../lib/help";
import i18n from "../../lib/i18n";
import { L } from "../../lib/ui-label";

import { EntityColumnsPopover, type EntityColumnsPopoverProps } from "./EntityColumnsPopover";
import { EntityFiltersResetButton } from "./EntityFiltersResetButton";
import type { EntityUiSpec } from "./types";

/** Props for `EntityListToolbar`. */
export interface EntityListToolbarProps {
  name: EntityName;
  config: EntityConfig;
  ui: EntityUiSpec;
  writable: boolean;
  importBusy: boolean;
  onImportCsvClick: () => void;
  dateOpen: boolean;
  setDateOpen: React.Dispatch<React.SetStateAction<boolean>>;
  dateValue: DateRangeValue;
  rangeLabel: string;
  refreshing: boolean;
  onRefresh: () => void;
  search: string;
  writeSearch: (next: string) => void;
  state: string | null;
  group: string | null;
  source: string | null;
  network: string | null;
  landing: string | null;
  withClicks: boolean;
  writeWithClicks: (next: boolean) => void;
  favouriteOnly: boolean;
  writeFavouriteOnly: (next: boolean) => void;
  groupsData: EntityRow[] | undefined;
  sourcesData: EntityRow[] | undefined;
  networksData: EntityRow[] | undefined;
  writeListState: (patch: Partial<CampaignListState>, options?: { replace?: boolean }) => void;
  clearSelection: () => void;
  columnsPopoverProps: EntityColumnsPopoverProps;
}

function EntityDateRangeControl({
  name,
  dateOpen,
  setDateOpen,
  dateValue,
  rangeLabel,
  writeListState,
  clearSelection,
}: Pick<
  EntityListToolbarProps,
  "name" | "dateOpen" | "setDateOpen" | "dateValue" | "rangeLabel" | "writeListState" | "clearSelection"
>) {
  return (
    <div className="relative">
      <Button
        size="xs"
        variant="default"
        className="tc-entity-date-btn"
        data-testid={`${name}-date-range`}
        title={rangeLabel}
        aria-expanded={dateOpen}
        onClick={() => setDateOpen((value) => !value)}
      >
        <span className="tc-entity-date-label">{rangeLabel}</span>
      </Button>
      {dateOpen && (
        <DateRange
          ariaLabel={i18n.t("common.timeRange", { defaultValue: "Time range" })}
          value={dateValue}
          onChange={(value) => {
            if (value.kind === "custom") {
              const custom = customRangeToQueryValues(value.range);
              writeListState({ since: custom.since, until: custom.until, page: 0 });
            } else {
              writeListState({ range: value.key, since: "", until: "", page: 0 });
            }
            setDateOpen(false);
            clearSelection();
          }}
          onClose={() => setDateOpen(false)}
        />
      )}
    </div>
  );
}

function EntityHeaderRightTools(props: EntityListToolbarProps) {
  const { name, config, ui, writable, importBusy, onImportCsvClick, refreshing, onRefresh, columnsPopoverProps } =
    props;
  const help = useHelp();
  const [quickLaunchOpen, setQuickLaunchOpen] = useState(false);
  return (
    <Group gap="xs" align="center" wrap="wrap" justify="flex-end" className="tc-entity-tools">
      {writable && (
        <span data-testid="object-create">
          <Button component={Link} to={`${config.path}/new`} size="sm" variant="filled" data-testid={`${name}-create`}>
            {L(ui.createLabel)}
          </Button>
        </span>
      )}
      {name === "campaigns" && writable && (
        <>
          <Button
            size="sm"
            variant="light"
            data-testid="campaigns-quick-launch"
            onClick={() => setQuickLaunchOpen(true)}
          >
            快速开跑
          </Button>
          <CampaignQuickLaunchModal open={quickLaunchOpen} onClose={() => setQuickLaunchOpen(false)} />
        </>
      )}
      {ui.range && <EntityDateRangeControl {...props} />}
      {name === "offers" && writable && (
        <Button
          size="xs"
          variant="default"
          data-testid={`${name}-import-csv`}
          loading={importBusy}
          onClick={onImportCsvClick}
        >
          {L("Import CSV")}
        </Button>
      )}
      {ui.groups && (
        <span data-testid="groups-link">
          <Button component={Link} to="/groups" size="xs" variant="default" data-testid={`${name}-groups`}>
            {L("Groups")}
          </Button>
        </span>
      )}
      <Tooltip withinPortal label={L("Refresh")}>
        <ActionIcon
          variant="default"
          size={30}
          aria-label={L("Refresh")}
          data-testid={`${name}-refresh`}
          loading={refreshing}
          onClick={onRefresh}
        >
          <Icon name="refresh" width={15} height={15} />
        </ActionIcon>
      </Tooltip>
      <EntityColumnsPopover {...columnsPopoverProps} />
      <Button size="xs" variant="subtle" data-testid={`${name}-help`} onClick={() => help.open(entityHelpTopic(name))}>
        {L("Help")}
      </Button>
    </Group>
  );
}

function getFilterOptions(
  filter: EntityUiSpec["filters"][number],
  groupsData: EntityRow[] | undefined,
  sourcesData: EntityRow[] | undefined,
  networksData: EntityRow[] | undefined,
) {
  if (filter.key === "state") {
    return (filter.options ?? []).map((option) => ({
      value: option,
      label: i18n.t(`state.${option}`, { defaultValue: option }),
    }));
  }
  if (filter.key === "group") {
    return (groupsData ?? []).map((row) => ({ value: String(row.name), label: String(row.name) }));
  }
  if (filter.key === "source") {
    return (sourcesData ?? []).map((row) => ({ value: String(row.id), label: String(row.name ?? row.id) }));
  }
  if (filter.key === "network") {
    return (networksData ?? []).map((row) => ({ value: String(row.id), label: String(row.name ?? row.id) }));
  }
  return [];
}

function EntityFilterSelect({
  name,
  filter,
  value,
  groupsData,
  sourcesData,
  networksData,
  writeListState,
  clearSelection,
}: {
  name: EntityName;
  filter: EntityUiSpec["filters"][number];
  value: string | null;
  groupsData: EntityRow[] | undefined;
  sourcesData: EntityRow[] | undefined;
  networksData: EntityRow[] | undefined;
  writeListState: (patch: Partial<CampaignListState>, options?: { replace?: boolean }) => void;
  clearSelection: () => void;
}) {
  const widthClass =
    filter.key === "network"
      ? "tc-entity-filter-input--wide"
      : filter.key === "group" || filter.key === "source"
        ? "tc-entity-filter-input--mid"
        : "";
  const setValue = (next: string | null) => {
    const patch: Partial<CampaignListState> = { page: 0 };
    if (filter.key === "state") patch.state = next ?? "";
    else if (filter.key === "group") patch.group = next ?? "";
    else if (filter.key === "source") patch.source = next ?? "";
    else if (filter.key === "network") patch.network = next ?? "";
    else return;
    writeListState(patch);
    clearSelection();
  };

  return (
    <div data-testid={`${name}-filter-${filter.key}`} className="tc-entity-filter">
      <StackedSelect
        size="xs"
        className={`tc-entity-filter-input ${widthClass}`.trim()}
        aria-label={L(filter.label)}
        placeholder={L(filter.label)}
        clearable
        searchable={filter.key !== "state"}
        value={value}
        onChange={setValue}
        data={getFilterOptions(filter, groupsData, sourcesData, networksData)}
      />
    </div>
  );
}

function EntityExtraFilters({
  name,
  landing,
  withClicks,
  writeWithClicks,
  writeListState,
  clearSelection,
}: Pick<
  EntityListToolbarProps,
  "name" | "landing" | "withClicks" | "writeWithClicks" | "writeListState" | "clearSelection"
>) {
  return (
    <>
      {name === "sources" && (
        <div data-testid={`${name}-filter-clicks`}>
          <Checkbox
            size="xs"
            label={L("With clicks")}
            checked={withClicks}
            onChange={(event) => {
              const next = event.currentTarget.checked;
              writeWithClicks(next);
              writeListState({ clicks: next ? "1" : undefined, page: 0 });
              clearSelection();
            }}
          />
        </div>
      )}
      {name === "offers" && landing && (
        <Group gap={4} wrap="nowrap" data-testid={`${name}-filter-landing`}>
          <Button
            size="xs"
            variant="light"
            rightSection={<Icon name="close" width={14} height={14} />}
            aria-label={i18n.t("ui.clearLandingFilter", {
              defaultValue: `Clear landing filter {{landing}}`,
              landing,
            })}
            data-testid={`${name}-filter-landing-clear`}
            onClick={() => {
              writeListState({ landing: undefined, page: 0 });
              clearSelection();
            }}
          >
            {L("Landing")}: {landing}
          </Button>
        </Group>
      )}
    </>
  );
}

/**
 * Renders the entity list single-row PageHeader with inline filters, search, and right-aligned actions.
 */
export function EntityListToolbar(props: EntityListToolbarProps) {
  const {
    name,
    config,
    ui,
    search,
    writeSearch,
    state,
    group,
    source,
    network,
    favouriteOnly,
    writeFavouriteOnly,
    groupsData,
    sourcesData,
    networksData,
    writeListState,
    clearSelection,
  } = props;
  const filterValues: Record<string, string | null> = { state, group, source, network };

  return (
    <PageHeader
      title={L(config.title)}
      className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2"
      titleClassName="!mb-0 shrink-0"
      actions={<EntityHeaderRightTools {...props} />}
    >
      <Group gap="xs" align="center" wrap="wrap">
        {ui.filters
          .filter((filter) => filter.enabled)
          .map((filter) => (
            <EntityFilterSelect
              key={filter.key}
              name={name}
              filter={filter}
              value={filterValues[filter.key] ?? null}
              groupsData={groupsData}
              sourcesData={sourcesData}
              networksData={networksData}
              writeListState={writeListState}
              clearSelection={clearSelection}
            />
          ))}
        {name === "flows" && (
          <div data-testid={`${name}-filter-favourite`}>
            <FlowFavouriteFilter
              value={favouriteOnly}
              onChange={(next) => {
                writeFavouriteOnly(next);
                writeListState({ favourite: next ? "1" : undefined, page: 0 });
                clearSelection();
              }}
            />
          </div>
        )}
        <div data-testid={`${name}-search`} className="tc-entity-search">
          <TextInput
            size="xs"
            className="tc-entity-search-input"
            aria-label={L("Search")}
            placeholder={L("Search")}
            value={search}
            onChange={(event) => {
              const next = event.currentTarget.value;
              writeSearch(next);
              writeListState({ q: next.slice(0, 100), page: 0 }, { replace: true });
              clearSelection();
            }}
          />
        </div>
        <EntityExtraFilters {...props} />
        <EntityFiltersResetButton {...props} />
      </Group>
    </PageHeader>
  );
}
