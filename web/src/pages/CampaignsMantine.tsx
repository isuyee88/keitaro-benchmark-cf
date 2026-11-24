// CampaignsMantine.tsx —— Mantine 9 + Mantine DataTable 迁移竖切（新路由，不动旧 /campaigns）。
// 目标：验证服务端分页（首/末页/页码/页大小）、吸顶表头、冻结名称列、列宽拖拽、
// 名称全文 + 复制链接/报表/复制三动作；通过后再切主路由并迁移其余表格。
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  MantineProvider,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { DataTable, type DataTableColumn, type DataTableSortStatus } from "mantine-datatable";


import "@mantine/core/styles.layer.css";
import "mantine-datatable/styles.layer.css";
import "./CampaignsMantine.css";

import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import { Icon } from "../components/icons";
import { csvCell } from "../lib/csv";
import { ENTITY_UI, type ListColumn } from "../lib/entity-ui";
import { metricText, totalsText } from "../lib/entity-metrics";
import { downloadCsvAndRecord } from "../lib/exports";
import { createEntity, createTrackingLink, listEntitiesPage, type EntityRow } from "../lib/entities";
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
import { fromRowPage, parseCampaignListState, toRowPage, writeCampaignListState } from "../lib/campaign-list-state";
import { RANGES, fetchDimensionReport, presetRange, type ReportRow } from "../lib/report";

const PAGE_SIZE_OPTIONS = [25, 50, 100, 250];
const SORTABLE = new Set(["id", "name", "cost"]);

function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 48em)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 48em)");
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return narrow;
}

