// CampaignsMantine.tsx —— Mantine 9 + Mantine DataTable 迁移竖切（新路由，不动旧 /campaigns）。
// 目标：验证服务端分页（首/末页/页码/页大小）、吸顶表头、冻结名称列、列宽拖拽、
// 名称全文 + 复制链接/报表/复制三动作；通过后再切主路由并迁移其余表格。
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  MantineProvider,
  Pagination,
  Paper,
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
import { useHelp } from "../components/HelpPanel";
import { Icon } from "../components/icons";
import { csvCell } from "../lib/csv";
import { ENTITY_UI, type ListColumn } from "../lib/entity-ui";
import { refreshEntityCache } from "../lib/entity-cache";
import { entityHelpTopic } from "../lib/help";
import { metricText, totalsText } from "../lib/entity-metrics";
import { L } from "../lib/ui-label";
import { downloadCsvAndRecord } from "../lib/exports";
import {
  bulkAssignGroup,
  createEntity,
  createTrackingLink,
  listAllEntities,
  listEntitiesPage,
  type EntityRow,
} from "../lib/entities";
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
import { fromRowPage, parseCampaignListState, writeCampaignListState } from "../lib/campaign-list-state";
import { RANGES, fetchDimensionReport, presetRange, type ReportRow } from "../lib/report";

const PAGE_SIZE_OPTIONS = [25, 50, 100, 250, 500, 1000];
const SORTABLE = new Set(["id", "name", "cost"]);
const COLUMN_STORAGE_KEY = "entity.columns.campaigns.v1";
const DEFAULT_VISIBLE_KEYS = ENTITY_UI.campaigns.columns
  .filter((column) => column.defaultVisible !== false)
  .map((column) => column.key);
const EXPORT_MAX_ROWS = 5000;
const EXPORT_PAGE_SIZE = 250;
const BULK_PAGE_SIZE = 200;

function loadVisibleColumns(): string[] {
  try {
    const raw = localStorage.getItem(COLUMN_STORAGE_KEY);
    if (!raw) return DEFAULT_VISIBLE_KEYS;
    const parsed: unknown = JSON.parse(raw);
    const keys = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { visible?: unknown }).visible)
        ? (parsed as { visible: unknown[] }).visible
        : null;
    if (!keys) return DEFAULT_VISIBLE_KEYS;
    const known = new Set(ENTITY_UI.campaigns.columns.map((column) => column.key));
    const valid = keys.filter((key): key is string => typeof key === "string" && known.has(key));
    return valid.length ? valid : DEFAULT_VISIBLE_KEYS;
  } catch {
    return DEFAULT_VISIBLE_KEYS;
  }
}

