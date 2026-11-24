// CampaignsMantine.tsx —— Mantine 9 + Mantine DataTable 迁移竖切（新路由，不动旧 /campaigns）。
// 目标：验证服务端分页（首/末页/页码/页大小）、吸顶表头、冻结名称列、列宽拖拽、
// 名称全文 + 复制链接/报表/复制三动作；通过后再切主路由并迁移其余表格。
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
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
import "./MantineEntityList.css";

import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import { useHelp } from "../components/HelpPanel";
import { Icon } from "../components/icons";
import DragHandle from "../components/DragHandle";
import { apiFetch } from "../lib/api";
import { csvCell } from "../lib/csv";
import { moveColumn as moveColumnInOrder, reorderVisibleSlots } from "../lib/column-order";
import { ENTITY_UI, type ListColumn } from "../lib/entity-ui";
import { entityConfig, type EntityName } from "../lib/entities";
import { refreshEntityCache } from "../lib/entity-cache";
import { entityHelpTopic } from "../lib/help";
import { metricText, totalsText } from "../lib/entity-metrics";
import { L } from "../lib/ui-label";
import i18n from "../lib/i18n";
import { offerCapacityText } from "../lib/offer-capacity";
import { downloadCsvAndRecord } from "../lib/exports";
import {
  bulkAssignGroup,
  createEntity,
  createTrackingLink,
  listAllEntities,
  listEntitiesPage,
  updateEntity,
  type EntityRow,
} from "../lib/entities";
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
import { fromRowPage, parseCampaignListState, writeCampaignListState } from "../lib/campaign-list-state";
import { RANGES, fetchDimensionReport, fetchNetworkReport, presetRange, type Dim, type ReportRow } from "../lib/report";

const PAGE_SIZE_OPTIONS = [25, 50, 100, 250, 500, 1000];
const AUDIT_SORT_COLUMNS = ["id", "created_at", "updated_at"] as const;
const REPORT_DIM: Partial<Record<EntityName, Dim>> = {
  campaigns: "campaignId",
  offers: "offerId",
  landings: "landingId",
  sources: "sourceId",
};
const EXPORT_MAX_ROWS = 5000;
const EXPORT_PAGE_SIZE = 250;
const BULK_PAGE_SIZE = 200;

const columnStorageKey = (name: EntityName) => `entity.columns.${name}.v1`;
const defaultVisibleKeys = (name: EntityName) =>
  ENTITY_UI[name].columns.filter((column) => column.defaultVisible !== false).map((column) => column.key);

interface EntityColumnState {
  order: string[];
  visible: string[];
  widths: Record<string, number>;
}

/** Read both the shared Mantine format and the legacy `{visible, order, widths}` payload. */
function loadColumnState(name: EntityName): EntityColumnState {
  const all = ENTITY_UI[name].columns.map((column) => column.key);
  const defaults = defaultVisibleKeys(name);
  const fallback: EntityColumnState = { order: all, visible: defaults, widths: {} };
  try {
    const raw = localStorage.getItem(columnStorageKey(name));
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const visible = parsed.filter((key): key is string => typeof key === "string" && all.includes(key));
      if (!visible.length) return fallback;
      return { order: [...visible, ...all.filter((key) => !visible.includes(key))], visible, widths: {} };
    }
    if (!parsed || typeof parsed !== "object") return fallback;
    const record = parsed as Record<string, unknown>;
    const savedOrder = Array.isArray(record.order)
      ? record.order.filter((key): key is string => typeof key === "string" && all.includes(key))
      : [];
    const order = [...new Set([...savedOrder, ...all])];
    const savedVisible = Array.isArray(record.visible)
      ? record.visible.filter((key): key is string => typeof key === "string" && all.includes(key))
      : [];
    const visible = Array.isArray(record.visible) ? savedVisible : defaults;
    const widths: Record<string, number> = {};
    if (record.widths && typeof record.widths === "object") {
      for (const [key, value] of Object.entries(record.widths)) {
        if (all.includes(key) && typeof value === "number" && Number.isFinite(value)) {
          widths[key] = Math.round(value);
        }
      }
    }
    return { order, visible, widths };
  } catch {
    return fallback;
  }
}