function useTcColorScheme(): "light" | "dark" {
  const read = () =>
    (document.documentElement.dataset.theme ?? "").startsWith("dark") ? ("dark" as const) : ("light" as const);
  const [scheme, setScheme] = useState<"light" | "dark">(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setScheme(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return scheme;
}


function CampaignNameActions({
  row,
  onDuplicate,
  duplicateBusy,
}: {
  row: EntityRow;
  onDuplicate: (row: EntityRow) => void;
  duplicateBusy: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const active = row.state === "active";
  const id = String(row.id);

  const copyLink = async () => {
    setCopyError(null);
    try {
      const link = await createTrackingLink(id);
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch (error) {
      setCopyError((error as Error).message);
    }
  };

  return (
    <Group gap={2} wrap="nowrap" className="tc-name-actions">
      <Tooltip label={copyError ?? (active ? (copied ? "已复制" : "复制 Campaign 链接") : "Campaign 未激活，无法签发链接")}>
        <ActionIcon
          size="sm"
          variant="subtle"
          color={copyError ? "red" : "gray"}
          aria-label={`复制链接 ${id}`}
          data-testid={`row-link-${id}`}
          disabled={!active}
          onClick={() => void copyLink()}
        >
          <Icon name="link" width={15} height={15} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label="查看报表">
        <ActionIcon
          size="sm"
          variant="subtle"
          color="gray"
          component={Link}
          to={`/reports/create?dim=campaignId&value=${encodeURIComponent(id)}`}
          aria-label={`报表 ${id}`}
          data-testid={`row-report-${id}`}
        >
          <Icon name="reports" width={15} height={15} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label={duplicateBusy ? "复制中…" : "复制 Campaign"}>
        <ActionIcon
          size="sm"
          variant="subtle"
          color="gray"
          aria-label={`复制 ${id}`}
          data-testid={`row-duplicate-${id}`}
          loading={duplicateBusy}
          onClick={() => onDuplicate(row)}
        >
          <Icon name="copy" width={15} height={15} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

export default function CampaignsMantine() {
  const scheme = useTcColorScheme();
  const narrow = useIsNarrow();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [init] = useState(() =>
    parseCampaignListState(params, { sorts: SORTABLE, sizes: PAGE_SIZE_OPTIONS, states: ["active", "inactive"] }),
  );
  const [search, setSearch] = useState(init.q);
  const deferredSearch = useDeferredValue(search);
  const [state, setState] = useState<string | null>(init.state || null);
  const [group, setGroup] = useState<string | null>(init.group || null);
  const [source, setSource] = useState<string | null>(init.source || null);
  const [page, setPage] = useState(init.page);
  const [pageSize, setPageSize] = useState(init.size);
  const [sort, setSort] = useState(init.sort);
  const [order, setOrder] = useState<"asc" | "desc">(init.order);
  const [dateValue, setDateValue] = useState<DateRangeValue>(() => {
    const custom = customRangeFromQueryValues(init.since, init.until);
    return custom ? { kind: "custom", range: custom } : { kind: "preset", key: presetRange(init.range) ?? "24h" };
  });
  const [dateOpen, setDateOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [duplicateBusyId, setDuplicateBusyId] = useState<string | null>(null);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);

  useEffect(() => {
    const custom = dateValue.kind === "custom" ? customRangeToQueryValues(dateValue.range) : { since: "", until: "" };
    setParams(
      (prev) =>
        writeCampaignListState(prev, {
          q: search,
          state: state ?? "",
          group: group ?? "",
          source: source ?? "",
          page,
          size: pageSize,
          sort,
          order,
          range: dateValue.kind === "preset" ? dateValue.key : init.range,
          since: custom.since,
          until: custom.until,
        }),
      { replace: true },
    );
  }, [search, state, group, source, page, pageSize, sort, order, dateValue, init.range, setParams]);

  const listQ = useQuery({
    queryKey: ["mantine-campaigns", { deferredSearch, state, group, source, page, pageSize, sort, order }],
    queryFn: ({ signal }) =>
      listEntitiesPage("campaigns", {
        limit: pageSize,
        offset: page * pageSize,
        search: deferredSearch.trim() || undefined,
        state: state || undefined,
        group: group || undefined,
        source: source || undefined,
        sort,
        order,
        signal,
      }),
    placeholderData: (prev) => prev,
    retry: false,
  });

  const sourcesQ = useQuery({
    queryKey: ["mantine-sources"],
    queryFn: () => listEntitiesPage("sources", { limit: 250, sort: "id", order: "asc" }),
    staleTime: 60_000,
  });
  const groupsQ = useQuery({
    queryKey: ["mantine-groups"],
    queryFn: () => listEntitiesPage("groups", { limit: 250, sort: "id", order: "asc" }),
    staleTime: 60_000,
  });
  const flowsQ = useQuery({
    queryKey: ["mantine-flows"],
    queryFn: () => listEntitiesPage("flows", { limit: 250, sort: "id", order: "asc" }),
    staleTime: 60_000,
  });

  const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);
  const statsQ = useQuery({
    queryKey: ["mantine-campaign-stats", since, until],
    queryFn: () => fetchDimensionReport("campaignId", since, { metrics: true, untilIso: until }),
    staleTime: 30_000,
    retry: false,
  });
  const stats = useMemo(() => {
    const map = new Map<string, ReportRow>();
    for (const row of statsQ.data ?? []) map.set(row.name, row);
    return map;
  }, [statsQ.data]);

  const sourceNames = useMemo(
    () => new Map((sourcesQ.data?.rows ?? []).map((row) => [String(row.id), String(row.name ?? row.id)])),
    [sourcesQ.data],
  );
  const flowCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const flow of flowsQ.data?.rows ?? []) {
      const campaignId = String(flow.campaign_id ?? "");
      if (campaignId) map.set(campaignId, (map.get(campaignId) ?? 0) + 1);
    }
    return map;
  }, [flowsQ.data]);

  const rows = listQ.data?.rows ?? [];
  const total = listQ.data?.total ?? 0;
  const selectedRecords = rows.filter((row) => selected.includes(String(row.id)));
  const rangeLabel =
    dateValue.kind === "custom"
      ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
      : (RANGES.find((entry) => entry.key === dateValue.key)?.label ?? "Today");

  const resetPage = () => setPage(0);

  const duplicate = async (row: EntityRow) => {
    setDuplicateBusyId(String(row.id));
    setDuplicateError(null);
    try {
      const payload: Record<string, unknown> = { ...row };
      delete payload.id;
      delete payload.created_at;
      delete payload.updated_at;
      payload.name = `${String(row.name ?? row.id)} (copy)`;
      await createEntity("campaigns", payload);
      await qc.invalidateQueries({ queryKey: ["mantine-campaigns"] });
    } catch (error) {
      setDuplicateError((error as Error).message || "duplicate failed");
    } finally {
      setDuplicateBusyId(null);
    }
  };

  const widthByKey: Record<string, number> = {
    id: 72,
    name: narrow ? 200 : 320,
    source: 150,
    flows: 84,
    clicks: 92,
    conversions: 88,
    cr: 92,
    revenue: 132,
    cost: 92,
    profit: 154,
    roi: 116,
    group: 140,
    uniques: 116,
    epc: 92,
    reportPayout: 104,
    sales: 82,
    leads: 82,
    rejected: 92,
    cpc: 82,
  };

  const visibleCampaignColumns = ENTITY_UI.campaigns.columns.filter((column) => column.defaultVisible !== false);
  const campaignCellText = (column: ListColumn, row: EntityRow): string => {
    if (column.kind === "id") return String(row.id);
    if (column.kind === "name") return String(row.name ?? row.id);
    if (column.kind === "count") {
      return flowsQ.error || flowsQ.isLoading ? "—" : String(flowCount.get(String(row.id)) ?? 0);
    }
    if (column.metric) return statsQ.error ? "—" : metricText(column.metric, stats.get(String(row.id)));
    switch (column.key) {
      case "source":
        return sourceNames.get(String(row.source_id ?? "")) ?? String(row.source ?? row.source_id ?? "—");
      case "group":
        return String(row.group_name ?? "—");
      default:
        return row[column.key] == null ? "—" : String(row[column.key]);
    }
  };

  const exportRow = (row: EntityRow) => {
    const head = visibleCampaignColumns.map((column) => csvCell(column.label)).join(",");
    const body = visibleCampaignColumns.map((column) => csvCell(campaignCellText(column, row))).join(",");
    downloadCsvAndRecord(`campaign-${row.id}.csv`, [head, body].join("\r\n"));
  };

  const columns: DataTableColumn<EntityRow>[] = visibleCampaignColumns.map((column) => ({
    accessor: column.key,
    title: column.label,
    width: widthByKey[column.key] ?? 110,
    textAlign: column.align === "right" ? "right" : undefined,
    sortable: SORTABLE.has(column.key),
    resizable: true,
    pinned: column.kind === "name" && !narrow ? "left" : undefined,
    render: (row) => {
      if (column.kind === "name") {
        const label = String(row.name ?? row.id);
        return (
          <Group gap={4} wrap="nowrap" className="tc-name-cell">
            <Link className="tc-link tc-campaign-name" to={`/campaigns/${row.id}`} title={label}>
              {label}
            </Link>
            <CampaignNameActions row={row} onDuplicate={duplicate} duplicateBusy={duplicateBusyId === String(row.id)} />
          </Group>
        );
      }
      if (column.kind === "count") {
        return flowsQ.error || flowsQ.isLoading ? "—" : String(flowCount.get(String(row.id)) ?? 0);
      }
      if (column.metric) {
        const text = statsQ.error ? "—" : metricText(column.metric, stats.get(String(row.id)));
        if (column.metric === "revenue" || column.metric === "profit" || column.metric === "roi") {
          const value = stats.get(String(row.id))?.[column.metric];
          const tone = value == null || value === 0 ? "" : value > 0 ? "tc-pos" : "tc-neg";
          return <span className={tone}>{text}</span>;
        }
        return text;
      }
      switch (column.key) {
        case "id":
          return String(row.id);
        case "source":
          return sourceNames.get(String(row.source_id ?? "")) ?? String(row.source ?? row.source_id ?? "—");
        case "group":
          return String(row.group_name ?? "—");
        default:
          return row[column.key] == null ? "—" : String(row[column.key]);
      }
    },
  }));

  const metricColumns = visibleCampaignColumns.filter((column) => column.metric);
  const totals = statsQ.data ?? [];
  const columnsWithActions: DataTableColumn<EntityRow>[] = [
    ...columns,
    {
      accessor: "__actions",
      title: "",
      width: 56,
      resizable: false,
      render: (row) => (
        <ActionIcon
          size="sm"
          variant="subtle"
          color="gray"
          aria-label={`导出 ${row.id}`}
          data-testid={`row-export-${row.id}`}
          onClick={() => exportRow(row)}
        >
          <Icon name="download" width={15} height={15} />
        </ActionIcon>
      ),
    },
  ];

  const sortStatus: DataTableSortStatus<EntityRow> = { columnAccessor: sort, direction: order };

  return (
    <MantineProvider forceColorScheme={scheme} theme={{ fontFamily: "inherit", primaryColor: "blue" }}>
      <Stack gap="sm" className="tc-mantine-page" data-testid="campaigns-page">
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={2}>Campaigns</Title>
            <Text size="xs" c="dimmed">
              Server pagination, sticky header, pinned name column, resizable columns.
            </Text>
          </div>
          <Badge variant="light">Mantine 9 · DataTable 9</Badge>
        </Group>

        <Group gap="xs" align="flex-end" wrap="wrap">
          <Button component={Link} to="/campaigns/new" data-testid="campaigns-create">
            Create
          </Button>
          <Button component={Link} to="/groups" variant="default" data-testid="campaigns-groups">
            Groups
          </Button>
          <div data-testid="campaigns-search">
            <TextInput
              label="Search"
              placeholder="Search campaigns"
              value={search}
              onChange={(event) => {
                setSearch(event.currentTarget.value);
                resetPage();
              }}
              w={200}
            />
          </div>
          <div data-testid="campaigns-filter-state">
            <Select
              label="State"
              placeholder="All states"
              clearable
              value={state}
              onChange={(value) => {
                setState(value);
                resetPage();
              }}
              data={[
                { value: "active", label: "active" },
                { value: "inactive", label: "inactive" },
              ]}
              w={130}
            />
          </div>
          <div data-testid="campaigns-filter-group">
            <Select
              label="Group"
              placeholder="All groups"
              clearable
              searchable
              value={group}
              onChange={(value) => {
                setGroup(value);
                resetPage();
              }}
              data={(groupsQ.data?.rows ?? []).map((row) => ({ value: String(row.name), label: String(row.name) }))}
              w={170}
            />
          </div>
          <div data-testid="campaigns-filter-source">
            <Select
              label="Source"
              placeholder="All sources"
              clearable
              searchable
              value={source}
              onChange={(value) => {
                setSource(value);
                resetPage();
              }}
              data={(sourcesQ.data?.rows ?? []).map((row) => ({ value: String(row.id), label: String(row.name ?? row.id) }))}
              w={200}
            />
          </div>
          <div data-testid="campaigns-page-size">
            <Select
              label="Rows"
              data={PAGE_SIZE_OPTIONS.map(String)}
              value={String(pageSize)}
              onChange={(value) => {
                if (!value) return;
                setPageSize(Number(value));
                resetPage();
              }}
              w={90}
            />
          </div>
          <div className="relative">
            <Button
              variant="default"
              data-testid="campaigns-date-range"
              aria-expanded={dateOpen}
              onClick={() => setDateOpen((value) => !value)}
            >
              {rangeLabel}
            </Button>
            {dateOpen && (
              <DateRange
                ariaLabel="时间范围"
                value={dateValue}
                onChange={(value) => {
                  setDateValue(value);
                  setDateOpen(false);
                  resetPage();
                }}
                onClose={() => setDateOpen(false)}
              />
            )}
          </div>
          <Button
            variant="default"
            data-testid="campaigns-refresh"
            loading={listQ.isFetching}
            onClick={() => void listQ.refetch()}
          >
            Refresh
          </Button>
          <Button variant="default" data-testid="campaigns-columns">
            Columns
          </Button>
          <Button variant="default" data-testid="campaigns-export">
            Export
          </Button>
        </Group>

        {listQ.error && (
          <Alert color="red" title="Campaigns failed to load">
            {(listQ.error as Error).message}
          </Alert>
        )}
        {duplicateError && (
          <Alert color="red" title="Duplicate failed" withCloseButton onClose={() => setDuplicateError(null)}>
            {duplicateError}
          </Alert>
        )}
        {statsQ.error && (
          <Alert color="yellow" title="Metrics unavailable">
            {(statsQ.error as Error).message}
          </Alert>
        )}

        <DataTable
          className="tc-mantine-table"
          data-testid="campaigns-table"
          records={rows}
          columns={columnsWithActions}
          idAccessor={(row) => String(row.id)}
          fetching={listQ.isFetching}
          height="calc(100dvh - 300px)"
          minHeight={420}
          highlightOnHover
          withTableBorder
          pinFirstColumn={false}
          storeColumnsKey={narrow ? "mantine.campaigns.columns.mobile" : "mantine.campaigns.columns"}
          sortStatus={sortStatus}
          onSortStatusChange={(status) => {
            setSort(String(status.columnAccessor));
            setOrder(status.direction);
            resetPage();
          }}
          page={toRowPage(page)}
          onPageChange={(next) => setPage(fromRowPage(next))}
          recordsPerPage={pageSize}
          totalRecords={total}
          paginationWithEdges
          paginationWithControls
          paginationText={({ from, to, totalRecords }) => `${from} - ${to} of ${totalRecords}`}
          selectedRecords={selectedRecords}
          onSelectedRecordsChange={(records) => {
            const pageIds = rows.map((row) => String(row.id));
            const kept = selected.filter((id) => !pageIds.includes(id));
            setSelected([...new Set([...kept, ...records.map((row) => String(row.id))])]);
          }}
          emptyState={<Text data-testid="campaigns-mantine-empty">No data</Text>}
          noRecordsText="No data"
        />

        <Group gap="md" wrap="wrap" data-testid="campaigns-totals">
          <Text size="xs" fw={700}>
            Σ
          </Text>
          {metricColumns.map((column) => (
            <Text size="xs" key={column.key}>
              <Text span c="dimmed">
                {column.label}:{" "}
              </Text>
              {column.metric && totals.length > 0 ? (totalsText(column.metric, totals) ?? "—") : "—"}
            </Text>
          ))}
        </Group>

        <Group justify="space-between">
          <Text size="xs" c="dimmed">
            {selected.length} selected
          </Text>
          <Button
            size="xs"
            variant="subtle"
            disabled={selected.length === 0}
            onClick={() => setSelected([])}
            data-testid="campaigns-mantine-clear-selection"
          >
            Clear selection
          </Button>
        </Group>
      </Stack>
    </MantineProvider>
  );
}