function saveVisibleColumns(visible: string[]): void {
  try {
    const raw = localStorage.getItem(COLUMN_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    localStorage.setItem(
      COLUMN_STORAGE_KEY,
      JSON.stringify({
        ...parsed,
        visible,
        order: Array.isArray(parsed.order) && parsed.order.length ? parsed.order : visible,
        widths: parsed.widths && typeof parsed.widths === "object" ? parsed.widths : {},
      }),
    );
  } catch {
    /* localStorage may be unavailable; current view stays usable. */
  }
}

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
      <Tooltip
        label={copyError ?? (active ? (copied ? "已复制" : "复制 Campaign 链接") : "Campaign 未激活，无法签发链接")}
      >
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
  useTranslation();
  const help = useHelp();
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
  const [visibleKeys, setVisibleKeys] = useState<string[]>(loadVisibleColumns);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const columnsButtonRef = useRef<HTMLButtonElement>(null);
  const [columnsPosition, setColumnsPosition] = useState({ top: 0, left: 0, maxHeight: 0 });
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selectAllBusy, setSelectAllBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{
    updated: number;
    failed: Array<{ id: string; reason: string }>;
    error?: string;
  } | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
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
    queryKey: [
      "entities",
      "campaigns",
      "mantine",
      { deferredSearch, state, group, source, page, pageSize, sort, order },
    ],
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
    queryFn: () => listAllEntities("sources", {}, { maxRows: 10_000 }),
    staleTime: 60_000,
  });
  const groupsQ = useQuery({
    queryKey: ["mantine-groups"],
    queryFn: () => listAllEntities("groups", {}, { maxRows: 10_000 }),
    staleTime: 60_000,
  });
  const flowsQ = useQuery({
    queryKey: ["mantine-flows"],
    queryFn: () => listAllEntities("flows", {}, { maxRows: 10_000 }),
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
    () => new Map((sourcesQ.data ?? []).map((row) => [String(row.id), String(row.name ?? row.id)])),
    [sourcesQ.data],
  );
  const flowCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const flow of flowsQ.data ?? []) {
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
      await refreshEntityCache(qc, "campaigns", [String(row.id)]);
      await qc.invalidateQueries({ queryKey: ["entities", "campaigns"] });
    } catch (error) {
      setDuplicateError((error as Error).message || "duplicate failed");
    } finally {
      setDuplicateBusyId(null);
    }
  };

  const placeColumnsPanel = () => {
    const button = columnsButtonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const viewport = window.innerHeight;
    const spaceBelow = viewport - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openBelow = spaceBelow >= Math.min(360, viewport * 0.5) || spaceBelow >= spaceAbove;
    const maxHeight = Math.max(160, Math.min(viewport * 0.7, 600, openBelow ? spaceBelow : spaceAbove));
    setColumnsPosition({
      top: openBelow ? rect.bottom + 4 : Math.max(8, rect.top - 4 - maxHeight),
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 248)),
      maxHeight,
    });
  };

  useEffect(() => {
    if (!columnsOpen) return;
    const reposition = () => placeColumnsPanel();
    window.addEventListener("resize", reposition);
    return () => window.removeEventListener("resize", reposition);
  }, [columnsOpen]);

  const clearSelection = () => {
    setSelected([]);
    setBulkResult(null);
    setBulkGroup("");
  };

  const pageIds = rows.map((row) => String(row.id));

  const toggleColumn = (key: string, checked: boolean) => {
    const next = checked ? [...new Set([...visibleKeys, key])] : visibleKeys.filter((entry) => entry !== key);
    setVisibleKeys(next);
    saveVisibleColumns(next);
  };

  const resetColumns = () => {
    setVisibleKeys(DEFAULT_VISIBLE_KEYS);
    saveVisibleColumns(DEFAULT_VISIBLE_KEYS);
  };

  const invertPage = () => {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of pageIds) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return [...next];
    });
  };

  const selectAllMatching = async () => {
    if (total === 0) return;
    setSelectAllBusy(true);
    setBulkResult(null);
    try {
      const ids: string[] = [];
      for (let offset = 0; offset < Math.min(total, EXPORT_MAX_ROWS); offset += EXPORT_PAGE_SIZE) {
        const data = await listEntitiesPage("campaigns", {
          limit: EXPORT_PAGE_SIZE,
          offset,
          search: deferredSearch.trim() || undefined,
          state: state || undefined,
          group: group || undefined,
          source: source || undefined,
          sort,
          order,
        });
        ids.push(...data.rows.map((row) => String(row.id)));
        if (data.rows.length === 0) break;
      }
      setSelected([...new Set(ids)]);
    } catch (error) {
      setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
    } finally {
      setSelectAllBusy(false);
    }
  };

  const runBulkAssign = async () => {
    if (!bulkGroup || selected.length === 0) return;
    if (!window.confirm(`Assign ${selected.length} selected campaign(s) to group "${bulkGroup}"?`)) return;
    setBulkBusy(true);
    setBulkResult(null);
    let updated = 0;
    let processed = 0;
    const succeeded: string[] = [];
    const failed: Array<{ id: string; reason: string }> = [];
    try {
      for (let index = 0; index < selected.length; index += BULK_PAGE_SIZE) {
        const ids = selected.slice(index, index + BULK_PAGE_SIZE);
        const result = await bulkAssignGroup("campaigns", ids, bulkGroup);
        const failedIds = new Set(result.failed.map((failure) => failure.id));
        succeeded.push(...ids.filter((id) => !failedIds.has(id)));
        updated += result.updated;
        failed.push(...result.failed);
        processed += ids.length;
      }
      setBulkResult({ updated, failed });
    } catch (error) {
      failed.push(...selected.slice(processed).map((id) => ({ id, reason: "request failed" })));
      setBulkResult({ updated, failed, error: (error as Error).message });
    } finally {
      setBulkBusy(false);
    }
    setSelected(failed.map((failure) => failure.id));
    if (failed.length === 0) setBulkGroup("");
    if (succeeded.length) await qc.invalidateQueries({ queryKey: ["entities", "campaigns"] });
  };

  const exportCsv = async () => {
    setExportBusy(true);
    setExportError(null);
    try {
      const all = await listAllEntities(
        "campaigns",
        {
          search: deferredSearch.trim() || undefined,
          state: state || undefined,
          group: group || undefined,
          source: source || undefined,
          sort,
          order,
        },
        { maxRows: EXPORT_MAX_ROWS },
      );
      const head = visibleCampaignColumns.map((column) => csvCell(column.label)).join(",");
      const body = all
        .map((row) => visibleCampaignColumns.map((column) => csvCell(campaignCellText(column, row))).join(","))
        .join("\r\n");
      const rangeKey = dateValue.kind === "preset" ? dateValue.key : init.range;
      downloadCsvAndRecord(`campaigns-${rangeKey}.csv`, [head, body].join("\r\n"));
    } catch (error) {
      setExportError(`Export failed: ${(error as Error).message}. No file was downloaded.`);
    } finally {
      setExportBusy(false);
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

  const visibleCampaignColumns = ENTITY_UI.campaigns.columns.filter((column) => visibleKeys.includes(column.key));
  const campaignCellText = (column: ListColumn, row: EntityRow): string => {
    if (column.kind === "id") return String(row.id);
    if (column.kind === "name") return String(row.name ?? row.id);
    if (column.kind === "count") {
      return flowsQ.error || flowsQ.isLoading ? "—" : String(flowCount.get(String(row.id)) ?? 0);
    }
    if (column.metric)
      return statsQ.isLoading || statsQ.error ? "—" : metricText(column.metric, stats.get(String(row.id)));
    switch (column.key) {
      case "source":
        return (
          sourceNames.get(String(row.default_source_id ?? "")) ?? String(row.source ?? row.default_source_id ?? "—")
        );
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
    title: L(column.label),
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
        return (
          <span data-testid={`flows-${row.id}`}>
            {flowsQ.error || flowsQ.isLoading ? "—" : String(flowCount.get(String(row.id)) ?? 0)}
          </span>
        );
      }
      if (column.metric) {
        const text = statsQ.isLoading || statsQ.error ? "—" : metricText(column.metric, stats.get(String(row.id)));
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
          return (
            sourceNames.get(String(row.default_source_id ?? "")) ?? String(row.source ?? row.default_source_id ?? "—")
          );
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
      <Stack gap="sm" className="tc-mantine-page" data-testid="object-list-campaigns">
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={2}>{L("Campaigns")}</Title>
          </div>
          <Badge variant="light">Mantine 9 · DataTable 9</Badge>
        </Group>

        <Group gap="xs" align="flex-end" wrap="wrap">
          <span data-testid="object-create">
            <Button component={Link} to="/campaigns/new" color="dark" data-testid="campaigns-create">
              {L("Create")}
            </Button>
          </span>
          <span data-testid="groups-link">
            <Button component={Link} to="/groups" variant="default" data-testid="campaigns-groups">
              {L("Groups")}
            </Button>
          </span>
          <Button variant="subtle" data-testid="campaigns-help" onClick={() => help.open(entityHelpTopic("campaigns"))}>
            {L("Help")}
          </Button>
          <div data-testid="campaigns-search">
            <TextInput
              label={L("Search")}
              placeholder={L("Search")}
              value={search}
              onChange={(event) => {
                setSearch(event.currentTarget.value);
                clearSelection();
                resetPage();
              }}
              w={200}
            />
          </div>
          <div data-testid="campaigns-filter-state">
            <Select
              label={L("State")}
              placeholder={L("All states")}
              clearable
              value={state}
              onChange={(value) => {
                setState(value);
                clearSelection();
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
              label={L("Group")}
              placeholder={L("All groups")}
              clearable
              searchable
              value={group}
              onChange={(value) => {
                setGroup(value);
                clearSelection();
                resetPage();
              }}
              data={(groupsQ.data ?? []).map((row) => ({ value: String(row.name), label: String(row.name) }))}
              w={170}
            />
          </div>
          <div data-testid="campaigns-filter-source">
            <Select
              label={L("Source")}
              placeholder={L("All sources")}
              clearable
              searchable
              value={source}
              onChange={(value) => {
                setSource(value);
                clearSelection();
                resetPage();
              }}
              data={(sourcesQ.data ?? []).map((row) => ({
                value: String(row.id),
                label: String(row.name ?? row.id),
              }))}
              w={200}
            />
          </div>
          <div data-testid="campaigns-page-size">
            <Select
              label={L("Rows")}
              data={PAGE_SIZE_OPTIONS.map(String)}
              value={String(pageSize)}
              onChange={(value) => {
                if (!value) return;
                setPageSize(Number(value));
                clearSelection();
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
                  clearSelection();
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
            {L("Refresh")}
          </Button>
          <div className="relative">
            <span
              data-testid="column-picker"
              onClick={() => {
                const next = !columnsOpen;
                setColumnsOpen(next);
                if (next) placeColumnsPanel();
              }}
            >
              <Button
                ref={columnsButtonRef}
                variant="default"
                data-testid="campaigns-columns"
                aria-expanded={columnsOpen}
                aria-haspopup="dialog"
              >
                {L("Columns")}
              </Button>
            </span>
            {columnsOpen && (
              <div data-testid="column-picker-panel">
                <Paper
                  shadow="md"
                  p="sm"
                  withBorder
                  style={{
                    position: "fixed",
                    top: columnsPosition.top,
                    left: columnsPosition.left,
                    width: 240,
                    maxHeight: columnsPosition.maxHeight || "70vh",
                    overflowY: "auto",
                    zIndex: 1000,
                  }}
                  data-testid="campaigns-columns-panel"
                  role="dialog"
                  aria-label={L("Columns")}
                  tabIndex={-1}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setColumnsOpen(false);
                  }}
                >
                  <Stack gap={4}>
                    {ENTITY_UI.campaigns.columns.map((column) => (
                      <Checkbox
                        key={column.key}
                        label={L(column.label)}
                        checked={visibleKeys.includes(column.key)}
                        data-testid={`campaigns-column-option-${column.key}`}
                        onChange={(event) => toggleColumn(column.key, event.currentTarget.checked)}
                      />
                    ))}
                    <Button
                      size="xs"
                      variant="subtle"
                      aria-label="Reset"
                      data-testid="campaigns-columns-reset"
                      onClick={resetColumns}
                    >
                      {L("Reset")}
                    </Button>
                  </Stack>
                </Paper>
              </div>
            )}
          </div>
          <Button
            variant="default"
            data-testid="campaigns-export"
            loading={exportBusy}
            onClick={() => void exportCsv()}
          >
            {L("Export")}
          </Button>
        </Group>

        {listQ.isLoading && (
          <Text size="sm" data-testid="campaigns-loading">
            {L("Loading…")}
          </Text>
        )}
        {listQ.error && (
          <Alert color="red" title={L("Load failed")}>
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

        {selected.length > 0 && (
          <Group gap="xs" wrap="wrap" data-testid="campaigns-bulk-bar">
            <Text size="sm" fw={600} data-testid="campaigns-bulk-count">
              {selected.length} {L("selected")}
            </Text>
            {selected.length < total && (
              <Button
                size="xs"
                variant="default"
                data-testid="campaigns-bulk-select-all"
                loading={selectAllBusy}
                onClick={() => void selectAllMatching()}
              >
                {L("Select all")} {Math.min(total, EXPORT_MAX_ROWS)}
              </Button>
            )}
            <Button size="xs" variant="default" data-testid="campaigns-bulk-invert-page" onClick={invertPage}>
              {L("Invert page")}
            </Button>
            <Button size="xs" variant="default" data-testid="campaigns-bulk-clear" onClick={clearSelection}>
              {L("Clear")}
            </Button>
            <div data-testid="campaigns-bulk-assign-group">
              <Select
                placeholder={L("Assign to group...")}
                data={(groupsQ.data ?? []).map((row) => ({ value: String(row.name), label: String(row.name) }))}
                value={bulkGroup}
                onChange={(value) => setBulkGroup(value ?? "")}
                w={200}
                size="xs"
              />
            </div>
            <Button
              size="xs"
              data-testid="campaigns-bulk-assign"
              disabled={!bulkGroup || bulkBusy}
              loading={bulkBusy}
              onClick={() => void runBulkAssign()}
            >
              {L("Assign")}
            </Button>
          </Group>
        )}
        {bulkResult && (
          <Alert
            color={bulkResult.error || bulkResult.failed.length ? "yellow" : "green"}
            data-testid="campaigns-bulk-result"
            withCloseButton
            onClose={() => setBulkResult(null)}
          >
            {bulkResult.error
              ? `Bulk action stopped: ${bulkResult.error}`
              : `Assigned ${bulkResult.updated} of ${bulkResult.updated + bulkResult.failed.length}`}
          </Alert>
        )}
        {exportError && (
          <Alert color="red" data-testid="campaigns-export-error" withCloseButton onClose={() => setExportError(null)}>
            {exportError}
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
          sortStatus={sortStatus}
          onSortStatusChange={(status) => {
            setSort(String(status.columnAccessor));
            setOrder(status.direction);
            clearSelection();
            resetPage();
          }}
          selectedRecords={selectedRecords}
          onSelectedRecordsChange={(records) => {
            const kept = selected.filter((id) => !pageIds.includes(id));
            setSelected([...new Set([...kept, ...records.map((row) => String(row.id))])]);
          }}
          emptyState={
            <div data-testid="entity-empty">
              <Text data-testid="campaigns-mantine-empty">{L("No data")}</Text>
            </div>
          }
          noRecordsText={L("No data")}
        />

        <Group justify="space-between" align="center" data-testid="campaigns-pagination">
          <Text size="xs">
            {total === 0
              ? ""
              : `${Math.min(total, page * pageSize + 1)} - ${Math.min(total, (page + 1) * pageSize)} ${L("of")} ${total}`}
          </Text>
          <Pagination
            total={Math.max(1, Math.ceil(total / pageSize))}
            value={Math.min(page + 1, Math.max(1, Math.ceil(total / pageSize)))}
            onChange={(value) => setPage(fromRowPage(value))}
            withEdges
            withControls
            getControlProps={(control) =>
              control === "first"
                ? { "aria-label": "First page" }
                : control === "last"
                  ? { "aria-label": "Last page" }
                  : control === "previous"
                    ? { "aria-label": "Previous page" }
                    : { "aria-label": "Next page" }
            }
          />
        </Group>

        <Group gap="md" wrap="wrap" data-testid="campaigns-totals">
          <Text size="xs" fw={700}>
            Σ
          </Text>
          {metricColumns.map((column) => (
            <Text size="xs" key={column.key}>
              <Text span>{L(column.label)}: </Text>
              {column.metric && totals.length > 0 ? (totalsText(column.metric, totals) ?? "—") : "—"}
            </Text>
          ))}
        </Group>

        <Group justify="space-between">
          <Text size="xs">
            {selected.length} {L("selected")}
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
