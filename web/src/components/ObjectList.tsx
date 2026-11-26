// ObjectList.tsx —— M6.3 对象线统一列表模板。
// 对齐参考：两行工具条（Create/Groups/Search/help + 过滤/刷新/齿轮）、
// 复选框 + ID + Name 表格、底部 prev/next/页大小/区间 + Export 分裂按钮。
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";

import ColumnPicker from "./ColumnPicker";
import { reorderVisibleSlots } from "../lib/column-order";
import { useColumnReorder } from "../lib/use-column-reorder";
import DateRange, { rangeBounds, type DateRangeValue } from "./DateRange";
import DragHandle from "./DragHandle";
import { Icon } from "./icons";
import Pagination from "./Pagination";
import ToneValue from "./ToneValue";
import FlowFavouriteButton from "./FlowFavouriteButton";
import FlowFavouriteFilter from "./FlowFavouriteFilter";
import { offerCapacityText } from "../lib/offer-capacity";
import { csvCell } from "../lib/csv";
import { apiFetch } from "../lib/api";
import { downloadCsvAndRecord } from "../lib/exports";
import { cloneFlow } from "../lib/flow-clone";
import { refreshEntityCache } from "../lib/entity-cache";
import {
  createEntity,
  entityConfig,
  bulkAssignGroup,
  listAllEntities,
  listEntitiesPage,
  updateEntity,
  type EntityName,
  type EntityRow,
} from "../lib/entities";
import { defaultVisibleColumns, ENTITY_UI, type ListColumn, type MetricKey } from "../lib/entity-ui";
import { metricText, totalsText } from "../lib/entity-metrics";
import { flowCountByCampaign } from "../lib/flow-membership";
import { fetchDimensionReport, fetchNetworkReport, presetRange, RANGES, type Dim, type ReportRow } from "../lib/report";
// #120：custom 区间 URL 序列化（YYYY-MM-DD，UTC+8 日界）。
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
import { useDisplayCurrency } from "../lib/display-currency";
import { entityHelpTopic } from "../lib/help";
import { useHelp } from "./HelpPanel";
import i18n from "../lib/i18n";
import { L } from "../lib/ui-label";
import { useTranslation } from "react-i18next";

const COLUMN_STORAGE_PREFIX = "entity.columns.";
const PAGE_SIZE_OPTIONS = [25, 100, 250];

function useFilterOptions(name: EntityName, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ["entities", name, "filter-options"],
    queryFn: ({ pageParam, signal }) => listEntitiesPage(name, { limit: 200, offset: pageParam, signal }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.rows.length, 0);
      return last.rows.length > 0 && loaded < last.total ? loaded : undefined;
    },
    enabled,
    retry: false,
  });
}
/** #24：与服务端白名单一致——审计列 + 实体可写列才可排序。 */
const AUDIT_SORT_COLUMNS = ["id", "created_at", "updated_at"];
const EXPORT_PAGE_SIZE = 200;
const EXPORT_MAX_ROWS = 5000;
/** #23：批量写单次最多 500 ID（服务端上限），客户端按 200 分片。 */
const BULK_PAGE_SIZE = 200;
/** #26：列宽约束与固定列宽（复选框/行操作）。 */
const MIN_COL_WIDTH = 60;
const MAX_COL_WIDTH = 600;
const DEFAULT_NEW_COL_WIDTH = 120;
const CHECKBOX_COL_WIDTH = 36;
const ACTIONS_COL_WIDTH = 68;
/** #25：行级报表跳转的维度；networks/domains 无 AE 维度。 */
const ROW_REPORT_DIM: Partial<Record<EntityName, Dim>> = {
  campaigns: "campaignId",
  offers: "offerId",
  landings: "landingId",
  sources: "sourceId",
  flows: "flowId",
};

function storageKey(name: EntityName) {
  return `${COLUMN_STORAGE_PREFIX}${name}.v1`;
}

/** #26：列显隐/顺序/宽度共用一条持久化记录（旧格式为纯 visible 数组，需兼容）。 */
interface ColumnPrefs {
  visible: string[];
  order: string[];
  widths: Record<string, number>;
}

function isWidth(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function defaultPrefs(name: EntityName, allKeys: string[]): ColumnPrefs {
  const visible = defaultVisibleColumns(name).filter((k) => allKeys.includes(k));
  return { visible: visible.length > 0 ? visible : allKeys.slice(), order: allKeys.slice(), widths: {} };
}

function loadPrefs(name: EntityName, allKeys: string[]): ColumnPrefs {
  const fallback = defaultPrefs(name, allKeys);
  try {
    const raw = localStorage.getItem(storageKey(name));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const visible = parsed.filter((k): k is string => allKeys.includes(k));
      return { ...fallback, visible: visible.length > 0 ? visible : fallback.visible };
    }
    if (!parsed || typeof parsed !== "object") return fallback;
    const visibleRaw = Array.isArray(parsed.visible)
      ? parsed.visible.filter((k: unknown): k is string => allKeys.includes(k as string))
      : [];
    const orderRaw = Array.isArray(parsed.order)
      ? parsed.order.filter((k: unknown): k is string => allKeys.includes(k as string))
      : [];
    const widths: Record<string, number> = {};
    if (parsed.widths && typeof parsed.widths === "object") {
      for (const key of allKeys) {
        const w = (parsed.widths as Record<string, unknown>)[key];
        if (isWidth(w)) widths[key] = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(w)));
      }
    }
    return {
      // 新格式里显式空数组表示“全部隐藏”；字段缺失才回退默认。
      visible: Array.isArray(parsed.visible) ? visibleRaw : fallback.visible,
      // 追加缺失列，保证升级/新增列后仍有确定顺序。
      order: [...new Set([...orderRaw, ...allKeys])],
      widths,
    };
  } catch {
    return fallback;
  }
}

function savePrefs(name: EntityName, prefs: ColumnPrefs) {
  try {
    localStorage.setItem(storageKey(name), JSON.stringify(prefs));
  } catch {
    /* 隐私模式/配额满：不阻断表格 */
  }
}

/** #25：URL 状态（刷新可复现）。非法值一律回退默认，不抛错。 */
interface ListUrlState {
  q: string;
  stateFilter: string;
  /** #22：Group 名称 / Source ID / Network ID 过滤（下拉选项来自各自对象）。 */
  groupFilter: string;
  sourceFilter: string;
  networkFilter: string;
  page: number;
  size: number;
  sort: string;
  order: "asc" | "desc";
  /** #47：时间区间入 URL，刷新/分享可恢复。 */
  range: string;
}