function saveColumnState(name: EntityName, state: EntityColumnState): void {
  try {
    localStorage.setItem(columnStorageKey(name), JSON.stringify(state));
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

function EntityNameActions({
  row,
  onDuplicate,
  duplicateBusy,
  entityLabel,
  reportDim,
  allowCopyLink,
}: {
  row: EntityRow;
  onDuplicate: (row: EntityRow) => void;
  duplicateBusy: boolean;
  entityLabel: string;
  reportDim?: Dim;
  allowCopyLink: boolean;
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
      {allowCopyLink && (
        <Tooltip label={copyError ?? (active ? (copied ? "已复制" : "复制链接") : "对象未激活，无法签发链接")}>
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
      )}
      {reportDim && (
        <Tooltip label="查看报表">
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            component={Link}
            to={`/reports/create?dim=${reportDim}&value=${encodeURIComponent(id)}`}
            aria-label={`报表 ${id}`}
            data-testid={`row-report-${id}`}
          >
            <Icon name="reports" width={15} height={15} />
          </ActionIcon>
        </Tooltip>
      )}
      <Tooltip label={duplicateBusy ? "复制中…" : `复制 ${entityLabel}`}>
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

export default function MantineEntityList({ name }: { name: EntityName }) {
  const scheme = useTcColorScheme();
  const narrow = useIsNarrow();
  useTranslation();
  const help = useHelp();
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  const fallbackVisible = defaultVisibleKeys(name);
  const sortableKeys = useMemo(
    () => new Set<string>([...AUDIT_SORT_COLUMNS, ...config.fields.map((field) => field.key)]),
    [config],
  );
  const stateOptions = ui.filters.find((filter) => filter.key === "state")?.options ?? [];
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [init] = useState(() =>
    parseCampaignListState(params, { sorts: sortableKeys, sizes: PAGE_SIZE_OPTIONS, states: stateOptions }),
  );
  const [search, setSearch] = useState(init.q);
  const deferredSearch = useDeferredValue(search);
  const [state, setState] = useState<string | null>(init.state || null);
  const [group, setGroup] = useState<string | null>(init.group || null);
  const [source, setSource] = useState<string | null>(init.source || null);
  const [network, setNetwork] = useState<string | null>(init.network || null);
  const [page, setPage] = useState(init.page);
  const [pageSize, setPageSize] = useState(() => (params.has("size") ? init.size : (ui.defaultPageSize ?? 25)));
  const [sort, setSort] = useState(init.sort);
  const [order, setOrder] = useState<"asc" | "desc">(init.order);
  const [dateValue, setDateValue] = useState<DateRangeValue>(() => {
    const custom = customRangeFromQueryValues(init.since, init.until);
    return custom ? { kind: "custom", range: custom } : { kind: "preset", key: presetRange(init.range) ?? "24h" };
  });
  const [dateOpen, setDateOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [initialColumnState] = useState(() => loadColumnState(name));
  const [columnOrder, setColumnOrder] = useState<string[]>(initialColumnState.order);
  const [visibleKeys, setVisibleKeys] = useState<string[]>(() =>
    initialColumnState.order.filter((key) => initialColumnState.visible.includes(key)),
  );
  const [widths, setWidths] = useState<Record<string, number>>(initialColumnState.widths);
  const [dragColumn, setDragColumn] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<string | null>(null);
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
  const [cfBusyId, setCfBusyId] = useState<string | null>(null);
  const [cfError, setCfError] = useState<string | null>(null);
  const [replaceDomain, setReplaceDomain] = useState("");
  const [replacePreview, setReplacePreview] = useState<{
    applied: number;
    skipped: Array<{ id: string; reason: string }>;
  } | null>(null);
  const supportsReplaceDomain = name === "offers";
  const supportsGroup = config.fields.some((field) => field.key === "group_name");

  // Persist visibility/order immediately; width drags also converge through this effect.
  useEffect(() => {
    saveColumnState(name, { order: columnOrder, visible: visibleKeys, widths });
  }, [name, columnOrder, visibleKeys, widths]);

  useEffect(() => {
    const custom = dateValue.kind === "custom" ? customRangeToQueryValues(dateValue.range) : { since: "", until: "" };
    setParams(
      (prev) =>
        writeCampaignListState(prev, {
          q: search,
          state: state ?? "",
          group: group ?? "",
          source: source ?? "",
          network: network ?? "",
          dns: "",
          page,
          size: pageSize,
          sort,
          order,
          range: ui.range ? (dateValue.kind === "preset" ? dateValue.key : init.range) : "",
          since: ui.range ? custom.since : "",
          until: ui.range ? custom.until : "",
        }, { defaultSize: ui.defaultPageSize ?? 25 }),
      { replace: true },
    );
  }, [
    search,
    state,
    group,
    source,
    network,
    page,
    pageSize,
    sort,
    order,
    dateValue,
    init.range,
    ui.range,
    ui.defaultPageSize,
    setParams,
  ]);

  const listQ = useQuery({
    queryKey: [
      "entities",
      name,
      "mantine",
      { deferredSearch, state, group, source, network, page, pageSize, sort, order },
    ],
    queryFn: ({ signal }) =>
      listEntitiesPage(name, {
        limit: pageSize,
        offset: page * pageSize,
        search: deferredSearch.trim() || undefined,
        state: state || undefined,
        group: group || undefined,
        source: source || undefined,
        network: network || undefined,
        includeCapacity: name === "offers" ? true : undefined,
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
    enabled: name === "campaigns",
    staleTime: 60_000,
  });
  const networksQ = useQuery({
    queryKey: ["mantine-network-options"],
    queryFn: () => listAllEntities("networks", {}, { maxRows: 10_000 }),
    staleTime: 60_000,
  });

  const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);
  const hasMetrics = !!ui.dim || name === "networks";
  const statsQ = useQuery({
    queryKey: ["entity-stats", name, ui.dim, since, until],
    queryFn: () =>
      name === "networks"
        ? fetchNetworkReport(since, until)
        : fetchDimensionReport(ui.dim!, since, { metrics: true, untilIso: until }),
    enabled: hasMetrics,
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
      const nameKey = ui.columns.find((column) => column.kind === "name")?.key ?? "name";
      payload[nameKey] = `${String(row[nameKey] ?? row.id)} (copy)`;
      await createEntity(name, payload);
      await refreshEntityCache(qc, name, [String(row.id)]);
      await qc.invalidateQueries({ queryKey: ["entities", name] });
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
    setVisibleKeys((current) => {
      if (!checked) return current.filter((entry) => entry !== key);
      if (current.includes(key)) return current;
      const fullIndex = columnOrder.indexOf(key);
      const nextVisible = columnOrder.slice(fullIndex + 1).find((entry) => current.includes(entry));
      if (!nextVisible) return [...current, key];
      const position = current.indexOf(nextVisible);
      return [...current.slice(0, position), key, ...current.slice(position)];
    });
  };

  const resetColumns = () => {
    setColumnOrder(ui.columns.map((column) => column.key));
    setVisibleKeys(fallbackVisible);
    setWidths({});
  };

  const moveColumn = useCallback(
    (fromKey: string, toKey: string) => {
      if (fromKey === toKey) return;
      const next = moveColumnInOrder(visibleKeys, fromKey, toKey);
      if (next.join("\u0000") === visibleKeys.join("\u0000")) return;
      setVisibleKeys(next);
      setColumnOrder((full) => reorderVisibleSlots(full, next));
    },
    [visibleKeys],
  );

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
        const data = await listEntitiesPage(name, {
          limit: EXPORT_PAGE_SIZE,
          offset,
          search: deferredSearch.trim() || undefined,
          state: state || undefined,
          group: group || undefined,
          source: source || undefined,
          network: network || undefined,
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
    if (!window.confirm(`Assign ${selected.length} selected ${name}(s) to group "${bulkGroup}"?`)) return;
    setBulkBusy(true);
    setBulkResult(null);
    let updated = 0;
    let processed = 0;
    const succeeded: string[] = [];
    const failed: Array<{ id: string; reason: string }> = [];
    try {
      for (let index = 0; index < selected.length; index += BULK_PAGE_SIZE) {
        const ids = selected.slice(index, index + BULK_PAGE_SIZE);
        const result = await bulkAssignGroup(name, ids, bulkGroup);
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
    if (succeeded.length) await qc.invalidateQueries({ queryKey: ["entities", name] });
  };

  const replaceHost = (url: string, host: string): string | null => {
    try {
      const parsed = new URL(url);
      parsed.host = host;
      return parsed.toString();
    } catch {
      return null;
    }
  };

  const urlHost = (url: string): string | null => {
    try {
      return new URL(url).host.toLowerCase();
    } catch {
      return null;
    }
  };

  const runReplaceDomain = async () => {
    const host = replaceDomain.trim().toLowerCase();
    if (!host || selected.length === 0) return;
    setBulkBusy(true);
    setBulkResult(null);
    setReplacePreview(null);
    const succeeded: string[] = [];
    try {
      // Selections can span pages (select-all), so resolve every selected offer from the
      // filtered catalog instead of only the rows currently mounted.
      const wanted = new Set(selected);
      const selectedRows = new Map<string, EntityRow>();
      for (let offset = 0; offset < Math.min(total, EXPORT_MAX_ROWS); offset += EXPORT_PAGE_SIZE) {
        const data = await listEntitiesPage("offers", {
          limit: EXPORT_PAGE_SIZE,
          offset,
          search: deferredSearch.trim() || undefined,
          state: state || undefined,
          group: group || undefined,
          source: source || undefined,
          network: network || undefined,
          includeCapacity: true,
          sort,
          order,
        });
        for (const row of data.rows) {
          const id = String(row.id);
          if (wanted.has(id)) selectedRows.set(id, row);
        }
        if (selectedRows.size >= wanted.size) break;
        if (data.rows.length < EXPORT_PAGE_SIZE || offset + data.rows.length >= data.total) break;
      }

      let confirmApplied = 0;
      const skipped: Array<{ id: string; reason: string }> = [];
      for (const id of selected) {
        const row = selectedRows.get(id);
        if (!row) {
          skipped.push({ id, reason: "not found on server" });
          continue;
        }
        const url = typeof row.url === "string" ? row.url : "";
        if (!url) {
          skipped.push({ id, reason: "no URL field" });
          continue;
        }
        const currentHost = urlHost(url);
        if (!currentHost) {
          skipped.push({ id, reason: "invalid URL" });
          continue;
        }
        if (currentHost === host) {
          skipped.push({ id, reason: "host already replaced" });
          continue;
        }
        confirmApplied += 1;
      }
      const confirmed = window.confirm(
        `Replace domain in ${confirmApplied} of ${selected.length} selected offers with "${host}"? ` +
          `${skipped.length > 0 ? `${skipped.length} skipped (invalid/missing/unchanged). ` : ""}` +
          "Path and query are preserved. Applied rows are saved immediately (no rollback).",
      );
      if (!confirmed) return;

      let applied = 0;
      const putFailed: Array<{ id: string; reason: string }> = [];
      for (const id of selected) {
        if (skipped.some((entry) => entry.id === id)) continue;
        const row = selectedRows.get(id);
        const url = typeof row?.url === "string" ? row.url : "";
        const next = replaceHost(url, host);
        if (!next) {
          putFailed.push({ id, reason: "invalid URL" });
          continue;
        }
        try {
          await updateEntity("offers", id, { url: next });
          succeeded.push(id);
          applied += 1;
        } catch (error) {
          putFailed.push({ id, reason: (error as Error).message });
        }
      }
      setReplacePreview({ applied, skipped: [...skipped, ...putFailed] });
      setSelected([...new Set([...skipped, ...putFailed].map((entry) => entry.id))]);
      if (putFailed.length === 0) setReplaceDomain("");
    } catch (error) {
      setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
    } finally {
      setBulkBusy(false);
      if (succeeded.length) void refreshEntityCache(qc, name, succeeded);
    }
  };

  const exportCsv = async () => {
    setExportBusy(true);
    setExportError(null);
    try {
      const all = await listAllEntities(
        name,
        {
          search: deferredSearch.trim() || undefined,
          state: state || undefined,
          group: group || undefined,
          source: source || undefined,
          network: network || undefined,
          includeCapacity: name === "offers" ? true : undefined,
          sort,
          order,
        },
        { maxRows: EXPORT_MAX_ROWS },
      );
      const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
      const body = all
        .map((row) => visibleColumns.map((column) => csvCell(entityCellText(column, row))).join(","))
        .join("\r\n");
      const rangeKey = dateValue.kind === "preset" ? dateValue.key : init.range;
      downloadCsvAndRecord(`${name}-${rangeKey}.csv`, [head, body].join("\r\n"));
    } catch (error) {
      setExportError(`Export failed: ${(error as Error).message}. No file was downloaded.`);
    } finally {
      setExportBusy(false);
    }
  };

  const baseWidthByKey: Record<string, number> = {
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

  const columnWidth = (key: string) => widths[key] ?? baseWidthByKey[key] ?? 110;

  const startResize = (key: string, event: React.PointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const th = event.currentTarget.closest("th") as HTMLElement | null;
    if (!th) return;
    const startX = event.clientX;
    const startWidth = columnWidth(key) || th.getBoundingClientRect().width;
    let latest = Math.round(startWidth);
    const onMove = (moveEvent: PointerEvent) => {
      latest = Math.round(Math.min(600, Math.max(60, startWidth + moveEvent.clientX - startX)));
      setWidths((current) => ({ ...current, [key]: latest }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setWidths((current) => ({ ...current, [key]: latest }));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const columnByKey = new Map(ui.columns.map((column) => [column.key, column]));
  const visibleColumns = visibleKeys
    .map((key) => columnByKey.get(key))
    .filter((column): column is ListColumn => Boolean(column));
  const entityCellText = (column: ListColumn, row: EntityRow): string => {
    if (column.kind === "id") return String(row.id);
    switch (column.key) {
      case "capacity":
        return offerCapacityText(row.capacity);
      case "features": {
        const features = [
          Number(row.crawlers) === 1 ? "Crawlers" : null,
          Number(row.admin_dashboard) === 1 ? "Admin" : null,
          Number(row.https_only) === 1 ? "HTTPS" : null,
        ].filter(Boolean);
        return features.length > 0 ? features.join(", ") : "—";
      }
      case "index":
        return row.index_page == null ? "—" : String(row.index_page);
      case "check_status":
        if (row.check_status === "unverified") return "DNS resolved; HTTP/TLS unverified";
        if (row.check_status === "fail") return "DNS check failed";
        return i18n.t("object.notProbed");
      case "cf_status":
        switch (row.cf_status) {
          case "attached":
            return "Attached";
          case "attaching":
          case "detaching":
            return "…";
          case "detached":
            return "Detached";
          case "error":
            return "Error";
          case "external":
          case "":
          case null:
          case undefined:
            return "External";
          default:
            return String(row.cf_status);
        }
      default:
        break;
    }
    if (column.kind === "name") return String(name === "domains" ? (row.hostname ?? "") : (row.name ?? row.id));
    if (column.kind === "count") {
      if (name !== "campaigns") return "—";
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

  const toggleCf = async (row: EntityRow) => {
    if (name !== "domains") return;
    setCfBusyId(String(row.id));
    setCfError(null);
    try {
      const action = row.cf_status === "attached" ? "detach" : "attach";
      await apiFetch(`/api/admin/domains/${row.id}/${action}`, { method: "POST" });
      await qc.invalidateQueries({ queryKey: ["entities", "domains"] });
    } catch (error) {
      setCfError((error as Error).message || "cloudflare operation failed");
    } finally {
      setCfBusyId(null);
    }
  };

  const exportRow = (row: EntityRow) => {
    const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
    const body = visibleColumns.map((column) => csvCell(entityCellText(column, row))).join(",");
    downloadCsvAndRecord(`${name}-${row.id}.csv`, [head, body].join("\r\n"));
  };

  const columns: DataTableColumn<EntityRow>[] = visibleColumns.map((column, index) => ({
    accessor: column.key,
    title: (
      <span
        draggable
        data-testid={`${name}-col-header-${column.key}`}
        data-col-key={column.key}
        title={`${L(column.label)} — drag to reorder`}
        className={`tc-col-drag ${dragOverColumn === column.key ? "tc-col-drag-over" : ""}`}
        onDragStart={(event) => {
          setDragColumn(column.key);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", column.key);
        }}
        onDragOver={(event) => {
          if (!dragColumn) return;
          event.preventDefault();
          setDragOverColumn(column.key);
        }}
        onDrop={(event) => {
          event.preventDefault();
          const from = event.dataTransfer.getData("text/plain") || dragColumn;
          if (from) moveColumn(from, column.key);
          setDragColumn(null);
          setDragOverColumn(null);
        }}
        onDragEnd={() => {
          setDragColumn(null);
          setDragOverColumn(null);
        }}
      >
        {L(column.label)}
        <span
          aria-hidden="true"
          className="tc-drag-handle tc-col-drag-handle"
          data-testid={`${name}-col-grip-${column.key}`}
        >
          <DragHandle />
        </span>
        {index < visibleColumns.length - 1 && (
          <span
            role="separator"
            aria-orientation="vertical"
            aria-label={`调整列宽 ${L(column.label)}`}
            className="tc-col-resize"
            data-testid={`${name}-col-resize-${column.key}`}
            onPointerDown={(event) => startResize(column.key, event)}
          />
        )}
      </span>
    ),
    width: columnWidth(column.key),
    textAlign: column.align === "right" ? "right" : undefined,
    sortable: sortableKeys.has(column.key),
    resizable: false,
    pinned: column.kind === "name" && !narrow ? "left" : undefined,
    render: (row) => {
      if (column.kind === "name") {
        const label = String(name === "domains" ? (row.hostname ?? "") : (row.name ?? row.id));
        return (
          <Group gap={4} wrap="nowrap" className="tc-name-cell">
            <Link className="tc-link tc-campaign-name" to={`${config.path}/${row.id}`} title={label}>
              {label}
            </Link>
            <EntityNameActions
              row={row}
              onDuplicate={duplicate}
              duplicateBusy={duplicateBusyId === String(row.id)}
              entityLabel={config.singular}
              reportDim={REPORT_DIM[name]}
              allowCopyLink={name === "campaigns"}
            />
          </Group>
        );
      }
      if (column.kind === "count") {
        if (name !== "campaigns") return "—";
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
          return entityCellText(column, row);
      }
    },
  }));

  const metricColumns = visibleColumns.filter((column) => column.metric);
  const totals = statsQ.data ?? [];
  const columnsWithActions: DataTableColumn<EntityRow>[] = [
    ...columns,
    {
      accessor: "__actions",
      title: "",
      width: 56,
      resizable: false,
      render: (row) => (
        <Group gap={2} wrap="nowrap">
          {name === "domains" && (
            <ActionIcon
              size="sm"
              variant="subtle"
              color="gray"
              aria-label={`${row.cf_status === "attached" ? "解除附挂" : "附挂"} ${row.id}`}
              data-testid={`row-cf-${row.id}`}
              loading={cfBusyId === String(row.id)}
              disabled={row.status === "archived"}
              onClick={() => void toggleCf(row)}
            >
              <Icon name={row.cf_status === "attached" ? "link" : "link-off"} width={15} height={15} />
            </ActionIcon>
          )}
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
        </Group>
      ),
    },
  ];

  const sortStatus: DataTableSortStatus<EntityRow> = { columnAccessor: sort, direction: order };

  return (
    <MantineProvider forceColorScheme={scheme} theme={{ fontFamily: "inherit", primaryColor: "blue" }}>
      <Stack gap="sm" className="tc-mantine-page" data-testid={`object-list-${name}`}>
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={2}>{L(config.title)}</Title>
          </div>
          <Badge variant="light">Mantine 9 · DataTable 9</Badge>
        </Group>

        <Group gap="xs" align="flex-end" wrap="wrap">
          <span data-testid="object-create">
            <Button component={Link} to={`${config.path}/new`} color="dark" data-testid={`${name}-create`}>
              {L(ui.createLabel)}
            </Button>
          </span>
          {ui.groups && (
            <span data-testid="groups-link">
              <Button component={Link} to="/groups" variant="default" data-testid={`${name}-groups`}>
                {L("Groups")}
              </Button>
            </span>
          )}
          <Button variant="subtle" data-testid={`${name}-help`} onClick={() => help.open(entityHelpTopic(name))}>
            {L("Help")}
          </Button>
          <div data-testid={`${name}-search`}>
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
          {ui.filters
            .filter((filter) => filter.enabled)
            .map((filter) => {
              const value =
                filter.key === "state"
                  ? state
                  : filter.key === "group"
                    ? group
                    : filter.key === "source"
                      ? source
                      : filter.key === "network"
                        ? network
                        : null;
              const setValue = (next: string | null) => {
                if (filter.key === "state") setState(next);
                else if (filter.key === "group") setGroup(next);
                else if (filter.key === "source") setSource(next);
                else if (filter.key === "network") setNetwork(next);
                clearSelection();
                resetPage();
              };
              const options =
                filter.key === "state"
                  ? (filter.options ?? []).map((option) => ({ value: option, label: option }))
                  : filter.key === "group"
                    ? (groupsQ.data ?? []).map((row) => ({ value: String(row.name), label: String(row.name) }))
                    : filter.key === "source"
                      ? (sourcesQ.data ?? []).map((row) => ({
                          value: String(row.id),
                          label: String(row.name ?? row.id),
                        }))
                      : filter.key === "network"
                        ? (networksQ.data ?? []).map((row) => ({
                            value: String(row.id),
                            label: String(row.name ?? row.id),
                          }))
                        : [];
              const width =
                filter.key === "group" || filter.key === "source" ? 190 : filter.key === "network" ? 220 : 130;
              return (
                <div key={filter.key} data-testid={`${name}-filter-${filter.key}`}>
                  <Select
                    label={L(filter.label)}
                    placeholder={L(filter.label)}
                    clearable
                    searchable={filter.key !== "state"}
                    value={value}
                    onChange={setValue}
                    data={options}
                    w={width}
                  />
                </div>
              );
            })}
          <div data-testid={`${name}-page-size`}>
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
          {ui.range && (
            <div className="relative">
              <Button
                variant="default"
                data-testid={`${name}-date-range`}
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
          )}
          <Button
            variant="default"
            data-testid={`${name}-refresh`}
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
                data-testid={`${name}-columns`}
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
                  data-testid={`${name}-columns-panel`}
                  role="dialog"
                  aria-label={L("Columns")}
                  tabIndex={-1}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setColumnsOpen(false);
                  }}
                >
                  <Stack gap={4}>
                    {ui.columns.map((column) => {
                      const position = visibleKeys.indexOf(column.key);
                      return (
                        <Group key={column.key} gap={4} wrap="nowrap">
                          <Checkbox
                            label={L(column.label)}
                            checked={position >= 0}
                            data-testid={`${name}-column-option-${column.key}`}
                            onChange={(event) => toggleColumn(column.key, event.currentTarget.checked)}
                          />
                          {position >= 0 && (
                            <>
                              <ActionIcon
                                size="xs"
                                variant="subtle"
                                color="gray"
                                aria-label={`${L("Move left")} ${L(column.label)}`}
                                data-testid={`${name}-column-left-${column.key}`}
                                disabled={position === 0}
                                onClick={() => moveColumn(column.key, visibleKeys[position - 1])}
                              >
                                <Icon name="chevron" width={12} height={12} className="rotate-90" />
                              </ActionIcon>
                              <ActionIcon
                                size="xs"
                                variant="subtle"
                                color="gray"
                                aria-label={`${L("Move right")} ${L(column.label)}`}
                                data-testid={`${name}-column-right-${column.key}`}
                                disabled={position === visibleKeys.length - 1}
                                onClick={() => moveColumn(column.key, visibleKeys[position + 1])}
                              >
                                <Icon name="chevron" width={12} height={12} className="-rotate-90" />
                              </ActionIcon>
                            </>
                          )}
                        </Group>
                      );
                    })}
                    <Button
                      size="xs"
                      variant="subtle"
                      aria-label="Reset"
                      data-testid={`${name}-columns-reset`}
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
            data-testid={`${name}-export`}
            loading={exportBusy}
            onClick={() => void exportCsv()}
          >
            {L("Export")}
          </Button>
        </Group>

        {listQ.isLoading && (
          <Text size="sm" data-testid={`${name}-loading`}>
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
          <Group gap="xs" wrap="wrap" data-testid={`${name}-bulk-bar`}>
            <Text size="sm" fw={600} data-testid={`${name}-bulk-count`}>
              {selected.length} {L("selected")}
            </Text>
            {selected.length < total && (
              <Button
                size="xs"
                variant="default"
                data-testid={`${name}-bulk-select-all`}
                loading={selectAllBusy}
                onClick={() => void selectAllMatching()}
              >
                {L("Select all")} {Math.min(total, EXPORT_MAX_ROWS)}
              </Button>
            )}
            <Button size="xs" variant="default" data-testid={`${name}-bulk-invert-page`} onClick={invertPage}>
              {L("Invert page")}
            </Button>
            <Button size="xs" variant="default" data-testid={`${name}-bulk-clear`} onClick={clearSelection}>
              {L("Clear")}
            </Button>
            {supportsReplaceDomain && (
              <>
                <input
                  aria-label="Replace with domain"
                  className="tc-input w-[200px]"
                  placeholder="new-domain.com"
                  data-testid={`${name}-bulk-replace-domain-input`}
                  value={replaceDomain}
                  disabled={bulkBusy}
                  onChange={(event) => {
                    setReplaceDomain(event.currentTarget.value);
                    setReplacePreview(null);
                  }}
                />
                <Button
                  size="xs"
                  variant="default"
                  data-testid={`${name}-bulk-replace-domain`}
                  disabled={!replaceDomain.trim() || bulkBusy}
                  onClick={() => void runReplaceDomain()}
                >
                  {L("Replace Domain")}
                </Button>
              </>
            )}
            {supportsGroup && (
              <>
                <div data-testid={`${name}-bulk-assign-group`}>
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
                  data-testid={`${name}-bulk-assign`}
                  disabled={!bulkGroup || bulkBusy}
                  loading={bulkBusy}
                  onClick={() => void runBulkAssign()}
                >
                  {L("Assign")}
                </Button>
              </>
            )}
          </Group>
        )}
        {bulkResult && (
          <Alert
            color={bulkResult.error || bulkResult.failed.length ? "yellow" : "green"}
            data-testid={`${name}-bulk-result`}
            withCloseButton
            onClose={() => setBulkResult(null)}
          >
            {bulkResult.error
              ? `Bulk action stopped: ${bulkResult.error}`
              : `Assigned ${bulkResult.updated} of ${bulkResult.updated + bulkResult.failed.length}`}
          </Alert>
        )}
        {replacePreview && (
          <Alert color={replacePreview.skipped.length ? "yellow" : "green"} data-testid={`${name}-replace-domain-result`}>
            Replaced {replacePreview.applied}; skipped {replacePreview.skipped.length}
          </Alert>
        )}
        {exportError && (
          <Alert color="red" data-testid={`${name}-export-error`} withCloseButton onClose={() => setExportError(null)}>
            {exportError}
          </Alert>
        )}
        {cfError && (
          <Alert color="red" data-testid={`${name}-cf-error`} withCloseButton onClose={() => setCfError(null)}>
            {cfError}
          </Alert>
        )}

        {name === "networks" && (
          <Text size="xs" c="dimmed" data-testid="network-metrics-note">
            Metrics group offers by their current network. Moving an offer reassigns its historical totals. Offers
            includes archived offers.
          </Text>
        )}

        <div data-testid="entity-table">
        <DataTable
          className="tc-mantine-table"
          data-testid={`${name}-table`}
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
              <Text data-testid={`${name}-mantine-empty`}>{L("No data")}</Text>
            </div>
          }
          noRecordsText={L("No data")}
        />
        </div>

        <Group justify="space-between" align="center" data-testid={`${name}-pagination`}>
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

        <Group gap="md" wrap="wrap" data-testid={`${name}-totals`}>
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
            data-testid={`${name}-mantine-clear-selection`}
          >
            Clear selection
          </Button>
        </Group>
      </Stack>
    </MantineProvider>
  );
}