function parseUrlState(
  sp: URLSearchParams,
  sortable: Set<string>,
  stateOptions: string[],
  defaultSize: number,
): ListUrlState {
  const rawSize = Number(sp.get("size"));
  const rawPage = Number(sp.get("page"));
  const sort = sp.get("sort") ?? "created_at";
  const state = sp.get("state") ?? "";
  const range = sp.get("range") ?? "24h";
  return {
    q: (sp.get("q") ?? "").slice(0, 100),
    stateFilter: stateOptions.includes(state) ? state : "",
    groupFilter: (sp.get("group") ?? "").slice(0, 200),
    sourceFilter: (sp.get("source") ?? "").slice(0, 128),
    networkFilter: (sp.get("network") ?? "").slice(0, 128),
    page: Number.isInteger(rawPage) && rawPage >= 0 ? rawPage : 0,
    size: PAGE_SIZE_OPTIONS.includes(rawSize) ? rawSize : defaultSize,
    sort: sortable.has(sort) ? sort : "created_at",
    order: (sp.get("order") ?? "").toLowerCase() === "asc" ? "asc" : "desc",
    range: RANGES.some((r) => r.key === range) ? range : "24h",
  };
}

// #54 B3：revenue/profit/roi 为"越大越好"指标，条件染色（红绿+▲▼）；Cost 等保持中性。
const TONE_METRICS = new Set<MetricKey>(["revenue", "profit", "roi"]);

function metricValue(metric: MetricKey, stats: ReportRow | undefined): number | null {
  if (!stats) return null;
  switch (metric) {
    case "revenue":
      return stats.revenue;
    case "profit":
      return stats.profit;
    case "roi":
      return stats.roi;
    default:
      return null;
  }
}

export default function ObjectList({ name }: { name: EntityName }) {
  // #474：L() 在渲染期取词，组件必须订阅语言变更才会在切换后重渲染（否则表头停留在旧语言）。
  useTranslation();
  useDisplayCurrency();
  const help = useHelp();
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const sortableKeys = useMemo(() => new Set([...AUDIT_SORT_COLUMNS, ...config.fields.map((f) => f.key)]), [config]);
  const stateOptions = useMemo(() => ui.filters.find((f) => f.key === "state")?.options ?? [], [ui]);
  // 只在挂载时读 URL：后续输入由本地 state 驱动，避免受控输入被路由回写打断。
  const defaultPageSize = ui.defaultPageSize ?? 25;
  const [init] = useState(() => parseUrlState(params, sortableKeys, stateOptions, defaultPageSize));

  const [search, setSearch] = useState(init.q);
  const [stateFilter, setStateFilter] = useState(init.stateFilter);
  const [groupFilter, setGroupFilter] = useState(init.groupFilter);
  const [sourceFilter, setSourceFilter] = useState(init.sourceFilter);
  const [networkFilter, setNetworkFilter] = useState(init.networkFilter);
  const [favouriteOnly, setFavouriteOnly] = useState(name === "flows" && params.get("favourite") === "1");
  const [range, setRange] = useState(init.range);
  // #53：range 值统一走 DateRangeValue（preset=8 预设任一；custom=手选起止）。
  // #120：custom 区间经 URL since/until 参数还原（读一次挂载初值快照，非法回退 24h）。
  const [dateValue, setDateValue] = useState<DateRangeValue>(() => {
    const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
    if (custom) return { kind: "custom", range: custom };
    return { kind: "preset", key: presetRange(init.range) ?? "24h" };
  });
  const [dateOpen, setDateOpen] = useState(false);
  const [page, setPage] = useState(init.page);
  const [pageSize, setPageSize] = useState(init.size);
  const [selected, setSelected] = useState<string[]>([]);
  // #23：批量动作条——选中数量跨页保留；筛选/页大小变化时清空（见上方 effect）。
  const supportsGroup = config.fields.some((f) => f.key === "group_name");
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selectAllBusy, setSelectAllBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{
    updated: number;
    failed: Array<{ id: string; reason: string }>;
    error?: string;
  } | null>(null);
  // #62：行级 Duplicate——忙碌行 id + 错误提示（409 唯一列冲突）。
  const [dupBusyId, setDupBusyId] = useState<string | null>(null);
  const [dupError, setDupError] = useState<string | null>(null);
  // #147/#303：Cloudflare 附挂行级动作状态。
  const [cfBusyId, setCfBusyId] = useState<string | null>(null);
  const [cfError, setCfError] = useState<string | null>(null);
  // #63：Replace Domain——仅 offers（landings 无 url 字段，HTML 内换域不在本期范围）。
  const supportsReplaceDomain = name === "offers";
  const [replaceDomain, setReplaceDomain] = useState("");
  const [replacePreview, setReplacePreview] = useState<null | {
    applied: number;
    skipped: Array<{ id: string; reason: string }>;
  }>(null);
  // #26：列显隐/顺序/宽度共用持久化（挂载时读一次，变更即写回）。
  const allKeys = useMemo(() => ui.columns.map((c) => c.key), [ui]);
  const [prefs] = useState(() => loadPrefs(name, allKeys));
  const [visible, setVisible] = useState<string[]>(prefs.visible);
  const [colOrder, setColOrder] = useState<string[]>(prefs.order);
  const [widths, setWidths] = useState<Record<string, number>>(prefs.widths);
  const [sort, setSort] = useState(init.sort);
  const [order, setOrder] = useState<"asc" | "desc">(init.order);
  const filterResetKey = JSON.stringify([
    search,
    stateFilter,
    groupFilter,
    sourceFilter,
    networkFilter,
    favouriteOnly,
    pageSize,
    sort,
    order,
    name,
  ]);
  const previousFilterResetKey = useRef(filterResetKey);

  useEffect(() => {
    if (previousFilterResetKey.current === filterResetKey) return;
    previousFilterResetKey.current = filterResetKey;
    setPage(0);
    setSelected([]);
    setBulkResult(null);
    setBulkGroup("");
  }, [filterResetKey]);

  // 筛选/分页/排序写回 URL（replace，不污染 history）；与当前 URL 相同则跳过，避免循环。
  useEffect(() => {
    const next = new URLSearchParams();
    if (search.trim()) next.set("q", search.trim());
    if (stateFilter) next.set("state", stateFilter);
    if (groupFilter) next.set("group", groupFilter);
    if (sourceFilter) next.set("source", sourceFilter);
    if (networkFilter) next.set("network", networkFilter);
    if (name === "flows" && favouriteOnly) next.set("favourite", "1");
    if (page > 0) next.set("page", String(page));
    if (pageSize !== defaultPageSize) next.set("size", String(pageSize));
    if (sort !== "created_at") next.set("sort", sort);
    if (order !== "desc") next.set("order", order);
    // #53/#120：preset 写 range=<key>；custom 写 since/until（YYYY-MM-DD）——互斥不并存。
    if (ui.range && dateValue.kind === "custom") {
      const k = customRangeToQueryValues(dateValue.range);
      next.set("since", k.since);
      next.set("until", k.until);
    } else if (ui.range && dateValue.kind === "preset" && range !== "24h") next.set("range", range);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [
    search,
    stateFilter,
    groupFilter,
    sourceFilter,
    networkFilter,
    favouriteOnly,
    name,
    page,
    pageSize,
    sort,
    order,
    range,
    dateValue,
    params,
    setParams,
    ui.range,
    defaultPageSize,
  ]);

  const q = useQuery({
    queryKey: [
      "entities",
      name,
      page,
      pageSize,
      search.trim(),
      stateFilter,
      groupFilter,
      sourceFilter,
      networkFilter,
      favouriteOnly,
      sort,
      order,
    ],
    queryFn: () =>
      listEntitiesPage(name, {
        limit: pageSize,
        offset: page * pageSize,
        search: search.trim() || undefined,
        state: stateFilter || undefined,
        group: groupFilter || undefined,
        source: sourceFilter || undefined,
        network: networkFilter || undefined,
        favourite: name === "flows" && favouriteOnly ? true : undefined,
        includeCapacity: name === "offers" ? true : undefined,
        sort,
        order,
      }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  // #53：since/until 统一走 DateRangeValue；until 设了上界（日界预设/custom），hours 预设无上界（旧行为）。
  const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);
  const hasMetrics = !!ui.dim || name === "networks";
  const statsQ = useQuery({
    queryKey: ["entity-stats", name, ui.dim, since, until],
    queryFn: () =>
      name === "networks"
        ? fetchNetworkReport(since, until)
        : fetchDimensionReport(ui.dim!, since, { metrics: true, untilIso: until }),
    enabled: hasMetrics,
    retry: false,
  });
  const stats = useMemo(() => {
    const m = new Map<string, ReportRow>();
    for (const r of statsQ.data ?? []) m.set(r.name, r);
    return m;
  }, [statsQ.data]);

  const scopedTotals = name === "sources" || name === "networks";
  const totalIdsQ = useQuery({
    queryKey: ["entity-total-ids", name, search.trim(), stateFilter, groupFilter, sourceFilter, networkFilter],
    enabled: scopedTotals,
    retry: false,
    queryFn: async () => {
      const ids: string[] = [];
      for (let offset = 0; offset < EXPORT_MAX_ROWS; offset += EXPORT_PAGE_SIZE) {
        const result = await listEntitiesPage(name, {
          limit: EXPORT_PAGE_SIZE,
          offset,
          search: search.trim() || undefined,
          state: stateFilter || undefined,
          group: groupFilter || undefined,
          source: sourceFilter || undefined,
          network: networkFilter || undefined,
          sort: "id",
          order: "asc",
        });
        if (result.total > EXPORT_MAX_ROWS) throw new Error("Totals exceed 5000 objects; narrow the filters");
        ids.push(...result.rows.map((row) => String(row.id)));
        if (offset + result.rows.length >= result.total) return ids;
        if (result.rows.length === 0) throw new Error("Object list changed; refresh totals");
      }
      return ids;
    },
  });
  const totalRows = useMemo(() => {
    if (!scopedTotals) return Array.from(stats.values());
    if (!totalIdsQ.data) return [];
    const ids = new Set(totalIdsQ.data);
    return Array.from(stats.values()).filter((row) => ids.has(row.name));
  }, [stats, scopedTotals, totalIdsQ.data]);

  // Campaign 列表的 Flows 列来自 flows 表（参考为每 campaign 的 flow 数）。
  // 归属以服务端派生的 campaign_ids（campaign_flows 关联）为准，不读派生镜像 flows.campaign_id。
  const flowsQ = useQuery({
    queryKey: ["entities", "flows"],
    queryFn: ({ signal }) => listAllEntities("flows", { signal }),
    enabled: name === "campaigns",
    retry: false,
  });
  const flowCount = useMemo(() => flowCountByCampaign(flowsQ.data ?? []), [flowsQ.data]);

  // #22：过滤下拉取真实数据——Groups 名称、Campaign 的 Source ID、Offer 的 Network ID。
  const usesGroupFilter = ui.filters.some((f) => f.key === "group");
  const groupsQ = useFilterOptions("groups", usesGroupFilter || supportsGroup);
  const sourcesQ = useFilterOptions("sources", name === "campaigns");
  const networksQ = useFilterOptions("networks", name === "offers");
  const groupOptions = useMemo(
    () => (groupsQ.data?.pages.flatMap((page) => page.rows) ?? []).map((g) => String(g.name ?? "")).filter(Boolean),
    [groupsQ.data],
  );
  const sourceOptions = useMemo(
    () =>
      (sourcesQ.data?.pages.flatMap((page) => page.rows) ?? []).map((s) => ({
        value: String(s.id),
        label: String(s.name ?? s.id),
      })),
    [sourcesQ.data],
  );
  const networkOptions = useMemo(
    () =>
      (networksQ.data?.pages.flatMap((page) => page.rows) ?? []).map((n) => ({
        value: String(n.id),
        label: String(n.name ?? n.id),
      })),
    [networksQ.data],
  );

  const rows = q.data?.rows ?? [];
  const total = q.data?.total ?? 0;

  // #45：数据收缩后 URL 持久页可能越界（from > to，如 "26 - 24 of 24"）——渲染前 clamp 到末页。
  const maxPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  const safePage = Math.min(page, maxPage);
  const from = total === 0 ? 0 : safePage * pageSize + 1;
  const to = Math.min(total, (safePage + 1) * pageSize);
  const pageIds = rows.map((r) => r.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));

  // #26：列顺序按持久化记录渲染；未记录的列追加在末尾，避免升级后丢列。
  const orderedColumns = useMemo(() => {
    const byKey = new Map(ui.columns.map((c) => [c.key, c]));
    const list: ListColumn[] = [];
    for (const key of colOrder) {
      const col = byKey.get(key);
      if (col) list.push(col);
    }
    for (const col of ui.columns) if (!list.some((x) => x.key === col.key)) list.push(col);
    return list;
  }, [ui, colOrder]);
  const visibleColumns = orderedColumns.filter((c) => visible.includes(c.key));
  const hasWidths = Object.keys(widths).length > 0;
  const colWidth = (key: string) => widths[key] ?? DEFAULT_NEW_COL_WIDTH;
  const tableWidth = hasWidths
    ? CHECKBOX_COL_WIDTH + ACTIONS_COL_WIDTH + visibleColumns.reduce((sum, c) => sum + colWidth(c.key), 0)
    : undefined;

  const cellText = (col: ListColumn, row: EntityRow): string => {
    switch (col.kind) {
      case "id":
        return String(row.id);
      case "name":
        return String(name === "domains" ? (row.hostname ?? "") : (row.name ?? ""));
      case "count":
        return flowsQ.error || flowsQ.isLoading ? "—" : String(flowCount.get(String(row.id)) ?? 0);
      default:
        break;
    }
    if (col.metric) return statsQ.error ? "—" : metricText(col.metric, stats.get(String(row.id)));
    switch (col.key) {
      case "capacity":
        return offerCapacityText(row.capacity);
      case "source":
        return row.default_source_id == null ? "—" : String(row.default_source_id);
      case "group":
        return row.group_name == null ? "—" : String(row.group_name);
      case "features": {
        // F7 #21：参考站 Features 列由三个开关派生。
        const features = [
          Number(row.crawlers) === 1 ? "Crawlers" : null,
          Number(row.admin_dashboard) === 1 ? "Admin" : null,
          Number(row.https_only) === 1 ? "HTTPS" : null,
        ].filter(Boolean);
        return features.length > 0 ? features.join(", ") : "—";
      }
      case "index":
        return row.index_page == null ? "—" : String(row.index_page);
      case "status":
        return row.status == null ? "—" : String(row.status);
      case "check_status":
        // DNS is evidence of records, not of HTTP health or safe origin reachability.
        if (row.check_status === "unverified") return "DNS resolved; HTTP/TLS unverified";
        if (row.check_status === "fail") return "DNS check failed";
        return i18n.t("object.notProbed");
      case "cf_status":
        // #147/#303：external 登记 ≠ attached。文案即语义。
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
      case "registrar":
      case "dns_provider":
        // #436：注册商/DNS 服务商无 WHOIS 通道时保持 NULL → “未探测”，不填假值。
        return row[col.key] == null ? i18n.t("object.notProbed") : String(row[col.key]);
      case "ssl_redirect":
      case "is_ssl":
      case "cloudflare_proxy":
      case "admin_dashboard": {
        // #436：0/1/NULL 三分支——未探测≠No，避免把“没探到”误当“关闭”。
        const raw = row[col.key];
        if (raw == null) return i18n.t("object.notProbed");
        return Number(raw) === 1 ? i18n.t("common.yes") : i18n.t("common.no");
      }
      case "error_status":
      case "error_solution":
        // #436：错误类别/处置文案；成功探测无错误显示 “—”。
        return row[col.key] == null ? "—" : String(row[col.key]);
      case "next_check_at": {
        // #436：下一次计划检查时刻（ISO → 本地可读），未探测显示 “未探测”。
        if (row[col.key] == null) return i18n.t("object.notProbed");
        return String(row[col.key]).replace("T", " ").slice(0, 16);
      }
      case "is_default":
        return Number(row.is_default) === 1 ? "Yes" : "No";
      case "campaign_count":
        // Flow 是共享对象：计数只认服务端派生的 campaign_ids 长度；未关联时显示 0 而不是 “—”。
        return String(Array.isArray(row.campaign_ids) ? (row.campaign_ids as unknown[]).length : 0);
      case "campaign_id":
      case "offer_id":
      case "landing_id":
        return row[col.key] == null ? "—" : String(row[col.key]);
      default:
        return row[col.key] == null ? "—" : String(row[col.key]);
    }
  };

  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportCsv = async () => {
    setExportBusy(true);
    setExportError(null);
    try {
      const all = await listAllEntities(
        name,
        {
          search: search.trim() || undefined,
          state: stateFilter || undefined,
          group: groupFilter || undefined,
          source: sourceFilter || undefined,
          network: networkFilter || undefined,
          favourite: name === "flows" && favouriteOnly ? true : undefined,
          includeCapacity: name === "offers" ? true : undefined,
          sort,
          order,
        },
        { maxRows: EXPORT_MAX_ROWS },
      );
      const head = visibleColumns.map((c) => csvCell(c.label)).join(",");
      const body = all.map((r) => visibleColumns.map((c) => csvCell(cellText(c, r))).join(","));
      downloadCsvAndRecord(`${name}-${range}.csv`, [head, ...body].join("\r\n"));
    } catch (error) {
      setExportError(`Export failed: ${(error as Error).message}. No file was downloaded.`);
    } finally {
      setExportBusy(false);
    }
  };

  const toggleSort = (key: string) => {
    if (!sortableKeys.has(key)) return;
    if (sort === key) setOrder((o) => (o === "asc" ? "desc" : "asc"));
    else {
      setSort(key);
      setOrder("asc");
    }
  };

  const reorderColumns = (keys: string[]) => {
    const next = reorderVisibleSlots(colOrder, keys);
    setColOrder(next);
    savePrefs(name, { visible, order: next, widths });
  };
  const reorder = useColumnReorder(
    visibleColumns.map((column) => column.key),
    reorderColumns,
  );

  /** #26：拖拽调宽——首次拖动时按当前实际宽度冻结全部可见列，之后仅改目标列。 */
  const startResize = (key: string, e: ReactPointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget.closest("th") as HTMLElement | null;
    const table = th?.closest("table") as HTMLElement | null;
    if (!th || !table) return;
    const ths = Array.from(table.querySelectorAll("thead th")).slice(1, -1);
    const seeded: Record<string, number> = {};
    visibleColumns.forEach((c, i) => {
      const w = ths[i]?.getBoundingClientRect().width ?? 0;
      if (w > 0) seeded[c.key] = Math.round(w);
    });
    const startX = e.clientX;
    const startW = seeded[key] ?? Math.round(th.getBoundingClientRect().width);
    const onMove = (ev: PointerEvent) => {
      const w = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(startW + ev.clientX - startX)));
      setWidths({ ...seeded, [key]: w });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setWidths((cur) => {
        savePrefs(name, { visible, order: colOrder, widths: cur });
        return cur;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const resetColumns = () => {
    const next = defaultPrefs(name, allKeys);
    setVisible(next.visible);
    setColOrder(next.order);
    setWidths(next.widths);
    savePrefs(name, next);
  };

  /** #25：行级 Export——列与当前可见列一致，只含该行。 */
  const exportRow = (row: EntityRow) => {
    const head = visibleColumns.map((c) => csvCell(c.label)).join(",");
    const body = visibleColumns.map((c) => csvCell(cellText(c, row))).join(",");
    downloadCsvAndRecord(`${name}-${row.id}.csv`, [head, body].join("\r\n"));
  };

  /** #25：行级报表入口——复用 Create report 的分组查询（口径与全局报表一致）。 */
  const reportHref = (row: EntityRow): string | null => {
    const dim = ROW_REPORT_DIM[name];
    return dim ? `/reports/create?dim=${dim}&value=${encodeURIComponent(row.id)}` : null;
  };

  /** #62：归档行不可复制（status 或 state === "archived"；campaigns/flows 用 state，其余用 status）。 */
  const isArchived = (row: EntityRow): boolean => row.status === "archived" || row.state === "archived";

  /** #62：行级 Duplicate——POST 同 payload + name 后缀 " (copy)"；409 唯一列冲突提示；成功后刷新。 */
  const duplicateRow = async (row: EntityRow) => {
    setDupBusyId(String(row.id));
    setDupError(null);
    // name 列 key 各对象不同（domains=hostname），取 ui.columns 的 name 列。
    const nameKey = ui.columns.find((c) => c.kind === "name")?.key ?? "name";
    try {
      // id/审计列由服务端生成，剔除后 POST（payload = 同行字段 + name 后缀）。
      const payload: Record<string, unknown> = { ...row };
      delete payload.id;
      delete payload.created_at;
      delete payload.updated_at;
      if (typeof payload[nameKey] === "string") payload[nameKey] = `${payload[nameKey]} (copy)`;
      if (name === "flows") await cloneFlow(String(row.id));
      else await createEntity(name, payload);
      void refreshEntityCache(qc, name);
      refresh();
    } catch (e) {
      // 唯一列冲突（offers.url / domains.hostname / groups.name）→ 409；前端只提示不重试。
      setDupError((e as Error).message || "duplicate failed");
    } finally {
      setDupBusyId(null);
    }
  };

  /** #147/#303：Domains 行级 Cloudflare 附挂/解除（幂等）。action 依 cf_status 判向；成功后刷新。 */
  const toggleCf = async (row: EntityRow) => {
    if (name !== "domains") return;
    setCfBusyId(String(row.id));
    setCfError(null);
    try {
      const action = row.cf_status === "attached" ? "detach" : "attach";
      await apiFetch(`/api/admin/domains/${row.id}/${action}`, { method: "POST" });
      void refreshEntityCache(qc, name);
      refresh();
    } catch (e) {
      setCfError((e as Error).message || "cloudflare operation failed");
    } finally {
      setCfBusyId(null);
    }
  };

  const toggleSelected = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  /** #23：反选当前页（其余页的选中状态保持不变）。 */
  const invertPage = () =>
    setSelected((cur) => {
      const next = new Set(cur);
      for (const id of pageIds) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return [...next];
    });

  /** #23：把全选语义定死为“当前过滤条件下的全部行”，上限与 Export 一致（5000）。 */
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
          search: search.trim() || undefined,
          state: stateFilter || undefined,
          group: groupFilter || undefined,
          source: sourceFilter || undefined,
          network: networkFilter || undefined,
          favourite: name === "flows" && favouriteOnly ? true : undefined,
          sort,
          order,
        });
        ids.push(...data.rows.map((r) => r.id));
        if (data.rows.length === 0) break;
      }
      setSelected([...new Set(ids)]);
    } catch (e) {
      setBulkResult({ updated: 0, failed: [], error: (e as Error).message });
    } finally {
      setSelectAllBusy(false);
    }
  };

  /** #23：批量分配 Group；按 200 分片，汇总成功/失败计数并保留失败项供重试。 */
  const runBulkAssign = async () => {
    if (!bulkGroup || selected.length === 0) return;
    const count = selected.length;
    const confirmed = window.confirm(
      `Assign ${count} selected ${count === 1 ? "object" : "objects"} to group "${bulkGroup}"?`,
    );
    if (!confirmed) return;
    setBulkBusy(true);
    setBulkResult(null);
    let updated = 0;
    let processed = 0;
    const succeeded: string[] = [];
    const failed: Array<{ id: string; reason: string }> = [];
    try {
      for (let i = 0; i < selected.length; i += BULK_PAGE_SIZE) {
        const ids = selected.slice(i, i + BULK_PAGE_SIZE);
        const res = await bulkAssignGroup(name, ids, bulkGroup);
        const failedIds = new Set(res.failed.map((failure) => failure.id));
        succeeded.push(...ids.filter((id) => !failedIds.has(id)));
        updated += res.updated;
        failed.push(...res.failed);
        processed += ids.length;
      }
      setBulkResult({ updated, failed });
    } catch (e) {
      // 请求失败：未处理的 ID 保留为失败项，避免选择被清空后无法重试。
      failed.push(...selected.slice(processed).map((id) => ({ id, reason: "request failed" })));
      setBulkResult({ updated, failed, error: (e as Error).message });
    } finally {
      setBulkBusy(false);
      void refreshEntityCache(qc, name, succeeded);
    }
    // 成功项从选择中移除；失败项保留，便于修正后重试。
    setSelected(failed.map((f) => f.id));
    if (failed.length === 0) setBulkGroup("");
  };

  /** #63：把选中行 url 的 host 替换为目标域名；path/query 保留，非法 URL 行跳过。逐行 PUT 计数。 */
  const replaceHost = (url: string, host: string): string | null => {
    try {
      const u = new URL(url);
      u.host = host;
      return u.toString();
    } catch {
      return null;
    }
  };
  const runReplaceDomain = async () => {
    const host = replaceDomain.trim().toLowerCase();
    if (!host || selected.length === 0) return;
    // 逐行展开 diff：skipped = 非法 URL（新 URL 为 null）或 URL 中 host 已等于目标。
    let confirmApplied = 0;
    const skipped: Array<{ id: string; reason: string }> = [];
    for (const id of selected) {
      const row = rows.find((r) => r.id === id);
      const url = typeof row?.url === "string" ? row.url : "";
      const next = url ? replaceHost(url, host) : null;
      if (!next) skipped.push({ id, reason: url ? "invalid URL" : "no URL field" });
      else if (next === url) skipped.push({ id, reason: "host already replaced" });
      else confirmApplied += 1;
    }
    const confirmed = window.confirm(
      `Replace domain in ${confirmApplied} of ${selected.length} selected offers with "${host}"? ` +
        `${skipped.length > 0 ? `${skipped.length} skipped (invalid/no URL). ` : ""}` +
        "Path and query are preserved. Applied rows are saved immediately (no rollback).",
    );
    if (!confirmed) return;
    setBulkBusy(true);
    setBulkResult(null);
    let applied = 0;
    const succeeded: string[] = [];
    const putFailed: Array<{ id: string; reason: string }> = [];
    try {
      for (const id of selected) {
        if (skipped.some((s) => s.id === id)) continue;
        const row = rows.find((r) => r.id === id);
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
        } catch (e) {
          putFailed.push({ id, reason: (e as Error).message });
        }
      }
      // 结果汇总：预览期 skipped（no URL/已替换）与 PUT 失败都入列表，供 alert 展示。
      setReplacePreview({ applied, skipped: [...skipped, ...putFailed] });
    } finally {
      setBulkBusy(false);
      void refreshEntityCache(qc, name, succeeded);
    }
    // 成功项移出选择；结果明细中列出的行（预览 skipped + PUT 失败）保留在选择中，
    // 与 #62 bulk-assign 部分失败语义一致（结果文本列出的行 = 保留选中）。
    setSelected([...new Set([...skipped, ...putFailed])].map((f) => f.id));
    if (putFailed.length === 0) {
      setReplaceDomain("");
    }
  };

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["entities", name] });
    if (hasMetrics) void qc.invalidateQueries({ queryKey: ["entity-stats", name, ui.dim] });
    if (scopedTotals) void qc.invalidateQueries({ queryKey: ["entity-total-ids", name] });
    if (name === "campaigns") void qc.invalidateQueries({ queryKey: ["entities", "flows"] });
  };

  return (
    <section className="entity-page" data-testid={`object-list-${name}`}>
      {/* #44：参考实现列表页无 h1（卡 §34），页面标识由 data-testid 承载。 */}

      <div className="flex flex-wrap items-center gap-2">
        <Link to={`${config.path}/new`} className="tc-btn tc-btn-primary min-w-[72.6px]" data-testid="object-create">
          {L(ui.createLabel)}
        </Link>
        {ui.groups && (
          <Link to="/groups" className="tc-btn" data-testid="groups-link">
            {L("Groups")}
          </Link>
        )}
        <input
          aria-label={L("搜索")}
          className="tc-input w-[208px]"
          placeholder={L(ui.searchPlaceholder)}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <a
          className="tc-link ml-2 inline-flex items-center gap-1"
          href="#"
          data-testid="entity-help"
          onClick={(e) => {
            e.preventDefault();
            help.open(entityHelpTopic(name));
          }}
        >
          <Icon name="external" width={14} height={14} />
          {L(ui.help)}
        </a>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {name === "flows" && <FlowFavouriteFilter value={favouriteOnly} onChange={setFavouriteOnly} />}
        {ui.filters.map((f) => {
          const enabled = !!f.enabled;
          const optionsQuery =
            f.key === "group" ? groupsQ : f.key === "source" ? sourcesQ : f.key === "network" ? networksQ : null;
          // #22：group/source/network 的选项来自真实对象；其余用静态枚举。
          const options =
            f.key === "group"
              ? groupOptions.map((v) => ({ value: v, label: v }))
              : f.key === "source"
                ? sourceOptions
                : f.key === "network"
                  ? networkOptions
                  : (f.options ?? []).map((o) => ({ value: o, label: o }));
          const value =
            f.key === "state"
              ? stateFilter
              : f.key === "group"
                ? groupFilter
                : f.key === "source"
                  ? sourceFilter
                  : f.key === "network"
                    ? networkFilter
                    : "";
          return (
            <div key={f.key} className="inline-flex flex-wrap items-center gap-1">
              <select
                key={f.key}
                data-testid={`filter-${f.key}`}
                aria-label={L(f.label)}
                className={`tc-select ${
                  f.key === "group" || f.key === "source"
                    ? "w-[276px]"
                    : f.key === "network"
                      ? "w-[286px]"
                      : f.key === "dns"
                        ? "w-[210px]"
                        : "w-[170px]"
                }`}
                value={value}
                disabled={!enabled}
                title={enabled ? undefined : L("Not captured yet")}
                onChange={(e) => {
                  const next = e.target.value;
                  if (f.key === "state") setStateFilter(next);
                  else if (f.key === "group") setGroupFilter(next);
                  else if (f.key === "source") setSourceFilter(next);
                  else if (f.key === "network") setNetworkFilter(next);
                }}
              >
                <option value="">{L(f.label)}</option>
                {value && !options.some((option) => option.value === value) && <option value={value}>{value}</option>}
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {optionsQuery?.hasNextPage && (
                <button
                  type="button"
                  className="tc-btn"
                  data-testid={`filter-load-more-${f.key}`}
                  aria-label={L("Load more") + " " + L(f.label)}
                  disabled={optionsQuery.isFetchingNextPage}
                  onClick={() => void optionsQuery.fetchNextPage()}
                >
                  {L("Load more")}
                </button>
              )}
              {optionsQuery?.error && (
                <span role="alert" className="text-xs text-[var(--tc-neg)]">
                  Options unavailable.{" "}
                  <button type="button" className="underline" onClick={() => void optionsQuery.refetch()}>
                    Retry
                  </button>
                </span>
              )}
            </div>
          );
        })}
        {ui.range && (
          // #53：统一 DateRange 组件（8 预设 + 手选起止）；aria-label 保持 #47 e2e 锚点。
          <div className="relative">
            <button
              type="button"
              aria-label={L("时间范围")}
              className="tc-select flex h-[36px] w-[170px] items-center justify-between px-3 text-left"
              aria-expanded={dateOpen}
              onClick={() => setDateOpen((v) => !v)}
            >
              <span className="truncate">
                {dateValue.kind === "custom"
                  ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
                  : (RANGES.find((r) => r.key === range)?.label ?? "Today")}
              </span>
              <Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />
            </button>
            {dateOpen && (
              <DateRange
                ariaLabel={L("时间范围")}
                value={dateValue}
                onChange={(v) => {
                  setDateValue(v);
                  if (v.kind === "preset") setRange(v.key);
                }}
                onClose={() => setDateOpen(false)}
              />
            )}
          </div>
        )}
        <button type="button" aria-label={L("刷新")} className="tc-btn tc-icon-btn" onClick={refresh}>
          <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
        </button>
        <ColumnPicker
          columns={orderedColumns.map((c) => ({ key: c.key, label: L(c.label) }))}
          visible={visibleColumns.map((column) => column.key)}
          onReorder={reorderColumns}
          onChange={(next) => {
            setVisible(next);
            savePrefs(name, { visible: next, order: colOrder, widths });
          }}
          onToggle={(key) => {
            const next = visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key];
            setVisible(next);
            savePrefs(name, { visible: next, order: colOrder, widths });
          }}
          onReset={resetColumns}
          label={L("列设置")}
        />
      </div>

      {/* #23：批量动作条——仅在选中时出现；数量跨页累计，筛选/页大小变更会清空。 */}
      {selected.length > 0 && (
        <div
          className="mt-2 flex flex-wrap items-center gap-2 rounded border border-[var(--tc-border-divider)] bg-[var(--tc-surface-muted2)] px-2 py-2"
          data-testid="bulk-bar"
        >
          <span className="text-sm font-medium" data-testid="bulk-count">
            {selected.length} selected
          </span>
          <span className="text-xs text-[var(--tc-muted)]">
            Selection is kept across pages; changing filters clears it.
          </span>
          {selected.length < total && (
            <button
              type="button"
              className="tc-btn"
              data-testid="bulk-select-all"
              disabled={selectAllBusy}
              onClick={() => void selectAllMatching()}
            >
              {selectAllBusy
                ? "Selecting…"
                : `Select all ${Math.min(total, EXPORT_MAX_ROWS)}${total > EXPORT_MAX_ROWS ? " (max)" : ""}`}
            </button>
          )}
          <button type="button" className="tc-btn" data-testid="bulk-invert-page" onClick={invertPage}>
            Invert page
          </button>
          <button
            type="button"
            className="tc-btn"
            data-testid="bulk-clear"
            onClick={() => {
              setSelected([]);
              setBulkResult(null);
              setBulkGroup("");
            }}
          >
            Clear
          </button>
          {supportsGroup && (
            <>
              <select
                aria-label="Bulk group"
                className="tc-select w-[220px]"
                data-testid="bulk-group-select"
                value={bulkGroup}
                disabled={bulkBusy || groupOptions.length === 0}
                onChange={(e) => setBulkGroup(e.target.value)}
              >
                <option value="">{groupOptions.length === 0 ? "No groups available" : "Assign to group…"}</option>
                {groupOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                data-testid="bulk-assign"
                disabled={!bulkGroup || bulkBusy}
                onClick={() => void runBulkAssign()}
              >
                {bulkBusy ? "Assigning…" : "Assign"}
              </button>
            </>
          )}
          {supportsReplaceDomain && (
            <>
              <input
                aria-label="Replace with domain"
                className="tc-input w-[220px]"
                placeholder="new-domain.com"
                data-testid="bulk-replace-domain-input"
                value={replaceDomain}
                disabled={bulkBusy}
                onChange={(e) => {
                  setReplaceDomain(e.target.value);
                  setReplacePreview(null);
                }}
              />
              <button
                type="button"
                className="tc-btn"
                data-testid="bulk-replace-domain"
                disabled={!replaceDomain.trim() || bulkBusy}
                onClick={() => void runReplaceDomain()}
              >
                {bulkBusy ? "Replacing…" : "Replace Domain"}
              </button>
            </>
          )}
        </div>
      )}
      {bulkResult && (
        <p
          role={bulkResult.error || bulkResult.failed.length > 0 ? "alert" : "status"}
          data-testid="bulk-result"
          className={`mt-2 text-sm ${
            bulkResult.error || bulkResult.failed.length > 0
              ? "text-[var(--tc-warning-text)]"
              : "text-[var(--tc-success-strong)]"
          }`}
        >
          {bulkResult.error
            ? `Bulk action stopped after ${bulkResult.updated} update(s)${
                bulkResult.failed.length > 0 ? `; ${bulkResult.failed.length} not applied` : ""
              }: ${bulkResult.error}`
            : `Assigned ${bulkResult.updated} of ${bulkResult.updated + bulkResult.failed.length}${
                bulkResult.failed.length > 0 ? `; ${bulkResult.failed.length} failed` : ""
              }`}
        </p>
      )}
      {/* #63：Replace Domain 结果——成功计数 + 失败原因（逐行 PUT，无回滚）。 */}
      {replacePreview && (
        <p
          role={replacePreview.skipped.length > 0 ? "alert" : "status"}
          data-testid="replace-domain-result"
          className={`mt-2 text-sm ${
            replacePreview.skipped.length > 0 ? "text-[var(--tc-warning-text)]" : "text-[var(--tc-success-strong)]"
          }`}
        >
          {`Replaced domain in ${replacePreview.applied} offer(s)${
            replacePreview.skipped.length > 0
              ? `; ${replacePreview.skipped.length} failed: ${replacePreview.skipped
                  .map((s) => `${s.id} (${s.reason})`)
                  .join(", ")}`
              : ""
          }`}
        </p>
      )}

      {q.isLoading && <p className="mt-3 text-sm text-[var(--tc-muted)]">Loading…</p>}
      {q.error && (
        <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          Load failed: {(q.error as Error).message}
        </p>
      )}
      {totalIdsQ.error && (
        <p role="alert" className="mt-2 text-sm text-[var(--tc-warning-text)]">
          Totals failed: {(totalIdsQ.error as Error).message}
        </p>
      )}
      {flowsQ.error && name === "campaigns" && (
        <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          Flow counts unavailable: {(flowsQ.error as Error).message}
        </p>
      )}
      {statsQ.error && (
        <p role="alert" className="mt-2 text-sm text-[var(--tc-warning-text)]">
          Metrics failed: {(statsQ.error as Error).message}
        </p>
      )}
      {/* #62：行级 Duplicate 失败（含 409 唯一列冲突）提示。 */}
      {dupError && (
        <p role="alert" className="mt-2 text-sm text-[var(--tc-neg)]" data-testid="duplicate-error">
          Duplicate failed: {dupError}
        </p>
      )}

      {name === "networks" && (
        <p className="mt-2 text-xs text-[var(--tc-muted)]" data-testid="network-metrics-note">
          Metrics group offers by their current network. Moving an offer reassigns its historical totals. Offers
          includes archived offers.
        </p>
      )}

      {/* relative：把表内绝对定位元素（如 sr-only）约束在滚动容器内，
          否则其静态位置会把 documentElement.scrollWidth 撑出视口（#25 视觉基线回归）。 */}
      {!q.error && (
        <div className="relative mt-3 overflow-x-auto border-y border-[var(--tc-border)]">
          <table
            className={`tc-table ${hasWidths ? "tc-table-fixed" : ""}`}
            style={tableWidth ? { width: tableWidth } : undefined}
            data-testid="entity-table"
          >
            {hasWidths && (
              <colgroup>
                <col style={{ width: CHECKBOX_COL_WIDTH }} />
                {visibleColumns.map((c) => (
                  <col key={c.key} style={{ width: colWidth(c.key) }} />
                ))}
                <col style={{ width: ACTIONS_COL_WIDTH }} />
              </colgroup>
            )}
            <thead>
              <tr data-column-order-group>
                <th className="w-[36px]">
                  <input
                    type="checkbox"
                    aria-label={L("全选本页")}
                    checked={allOnPage}
                    onChange={() =>
                      setSelected((cur) =>
                        allOnPage ? cur.filter((id) => !pageIds.includes(id)) : [...new Set([...cur, ...pageIds])],
                      )
                    }
                  />
                </th>
                {visibleColumns.map((c) => {
                  const sortable = sortableKeys.has(c.key);
                  const active = sort === c.key;
                  return (
                    <th
                      key={c.key}
                      {...reorder.headerProps(c.key)}
                      data-col-key={c.key}
                      aria-sort={active ? (order === "asc" ? "ascending" : "descending") : undefined}
                      className={`relative ${c.align === "right" ? "text-right" : ""} ${
                        reorder.over === c.key ? "tc-th-drop" : ""
                      }`}
                    >
                      <span className={`inline-flex items-center gap-2 ${c.align === "right" ? "justify-end" : ""}`}>
                        {sortable ? (
                          <button
                            type="button"
                            className="tc-th-sort block max-w-[84px] truncate"
                            title={c.hint ? L(c.hint) : L(c.label)}
                            data-sort-key={c.key}
                            onClick={() => toggleSort(c.key)}
                          >
                            {L(c.label)}
                          </button>
                        ) : (
                          <span className="block max-w-[84px] truncate" title={c.hint ? L(c.hint) : L(c.label)}>
                            {L(c.label)}
                          </span>
                        )}
                        {/* #26：六点手柄即拖拽源；键盘用 Alt+←/→ 调序（不阻断排序/点击主路径）。 */}
                        <button
                          type="button"
                          className="tc-drag-handle"
                          aria-label={`调整列序 ${L(c.label)}`}
                          title={L("拖拽调整列序；Alt+← / Alt+→ 键盘移动")}
                          data-drag-key={c.key}
                          {...reorder.handleProps(c.key)}
                        >
                          <DragHandle />
                        </button>
                      </span>
                      {/* #26：列宽拖拽手柄（触控用 pointer 事件）。 */}
                      <span
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`调整列宽 ${L(c.label)}`}
                        className="tc-col-resize"
                        data-testid={`col-resize-${c.key}`}
                        onPointerDown={(e) => startResize(c.key, e)}
                      />
                    </th>
                  );
                })}
                <th className="w-[68px]">
                  <span className="sr-only">{L("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${row.id}`}
                      checked={selected.includes(row.id)}
                      onChange={() => toggleSelected(row.id)}
                    />
                  </td>
                  {visibleColumns.map((c) => (
                    <td key={c.key} className={c.align === "right" ? "text-right" : ""}>
                      {c.kind === "name" ? (
                        <span className="inline-flex items-center gap-1">
                          {name === "flows" && (
                            <FlowFavouriteButton
                              flowId={String(row.id)}
                              flowName={String(row.name ?? row.id)}
                              isFavourite={Number(row.is_favourite) === 1}
                            />
                          )}
                          <Link
                            className="tc-link max-w-[130px] truncate"
                            title={
                              name === "flows"
                                ? `Used by ${Array.isArray(row.campaign_ids) ? (row.campaign_ids as unknown[]).length : 0} campaigns`
                                : String(cellText(c, row))
                            }
                            to={`${config.path}/${row.id}`}
                          >
                            {cellText(c, row)}
                          </Link>
                        </span>
                      ) : c.metric && TONE_METRICS.has(c.metric) ? (
                        statsQ.error ? (
                          "—"
                        ) : (
                          <ToneValue
                            value={metricValue(c.metric, stats.get(String(row.id)))}
                            text={metricText(c.metric, stats.get(String(row.id)))}
                          />
                        )
                      ) : c.key === "check_status" ? (
                        // #50 健康 tooltip：title 承载错误摘要与探测时刻（fail 时排障入口）。
                        <span
                          title={
                            row.error_note
                              ? `${row.error_note}${row.last_checked_at ? `（${row.last_checked_at}）` : ""}`
                              : (row.last_checked_at as string | undefined) || undefined
                          }
                          className={row.check_status === "fail" ? "tc-neg" : ""}
                        >
                          {cellText(c, row)}
                        </span>
                      ) : c.key === "cf_status" ? (
                        // #147/#303：附挂状态 tooltip；error 态带失败摘要。
                        <span
                          title={
                            row.cf_status === "error"
                              ? (row.cf_err_note as string | undefined) || undefined
                              : (row.cf_attached_at as string | undefined) || undefined
                          }
                          className={row.cf_status === "error" ? "tc-neg" : ""}
                        >
                          {cellText(c, row)}
                        </span>
                      ) : (
                        <span className="block max-w-[80px] truncate" title={String(cellText(c, row))}>
                          {cellText(c, row)}
                        </span>
                      )}
                    </td>
                  ))}
                  <td>
                    {/* #25：行级报表 / 行级 Export；无 AE 维度的对象报表入口禁用并说明原因。 */}
                    <span className="inline-flex items-center gap-1">
                      {reportHref(row) ? (
                        <Link
                          className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--tc-active)]"
                          to={reportHref(row)!}
                          aria-label={`报表 ${row.id}`}
                          data-testid={`row-report-${row.id}`}
                        >
                          <Icon name="reports" width={15} height={15} className="text-[var(--tc-muted)]" />
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded text-[var(--tc-text-faint)]"
                          aria-label={`报表 ${row.id}`}
                          title={L("该对象没有报表维度")}
                          disabled
                        >
                          <Icon name="reports" width={15} height={15} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--tc-active)]"
                        aria-label={`导出 ${row.id}`}
                        data-testid={`row-export-${row.id}`}
                        onClick={() => exportRow(row)}
                      >
                        <Icon name="download" width={15} height={15} className="text-[var(--tc-muted)]" />
                      </button>
                      {/* #147/#303：Domains 行级 Cloudflare 附挂/解除（external ≠ attached）。 */}
                      {name === "domains" &&
                        (isArchived(row) ? (
                          <button
                            type="button"
                            disabled
                            className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded text-[var(--tc-text-faint)]"
                            aria-label={`附挂 ${row.id}`}
                            title="Archived domains cannot be (re)attached; restore it first"
                          >
                            <Icon name="link" width={15} height={15} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--tc-active)]"
                            aria-label={`${row.cf_status === "attached" ? "解除附挂" : "附挂"} ${row.id}`}
                            data-testid={`row-cf-${row.id}`}
                            disabled={cfBusyId === String(row.id)}
                            title={row.cf_status === "attached" ? "Detach from Cloudflare" : "Attach to Cloudflare"}
                            onClick={() => void toggleCf(row)}
                          >
                            <Icon
                              name={row.cf_status === "attached" ? "link" : "link-off"}
                              width={15}
                              height={15}
                              className="text-[var(--tc-muted)]"
                            />
                          </button>
                        ))}
                      {/* #62：行级 Duplicate——归档行禁复制（禁用态+原因），同名唯一列冲突提示 409。 */}
                      {isArchived(row) ? (
                        <button
                          type="button"
                          className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded text-[var(--tc-text-faint)]"
                          aria-label={`复制 ${row.id}`}
                          title="Archived rows cannot be duplicated"
                          disabled
                        >
                          <Icon name="copy" width={15} height={15} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--tc-active)]"
                          aria-label={`复制 ${row.id}`}
                          data-testid={`row-duplicate-${row.id}`}
                          disabled={dupBusyId === String(row.id)}
                          onClick={() => void duplicateRow(row)}
                        >
                          <Icon name="copy" width={15} height={15} className="text-[var(--tc-muted)]" />
                        </button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
              {!q.isLoading && rows.length === 0 && (
                <tr>
                  <td
                    colSpan={visibleColumns.length + 2}
                    className="py-8 text-center text-sm text-[var(--tc-text-muted)]"
                    data-testid="entity-empty"
                  >
                    No data
                  </td>
                </tr>
              )}
              {/* #46：参考网格的 Σ 聚合尾行——基于当前过滤下 dimension report 全行；无指标列时不渲染。 */}
              {hasMetrics && visibleColumns.some((c) => c.metric) && (
                <tr data-testid="entity-totals">
                  <td>
                    <span className="sr-only">Totals</span>
                  </td>
                  {visibleColumns.map((c) => (
                    <td
                      key={c.key}
                      className={c.align === "right" ? "text-right tabular-nums font-medium" : "font-medium"}
                    >
                      {c.metric
                        ? statsQ.error
                          ? "—"
                          : (totalsText(c.metric, totalRows) ?? "—")
                        : c.kind === "name"
                          ? "Σ"
                          : ""}
                    </td>
                  ))}
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {exportError && (
        <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          {exportError}
        </p>
      )}
      {name === "domains" && cfError && (
        <p role="alert" data-testid="cf-error" className="mt-3 text-sm text-[var(--tc-neg)]">
          Cloudflare: {cfError}
        </p>
      )}
      <Pagination
        pageSize={pageSize}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        onPageSize={setPageSize}
        from={from}
        to={to}
        total={total}
        hasPrev={safePage > 0}
        hasNext={to < total}
        onPrev={() => setPage((p) => Math.max(0, p - 1))}
        onNext={() => setPage((p) => p + 1)}
        onExport={() => {
          void exportCsv();
        }}
        exportDisabled={total === 0 || exportBusy || Boolean(q.error)}
      />
    </section>
  );
}
