// ObjectList.tsx —— M6.3 对象线统一列表模板。
// 对齐参考：两行工具条（Create/Groups/Search/help + 过滤/刷新/齿轮）、
// 复选框 + ID + Name 表格、底部 prev/next/页大小/区间 + Export 分裂按钮。
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";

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
import { apiFetch, ApiError } from "../lib/api";
import { beginCsvExport, downloadRowsCsvAndRecord } from "../lib/exports";
import { cloneFlow } from "../lib/flow-clone";
import { refreshEntityCache } from "../lib/entity-cache";
import {
  createEntity,
  entityConfig,
  bulkAssignGroup,
  getEntity,
  listAllEntities,
  listEntitiesPage,
  updateEntity,
  type EntityName,
  type EntityRow,
} from "../lib/entities";
import { defaultVisibleColumns, ENTITY_UI, type ListColumn, type MetricKey } from "../lib/entity-ui";
import { metricText, totalsText } from "../lib/entity-metrics";
import {
  classifyReconciled,
  makeSelectionEpoch,
  maskBulkReason,
  runBulkGroupAssignment,
  type ReconcileClassification,
  type SelectionEpoch,
} from "../lib/bulk-group";
import { fetchDimensionReport, fetchNetworkReport, presetRange, RANGES, type Dim, type ReportRow } from "../lib/report";
// #120：custom 区间 URL 序列化（YYYY-MM-DD，UTC+8 日界）。
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
import { useDisplayCurrency } from "../lib/display-currency";
import { entityHelpTopic } from "../lib/help";
import { useHelp } from "./HelpPanel";
import i18n from "../lib/i18n";
import { L } from "../lib/ui-label";
import { canRead, canWrite, sessionIdentity, useMe } from "../lib/use-me";
import { useTranslation } from "react-i18next";
import QueryErrorNotice from "./QueryErrorNotice";
// #539：分页控件共享页数学（服务器 offset 预算 / 页码窗口 / 跳页解析）。
import { clampUrlPage, maxOffsetPage, totalPages } from "../lib/pagination";

const COLUMN_STORAGE_PREFIX = "entity.columns.";
const PAGE_SIZE_OPTIONS = [25, 50, 100, 250, 500, 1000];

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
  /** #540：With clicks（Sources）——URL clicks=1 恢复。 */
  clicks: boolean;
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
  // size 先定（受白名单约束），再按服务器 offset 预算 clamp page，保证 offset = page * size ≤ 100000。
  const size = PAGE_SIZE_OPTIONS.includes(rawSize) ? rawSize : defaultSize;
  return {
    q: (sp.get("q") ?? "").slice(0, 100),
    stateFilter: stateOptions.includes(state) ? state : "",
    groupFilter: (sp.get("group") ?? "").slice(0, 200),
    sourceFilter: (sp.get("source") ?? "").slice(0, 128),
    networkFilter: (sp.get("network") ?? "").slice(0, 128),
    page: Number.isInteger(rawPage) && rawPage >= 0 ? clampUrlPage(rawPage, size) : 0,
    size,
    sort: sortable.has(sort) ? sort : "created_at",
    order: (sp.get("order") ?? "").toLowerCase() === "asc" ? "asc" : "desc",
    range: RANGES.some((r) => r.key === range) ? range : "24h",
    clicks: sp.get("clicks") === "1",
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
  useLocation();
  return <ObjectListBody key={name === "offers" || name === "campaigns" ? sessionIdentity() : "entity"} name={name} />;
}

function ObjectListBody({ name }: { name: EntityName }) {
  // #474：L() 在渲染期取词，组件必须订阅语言变更才会在切换后重渲染（否则表头停留在旧语言）。
  useTranslation();
  useDisplayCurrency();
  const help = useHelp();
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  // #614：Legacy 与 Mantine 同一权限判定（fail-closed；服务端 403 仍最终裁决）——只读成员可浏览、写入口隐藏。
  const { me: sessionMe, loaded: meLoaded } = useMe();
  const writable = meLoaded && canWrite(sessionMe, name);
  // #614-C21：Offer 列表仅在当前会话已验证可读时读/渲染；身份键隔离列表与汇总缓存（同文档切换不被旧账号快照污染）。
  const offersReadable = name !== "offers" || (meLoaded && canRead(sessionMe, "offers"));
  const offersIdentity = name === "offers" ? sessionIdentity() : undefined;
  // #538/#486：Campaigns（权限门控的 Flows 投影）与 Offers 一样按会话身份隔离缓存/重挂载。
  const campaignsIdentity = name === "campaigns" ? sessionIdentity() : undefined;
  const listIdentity = offersIdentity ?? campaignsIdentity;
  const assertOfferReadSession = () => {
    if (name === "offers" && (!offersReadable || offersIdentity !== sessionIdentity()))
      throw new Error("offers read permission required");
  };
  const assertOfferWriteSession = () => {
    assertOfferReadSession();
    if (name === "offers" && !writable) throw new Error("offers write permission required");
  };
  // #486：Campaign 权限门控的 Flow 投影/导出/批量全程绑定发起账号——逐次校验原会话，禁止动态换号续跑旧任务。
  const assertCampaignReadSession = () => {
    if (name === "campaigns" && campaignsIdentity !== sessionIdentity())
      throw new Error("campaign session changed; refresh to continue");
  };
  const assertListSession = () => {
    assertOfferReadSession();
    assertCampaignReadSession();
  };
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
  // #540：With clicks（Sources 专属）——URL clicks=1 恢复；与生命周期状态取交集。
  const [withClicks, setWithClicks] = useState(() => init.clicks);
  // #53：since/until 统一走 DateRangeValue；until 设了上界（日界预设/custom），hours 预设无上界（旧行为）。
  // 提到列表查询键之前计算：#540 的 With clicks 需要窗口进 queryKey。
  const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);
  const [pageSize, setPageSize] = useState(init.size);
  // #539：记录“本次导航”时刻；越界纠偏只信任该时刻之后到达的响应，避免陈旧缓存 total 误纠偏。
  const pageNavRef = useRef(0);
  // #539：真实用户翻页标记：仅实际 page 变化置位，由 committed key 上的 effect 消费一次。
  // 初挂 / 同页 / size/filter/sort 作用域重置不置位（不作伪翻页）。
  const pendingNavRef = useRef(false);
  const goToPage = (next: number, mark = true) => {
    pageNavRef.current = Date.now();
    if (mark && next !== page) pendingNavRef.current = true;
    setPage(next);
  };
  const stepPage = (delta: number) => {
    const next = Math.max(0, page + delta);
    if (next === page) return; // 同页（如首页再上一页）：不标记、不请求
    pageNavRef.current = Date.now();
    pendingNavRef.current = true;
    setPage(next);
  };
  const [selected, setSelected] = useState<string[]>([]);
  // #538：选择代次——筛选/排序/清空/覆盖/离页使旧任务失效；同范围翻页保留选择。
  // 惰性 useState 保证只构造一次且身份稳定，不在 render 期访问 ref。
  const [selectionEpoch] = useState<SelectionEpoch>(() => makeSelectionEpoch());
  useEffect(() => () => selectionEpoch.bump(), [selectionEpoch]);
  // #23：批量动作条——选中数量跨页保留；筛选/页大小变化时清空（见上方 effect）。
  const supportsGroup = config.fields.some((f) => f.key === "group_name");
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selectAllBusy, setSelectAllBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{
    updated: number;
    failed: Array<{ id: string; reason: string }>;
    error?: string;
    /** #538：本次批量动作类型（决定结果文案与确认语义）。 */
    action?: "assign" | "state" | "clone" | "delete";
    /** 分片中断后结果未知的对象（先只读对账）。 */
    unknown?: string[];
    /** 分片中断后尚未尝试的对象。 */
    untried?: string[];
    /** 未知项只读对账结果。 */
    reconciled?: ReconcileClassification;
    /** 本次确认时选定的目标组（对账必须用原目标，禁止按后来改动的下拉误判）。 */
    targetGroup?: string;
  } | null>(null);
  // #538 C06：未对账的 unknown 证据独立于可关闭/可清空的结果展示与选择状态——dismiss/清空/全选
  // 不得抹掉未对账集合；同一批对象在对账完成前保持不可重发（Assign/改组禁用）。不引入持久任务系统。
  const [unresolved, setUnresolved] = useState<{
    unknown: string[];
    target: string;
    failed: Array<{ id: string; reason: string }>;
  } | null>(null);
  // #62：行级 Duplicate——忙碌行 id + 错误提示（409 唯一列冲突）。
  const [dupBusyId, setDupBusyId] = useState<string | null>(null);
  const [dupError, setDupError] = useState<string | null>(null);
  // #147/#303：Cloudflare 附挂行级动作状态。
  const [cfBusyId, setCfBusyId] = useState<string | null>(null);
  const [cfError, setCfError] = useState<string | null>(null);
  // #617：Domains 行级手动复检状态（按 id 去重；仅写权渲染）。
  const [recheckBusyIds, setRecheckBusyIds] = useState<Set<string>>(new Set());
  const [recheckError, setRecheckError] = useState<string | null>(null);
  // #63：Replace Domain——仅 offers（landings 无 url 字段，HTML 内换域不在本期范围）。
  const supportsReplaceDomain = name === "offers";
  // #538：对象能力矩阵（Keitaro 双端矩阵）——仅矩阵内对象渲染对应批量动作，无越权动作。
  const supportsBulkState = name === "campaigns";
  const supportsBulkClone = name === "campaigns" || name === "offers" || name === "landings" || name === "sources";
  const supportsBulkDelete = supportsBulkClone || name === "domains";
  // #538：批量 Report（矩阵：仅 Campaigns）——报表页经 dims + filter_<dim>=in:… 共享选中集。
  const supportsBulkReport = name === "campaigns";
  const navigate = useNavigate();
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
    withClicks,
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
    // #539：size/filter/sort 作用域重置：不作伪翻页（不标记），目标页由全新 key 挂载自然取数。
    // #538：作用域变化即新代次——旧 in-flight 全选/分组的 success/error/finally 不得回填。
    selectionEpoch.bump();
    pageNavRef.current = Date.now();
    setPage(0);
    setSelected([]);
    setBulkResult(null);
    setBulkGroup("");
  }, [filterResetKey, selectionEpoch]);

  // 筛选/分页/排序写回 URL（replace，不污染 history）；与当前 URL 相同则跳过，避免循环。
  useEffect(() => {
    const next = new URLSearchParams();
    if (search.trim()) next.set("q", search.trim());
    if (stateFilter) next.set("state", stateFilter);
    if (groupFilter) next.set("group", groupFilter);
    if (sourceFilter) next.set("source", sourceFilter);
    if (networkFilter) next.set("network", networkFilter);
    // #540：With clicks（Sources）——URL clicks=1 可复现。
    if (withClicks) next.set("clicks", "1");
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
    withClicks,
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

  // #486：只有 Campaigns 实际显示 Flows 列才携带投影计数（隐藏时目录/投影读取均为 0）。
  const flowsColumnVisible = name === "campaigns" && visible.includes("flows");
  // #539：queryKey 经 useMemo 以原子依赖稳定（query 与精准失效复用同一 key）。
  const listQueryKey = useMemo(
    () =>
      [
        "entities",
        name,
        page,
        pageSize,
        search.trim(),
        stateFilter,
        groupFilter,
        sourceFilter,
        networkFilter,
        // #540：With clicks 需要统计窗口进 key（Range 变化触发重查）。
        ...(withClicks ? ["withClicks", since, until] : []),
        favouriteOnly,
        sort,
        order,
        ...(name === "campaigns" ? [flowsColumnVisible] : []),
        ...(offersIdentity ? [offersIdentity] : []),
        ...(campaignsIdentity ? [campaignsIdentity] : []),
      ] as const,
    [
      name,
      page,
      pageSize,
      search,
      stateFilter,
      groupFilter,
      sourceFilter,
      networkFilter,
      withClicks,
      since,
      until,
      favouriteOnly,
      sort,
      order,
      flowsColumnVisible,
      offersIdentity,
      campaignsIdentity,
    ],
  );
  const q = useQuery({
    queryKey: listQueryKey,
    enabled: offersReadable,
    queryFn: () => {
      assertOfferReadSession();
      return listEntitiesPage(name, {
        limit: pageSize,
        offset: page * pageSize,
        search: search.trim() || undefined,
        state: stateFilter || undefined,
        group: groupFilter || undefined,
        source: sourceFilter || undefined,
        network: networkFilter || undefined,
        // #540：With clicks（Sources）——服务端在统计窗口内过滤 clicks > 0。
        clicks: withClicks || undefined,
        sinceIso: withClicks ? since : undefined,
        untilIso: withClicks ? until : undefined,
        favourite: name === "flows" && favouriteOnly ? true : undefined,
        includeCapacity: name === "offers" ? true : undefined,
        includeFlowCounts: flowsColumnVisible ? true : undefined,
        sort,
        order,
      });
    },
    placeholderData: (previousData, previousQuery) =>
      (name !== "offers" && name !== "campaigns") || previousQuery?.queryKey.at(-1) === listIdentity
        ? previousData
        : undefined,
    retry: false,
  });

  // #53：since/until 统一走 DateRangeValue；until 设了上界（日界预设/custom），hours 预设无上界（旧行为）。
  const hasMetrics = !!ui.dim || name === "networks";
  // #46 E01：Legacy 与 Mantine 同口径——五实体都按全匹配集汇总（source/network 谓词与列表一致）。
  const scopedTotals =
    name === "sources" || name === "networks" || name === "campaigns" || name === "offers" || name === "landings";
  const entityFilter = scopedTotals
    ? {
        search: search.trim() || undefined,
        state: stateFilter || undefined,
        group: groupFilter || undefined,
        source: sourceFilter || undefined,
        network: networkFilter || undefined,
      }
    : undefined;
  const workbenchScope: Partial<Record<EntityName, string>> = {
    campaigns: "campaigns",
    offers: "offers",
    landings: "landings",
    sources: "sources",
  };
  const statsScope = name === "networks" ? undefined : workbenchScope[name];
  const statsQ = useQuery({
    queryKey: [
      "entity-stats",
      name,
      ui.dim,
      since,
      until,
      entityFilter,
      ...(offersIdentity ? [offersIdentity] : []),
      // #46：Campaigns 列表同样按会话隔离（受 Flow 读取权限门控的投影），Σ 不得跨账号复用 60s 新鲜缓存。
      ...(campaignsIdentity ? [campaignsIdentity] : []),
    ],
    queryFn: () =>
      name === "networks"
        ? fetchNetworkReport(since, until, entityFilter)
        : fetchDimensionReport(ui.dim!, since, {
            metrics: true,
            untilIso: until,
            entityScope: statsScope,
            entityFilter,
          }),
    enabled: hasMetrics,
    retry: false,
  });
  const stats = useMemo(() => {
    const m = new Map<string, ReportRow>();
    for (const r of statsQ.data ?? []) m.set(r.name, r);
    return m;
  }, [statsQ.data]);

  // #540：With clicks 时 Σ 只统计窗口内 clicks > 0 的匹配对象（与服务端列表谓词同源 AE 数据）。
  const totalRows = (statsQ.data ?? []).filter((row) => !withClicks || Number(row.clicks ?? 0) > 0);

  // #486：Flows 计数随 Campaigns 列表投影下发（隐藏时不再发起全目录读取）；移除旧 flowsQ 目录消费者。

  // #22：过滤下拉取真实数据——Groups 名称、Campaign 的 Source ID、Offer 的 Network ID。
  const usesGroupFilter = ui.filters.some((f) => f.key === "group");
  // #486：分组目录仅在实际需要时拉取——列表有 Group 过滤，或选中行后批量分配才需要；
  // 纯「支持 group_name 列」不再让 Networks/Sources 首屏白拉 limit=200 分组目录（与 Mantine 同语义）。
  const groupsQ = useFilterOptions("groups", usesGroupFilter || (supportsGroup && selected.length > 0));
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

  const rows = offersReadable ? (q.data?.rows ?? []) : [];
  const total = q.data?.total ?? 0;
  // #538：placeholder 未决不可操作——行选/批量只作用于“当前请求使用的有效筛选排序快照”。
  const scopeActionable = !q.isPlaceholderData;
  // #538 C06：存在未对账的 unknown 时阻断重新派发（先只读对账），对账完成前 Assign/改组不可用。
  const unknownUnresolved = unresolved !== null;

  // #45：数据收缩后 URL 持久页可能越界（from > to，如 "26 - 24 of 24"）——渲染前 clamp 到末页。
  // #539：末页按服务器 offset 预算截断，显示与纠偏目标同源。
  const maxPage = Math.min(Math.max(0, Math.ceil(total / pageSize) - 1), maxOffsetPage(pageSize));
  const safePage = Math.min(page, maxPage);
  const from = total === 0 ? 0 : safePage * pageSize + 1;
  const to = Math.min(total, (safePage + 1) * pageSize);

  // #539 C02：初挂缓存保护——页面初挂若现有 fresh 缓存按缓存 total 即会触发越界纠偏，
  // 记下挂载时刻（纠偏只信该时刻之后到达的真实响应），并标记 pendingNav 精准重读原目标；
  // 真实响应落地后才判定纠偏（SPA 离开期间数据回升后重入旧链接，错行不再被空缓存改写）。
  // 合法（未越界）的 fresh 缓存不重读、继续复用；不全局清缓存、不放开越界。仅初挂执行一次。
  const mountGuardRef = useRef(false);
  useEffect(() => {
    if (mountGuardRef.current) return;
    mountGuardRef.current = true;
    pageNavRef.current = Date.now();
    const cached = qc.getQueryData<{ total?: number }>(listQueryKey);
    if (!cached || typeof cached.total !== "number") return;
    const lastByCache = Math.min(Math.max(0, Math.ceil(cached.total / pageSize) - 1), maxOffsetPage(pageSize));
    if (page > lastByCache) pendingNavRef.current = true;
  }, [listQueryKey, qc, page, pageSize]);

  // #539：请求页超出实际末页（数据缩减 / URL 越界 / 页大小变化）→ 用真正末页重查，不只在显示上 clamp。
  // 只信任“本次导航之后”到达的响应：placeholder/陈旧缓存显示期间跳过，待重查结果落地再判定，
  // 这样可以避免 51→26→51 回升后命中旧 total 缓存把第三页误纠回第二页。
  useEffect(() => {
    if (!q.isSuccess || q.isPlaceholderData || q.dataUpdatedAt < pageNavRef.current) return;
    if (Number.isInteger(page) && page > maxPage) {
      // 渲染后微任务里纠偏，避免在 effect 内同步 setState（react-hooks/set-state-in-effect）。
      // 纠偏是实际翻页：标记 pending，由 committed key 消费时刷新目标页。
      queueMicrotask(() => {
        pageNavRef.current = Date.now();
        pendingNavRef.current = true;
        setPage(maxPage);
      });
    }
  }, [q.isSuccess, q.isPlaceholderData, q.dataUpdatedAt, page, maxPage]);

  // #539：每次实际翻页在 committed key 上精确刷新目标页：≤1 新请求/翻页，cancelRefetch:false 复用
  // in-flight（不 abort/restart）。不做 total 比较/快照——快速连续翻页（p3→p4）时目标页一定重查，
  // 旧缓存 total 不再能吞掉新导航。初挂 / scope reset / 同页不置位 → 零成本。
  // R10：延迟到微任务再发起——StrictMode 在同一 task 内重放 effect/cleanup，React Query 在最后一个
  // 观察者短暂移除时会 abort 进行中的 fetch（queryFn 消费 AbortSignal，trace：首条 -1、重订阅后 200），
  // 提前 invalidate 会造成同目标页请求被取消再重发。微任务在重放之后、任何用户事件 task 之前执行；
  // 原子消费防止重放重复 invalidate；卸载后无 active 观察者时仅标记 stale、零请求。
  useEffect(() => {
    if (!pendingNavRef.current) return;
    queueMicrotask(() => {
      if (!pendingNavRef.current) return;
      pendingNavRef.current = false;
      void qc.invalidateQueries(
        { queryKey: listQueryKey, exact: true, refetchType: "active" },
        { cancelRefetch: false },
      );
    });
  }, [listQueryKey, qc]);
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
        // #486：计数随列表投影下发；失败（unavailable/denied）与缺字段均为未知，不冒充 0。
        if (name !== "campaigns") return "—";
        if (row.flow_count_status === "unavailable" || row.flow_count_status === "denied") return "—";
        return row.flow_count == null ? "—" : String(row.flow_count);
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
      case "offer_count":
      case "campaigns_count":
        // #620：关联计数不可用 ≠ 真实 0——CSV/文本保持 “—”，与 Mantine 同契约（未知隐藏数字）。
        if (row[`${col.key}_status`] === "unavailable") return "—";
        return row[col.key] == null ? "—" : String(row[col.key]);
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
    const notify = beginCsvExport(setExportError);
    setExportBusy(true);
    setExportError(null);
    try {
      assertListSession();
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
          // #486 返工：列可见并执行全量 CSV 时，各分页请求携带受权限的 Flows 投影，避免把正数导成假 0。
          includeFlowCounts: flowsColumnVisible ? true : undefined,
          sort,
          order,
        },
        { maxRows: EXPORT_MAX_ROWS, beforePage: assertListSession },
      );
      assertListSession(); // 末页回执后、生成文件/记录导出历史前再校验原会话
      const head = visibleColumns.map((c) => csvCell(c.label)).join(",");
      assertListSession();
      downloadRowsCsvAndRecord(
        `${name}-${range}.csv`,
        all,
        (rows) => [head, ...rows.map((r) => visibleColumns.map((c) => csvCell(cellText(c, r))).join(","))].join("\r\n"),
        { onNotice: notify },
      );
    } catch (error) {
      notify(`Export failed: ${(error as Error).message}. No file was downloaded.`);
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

  /** #554/C08：列宽键盘调整——←/→ 每次 ±16px（沿用最小/最大约束与持久化）。 */
  const resizeByKey = (key: string, e: ReactKeyboardEvent<HTMLElement>) => {
    const direction = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (direction === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const w = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, colWidth(key) + direction * 16));
    const next = { ...widths, [key]: w };
    setWidths(next);
    savePrefs(name, { visible, order: colOrder, widths: next });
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
    try {
      assertOfferReadSession();
    } catch (error) {
      setExportError((error as Error).message);
      return;
    }
    const head = visibleColumns.map((c) => csvCell(c.label)).join(",");
    downloadRowsCsvAndRecord(
      `${name}-${row.id}.csv`,
      [row],
      (rows) => [head, ...rows.map((r) => visibleColumns.map((c) => csvCell(cellText(c, r))).join(","))].join("\r\n"),
      { onNotice: setExportError },
    );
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
      assertOfferWriteSession();
      // id/审计列由服务端生成，剔除后 POST（payload = 同行字段 + name 后缀）。
      const payload: Record<string, unknown> = { ...row };
      delete payload.id;
      delete payload.created_at;
      delete payload.updated_at;
      if (typeof payload[nameKey] === "string") payload[nameKey] = `${payload[nameKey]} (copy)`;
      if (name === "flows") await cloneFlow(String(row.id));
      else await createEntity(name, payload);
      assertOfferWriteSession();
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

  /** #617：Domains 行级手动复检（与 Mantine 同语义：按 id 去重并发，409 明确提示重试）。 */
  const recheckDomain = async (row: EntityRow) => {
    if (name !== "domains" || !writable) return;
    const id = String(row.id);
    if (recheckBusyIds.has(id) || isArchived(row)) return;
    setRecheckBusyIds((cur) => new Set(cur).add(id));
    setRecheckError(null);
    try {
      await apiFetch(`/api/admin/domains/${encodeURIComponent(id)}/check`, { method: "POST" });
      await qc.invalidateQueries({ queryKey: ["entities", "domains"] });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setRecheckError(L("检查期间域名被修改，请重试"));
      else setRecheckError(e instanceof Error ? e.message : "recheck failed");
    } finally {
      setRecheckBusyIds((cur) => {
        const next = new Set(cur);
        next.delete(id);
        return next;
      });
    }
  };

  const toggleSelected = (id: string) => {
    // #538：placeholder 未决时行选不落（placeholder 行不产生选择）。
    if (!scopeActionable) return;
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  /** #23：反选当前页（其余页的选中状态保持不变）。 */
  const invertPage = () => {
    if (!scopeActionable) return;
    setSelected((cur) => {
      const next = new Set(cur);
      for (const id of pageIds) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return [...next];
    });
  };

  /** #23：把全选语义定死为“当前过滤条件下的全部行”，上限与 Export 一致（5000）。
   * #538：覆盖选择产生新代次；绑定本次“有效筛选/排序快照”，旧请求不得回填。 */
  const selectAllMatching = async () => {
    if (total === 0 || !scopeActionable) return;
    selectionEpoch.bump();
    const epoch = selectionEpoch.current();
    setSelectAllBusy(true);
    setBulkResult(null);
    try {
      const ids: string[] = [];
      for (let offset = 0; offset < Math.min(total, EXPORT_MAX_ROWS); offset += EXPORT_PAGE_SIZE) {
        assertListSession();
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
        assertListSession();
        if (!selectionEpoch.isCurrent(epoch)) return; // 范围已变：丢弃旧响应，不回填选择
        ids.push(...data.rows.map((r) => r.id));
        if (data.rows.length === 0) break;
      }
      assertListSession();
      if (!selectionEpoch.isCurrent(epoch)) return;
      setSelected([...new Set(ids)]);
    } catch (e) {
      if (selectionEpoch.isCurrent(epoch)) setBulkResult({ updated: 0, failed: [], error: (e as Error).message });
    } finally {
      setSelectAllBusy(false);
    }
  };

  /** #23：批量分配 Group；按 200 分片，以共享运行器区分确认成功/确认失败/未知/未尝试。 */
  const runBulkAssign = async () => {
    if (!bulkGroup || selected.length === 0) return;
    if (!scopeActionable) return;
    if (unknownUnresolved) return; // #538 C06：unknown 未对账前阻断重新派发
    assertOfferWriteSession();
    const count = selected.length;
    // #538 C06：确认前展示实际对象数与目标组（本地化）；取消 = 零次 PATCH。
    const confirmed = window.confirm(
      i18n.t("bulk.assignConfirmLegacy", {
        defaultValue: `Assign {{count}} selected {{unit}} to group "{{group}}"?`,
        count,
        unit: count === 1 ? "object" : "objects",
        group: bulkGroup,
      }),
    );
    if (!confirmed) return;
    const epoch = selectionEpoch.current();
    const targetGroup = bulkGroup;
    setBulkBusy(true);
    setBulkResult(null);
    try {
      const outcome = await runBulkGroupAssignment({
        ids: selected,
        epoch,
        isCurrent: selectionEpoch.isCurrent,
        // 逐分片派发前/回执后校验原会话（换号即中止旧任务），代次由运行器在分片前校验。
        assign: async (chunk) => {
          assertListSession();
          const result = await bulkAssignGroup(name, chunk, targetGroup);
          assertListSession();
          return result;
        },
      });
      // #538：代次/会话快照——unknown 账本独立于选择代次；界面回填两重校验。
      const sessionIntact =
        (name !== "offers" || offersIdentity === sessionIdentity()) &&
        (name !== "campaigns" || campaignsIdentity === sessionIdentity());
      // 写入完成仍可按确认成功的 ID 刷新受影响缓存（即使范围已变/离开页面）。
      try {
        if (sessionIntact && outcome.confirmedSuccess.length) {
          await refreshEntityCache(qc, name, outcome.confirmedSuccess);
        }
      } catch {
        /* 缓存刷新尽力而为。 */
      }
      const failed = outcome.confirmedFailed.map((failure) => ({
        id: failure.id,
        reason: maskBulkReason(failure.reason),
      }));
      // #538 C06：未知写入账本必须独立于选择 epoch——PATCH 在飞时清空/改选不得抹掉“已尝试但未知”的事实；
      // 会话未变才登记（禁止把旧账号状态写到新账号 UI），原目标与已确认失败一并保留供只读对账。
      if (sessionIntact && outcome.unknown.length > 0)
        setUnresolved({ unknown: outcome.unknown, target: targetGroup, failed });
      // 过期（选择代次已变或账号已变）不得回填选择/结果界面；busy 由 finally 释放。
      if (!selectionEpoch.isCurrent(epoch) || !sessionIntact) return;
      setBulkResult({
        updated: outcome.updated,
        failed,
        unknown: outcome.unknown,
        untried: outcome.untried,
        error: outcome.error,
        targetGroup,
      });
      // 只保留已确认失败的 ID（可只重试这些）；unknown 独立入 ledger 并阻断自动重发。
      setSelected(failed.map((f) => f.id));
      if (failed.length === 0 && outcome.unknown.length === 0) setBulkGroup("");
    } finally {
      setBulkBusy(false);
    }
  };

  /** #538 C06：未知项只读对账——按确认时原目标组比较；回填前重验代次/会话；404 落 missing 且不并入重试。 */
  const reconcileUnknown = async () => {
    if (!unresolved) return;
    const { unknown: ids, target: targetGroup, failed } = unresolved;
    const epoch = selectionEpoch.current();
    setBulkBusy(true);
    try {
      const rows: Array<{ id: string; groupName: string | null }> = [];
      for (const id of ids) {
        // 逐条派发前/回执后校验原会话；单条 404 落 missing 并继续；非 404 错误保持未完成。
        assertListSession();
        try {
          const row = await getEntity(name, id);
          assertListSession();
          rows.push({ id, groupName: (row.group_name as string | null | undefined) ?? null });
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) continue;
          throw e;
        }
      }
      const classified = classifyReconciled(ids, targetGroup, rows);
      // 已应用对象刷新受影响缓存（仍允许），随后再核代次才回填界面。
      try {
        if (classified.alreadyApplied.length) await refreshEntityCache(qc, name, classified.alreadyApplied);
      } catch {
        /* 缓存刷新尽力而为。 */
      }
      // 成功回填前重验代次/会话/原结果身份——晚到的旧选择不得恢复。
      if (!selectionEpoch.isCurrent(epoch)) return;
      assertListSession();
      setBulkResult((current) => {
        // 结果展示可能已被关闭/清空：以最小报告恢复对账结论（不复活旧选择）。
        const base = current ?? { updated: 0, failed, unknown: ids, untried: [] };
        return { ...base, reconciled: classified, error: undefined, targetGroup };
      });
      // 只把仍待处理的并入选择；missing（详情已确认不存在）不进入重试。
      const keep = new Set(failed.map((f) => f.id));
      for (const id of classified.pending) keep.add(id);
      setSelected([...keep]);
      setUnresolved(null);
    } catch (e) {
      // 失败回填同样只在代次未过期时进行；unknown 边界（unresolved）保持不变。
      if (selectionEpoch.isCurrent(epoch))
        setBulkResult((current) => (current ? { ...current, error: (e as Error).message } : current));
    } finally {
      setBulkBusy(false);
    }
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
          assertOfferWriteSession();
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
      if (offersIdentity === sessionIdentity()) void refreshEntityCache(qc, name, succeeded);
    }
    // 成功项移出选择；结果明细中列出的行（预览 skipped + PUT 失败）保留在选择中，
    // 与 #62 bulk-assign 部分失败语义一致（结果文本列出的行 = 保留选中）。
    setSelected([...new Set([...skipped, ...putFailed])].map((f) => f.id));
    if (putFailed.length === 0) {
      setReplaceDomain("");
    }
  };

  // #538：通用批量动作执行器——确认 → 分片写入（200/片，未知中断三分）→ 失败保留/成功缓存刷新。
  // 与批量 Assign 共用 runBulkGroupAssignment（确认成功/结果未知/尚未尝试三分 + 代次/会话校验）。
  const runBulkAction = async ({
    action,
    endpoint,
    payload,
    confirmText,
  }: {
    action: "state" | "clone" | "delete";
    endpoint: string;
    payload: (chunk: string[]) => Record<string, unknown>;
    confirmText: string;
  }) => {
    if (selected.length === 0 || !scopeActionable || unknownUnresolved || bulkBusy || selectAllBusy) return;
    if (!window.confirm(confirmText)) return;
    const epoch = selectionEpoch.current();
    setBulkBusy(true);
    setBulkResult(null);
    try {
      const outcome = await runBulkGroupAssignment({
        ids: selected,
        epoch,
        isCurrent: selectionEpoch.isCurrent,
        assign: async (chunk) => {
          assertListSession();
          const data = await apiFetch<{ ok: true; updated?: number; failed?: Array<{ id: string; reason: string }> }>(
            endpoint,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(payload(chunk)),
            },
          );
          assertListSession();
          return { updated: Number(data.updated ?? 0), failed: data.failed ?? [] };
        },
      });
      // 写入完成仍可按确认成功的 ID 刷新受影响缓存（即使范围已变/离开页面）。
      const sessionIntact =
        (name !== "offers" || offersIdentity === sessionIdentity()) &&
        (name !== "campaigns" || campaignsIdentity === sessionIdentity());
      try {
        if (sessionIntact && outcome.confirmedSuccess.length) {
          await refreshEntityCache(qc, name, outcome.confirmedSuccess);
        }
      } catch {
        /* 缓存刷新尽力而为：列表本身会在下次挂载/失效时重读。 */
      }
      const failed = outcome.confirmedFailed.map((f) => ({ id: f.id, reason: maskBulkReason(f.reason) }));
      // 过期（选择代次已变或账号已变）不得回填选择/结果界面；busy 由 finally 释放。
      if (!selectionEpoch.isCurrent(epoch) || !sessionIntact) return;
      setBulkResult({
        updated: outcome.updated,
        failed,
        unknown: outcome.unknown,
        untried: outcome.untried,
        error: outcome.error,
        action,
      });
      // 只保留已确认失败的对象（可只重试这些）。
      setSelected(failed.map((f) => f.id));
    } finally {
      setBulkBusy(false);
    }
  };

  const runBulkEnable = () => {
    void runBulkAction({
      action: "state",
      endpoint: `/api/admin/${name}/bulk-state`,
      payload: (chunk) => ({ ids: chunk, state: "active" }),
      confirmText: i18n.t("bulk.enableConfirm", {
        defaultValue: `Enable {{count}} selected ${name}?`,
        count: selected.length,
        name,
      }),
    });
  };
  const runBulkDisable = () => {
    void runBulkAction({
      action: "state",
      endpoint: `/api/admin/${name}/bulk-state`,
      payload: (chunk) => ({ ids: chunk, state: "inactive" }),
      confirmText: i18n.t("bulk.disableConfirm", {
        defaultValue: `Disable {{count}} selected ${name}?`,
        count: selected.length,
        name,
      }),
    });
  };
  const runBulkClone = () => {
    void runBulkAction({
      action: "clone",
      endpoint: `/api/admin/${name}/bulk-clone`,
      payload: (chunk) => ({ ids: chunk }),
      confirmText: i18n.t("bulk.cloneConfirm", {
        defaultValue: `Clone {{count}} selected ${name}? Copies get "(copy)" in their name.`,
        count: selected.length,
        name,
      }),
    });
  };
  const runBulkDelete = () => {
    void runBulkAction({
      action: "delete",
      endpoint: `/api/admin/${name}/bulk-delete`,
      payload: (chunk) => ({ ids: chunk }),
      confirmText: i18n.t("bulk.deleteConfirm", {
        defaultValue: `Delete {{count}} selected ${name}? They are archived and can be restored from Archive.`,
        count: selected.length,
        name,
      }),
    });
  };
  // #538：批量 Report——报表页完全由 URL 派生（dims + filter_<dim>=in:ids），
  // 不触碰报表路由；服务端 filter 值上限 128 字符，超限明确提示并中止而非静默截断。
  const runBulkReport = () => {
    if (selected.length === 0 || !scopeActionable || bulkBusy) return;
    const dim = ROW_REPORT_DIM[name];
    if (!dim) return;
    const encoded = `in:${selected.join(",")}`;
    if (encoded.length > 120) {
      window.alert(
        i18n.t("bulk.reportTooMany", {
          defaultValue:
            "Selection is too large for a shared report URL (limit 120 characters). Narrow the selection and retry.",
        }),
      );
      return;
    }
    if (
      !window.confirm(
        i18n.t("bulk.reportConfirm", {
          defaultValue: `Open a report for {{count}} selected ${name}?`,
          count: selected.length,
          name,
        }),
      )
    )
      return;
    navigate(`/reports/create?dims=${dim}&filter_${dim}=${encodeURIComponent(encoded)}`);
  };

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["entities", name] });
    if (hasMetrics) void qc.invalidateQueries({ queryKey: ["entity-stats", name, ui.dim] });
    if (name === "campaigns") void qc.invalidateQueries({ queryKey: ["entities", "flows"] });
  };

  return (
    <section className="entity-page" data-testid={`object-list-${name}`}>
      {/* #44：参考实现列表页无 h1（卡 §34），页面标识由 data-testid 承载。 */}

      <div className="flex flex-wrap items-center gap-2">
        {writable && (
          <Link to={`${config.path}/new`} className="tc-btn tc-btn-primary min-w-[72.6px]" data-testid="object-create">
            {L(ui.createLabel)}
          </Link>
        )}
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
        {/* #540：With clicks（Sources）——独立于生命周期状态的统计条件，可与状态取交集。 */}
        {name === "sources" && (
          <label className="inline-flex items-center gap-1 text-sm" data-testid="filter-clicks">
            <input
              type="checkbox"
              checked={withClicks}
              onChange={(e) => setWithClicks(e.target.checked)}
              className="tc-checkbox"
            />
            {L("With clicks")}
          </label>
        )}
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
              disabled={selectAllBusy || !scopeActionable}
              onClick={() => void selectAllMatching()}
            >
              {selectAllBusy
                ? "Selecting…"
                : `Select all ${Math.min(total, EXPORT_MAX_ROWS)}${total > EXPORT_MAX_ROWS ? " (max)" : ""}`}
            </button>
          )}
          <button
            type="button"
            className="tc-btn"
            data-testid="bulk-invert-page"
            disabled={!scopeActionable}
            onClick={invertPage}
          >
            Invert page
          </button>
          <button
            type="button"
            className="tc-btn"
            data-testid="bulk-clear"
            onClick={() => {
              // #538：显式清空即新代次——旧 in-flight 任务不得回填。
              selectionEpoch.bump();
              setSelected([]);
              setBulkResult(null);
              setBulkGroup("");
            }}
          >
            Clear
          </button>
          {/* #538：对象能力矩阵渲染的批量动作（Keitaro 双端矩阵；Enable/Disable 仅 Campaigns）。 */}
          {supportsBulkState && writable && (
            <>
              <button
                type="button"
                className="tc-btn"
                data-testid="bulk-enable"
                disabled={bulkBusy || !scopeActionable || unknownUnresolved || selectAllBusy}
                onClick={runBulkEnable}
              >
                {L("Enable")}
              </button>
              <button
                type="button"
                className="tc-btn"
                data-testid="bulk-disable"
                disabled={bulkBusy || !scopeActionable || unknownUnresolved || selectAllBusy}
                onClick={runBulkDisable}
              >
                {L("Disable")}
              </button>
            </>
          )}
          {supportsBulkClone && writable && (
            <button
              type="button"
              className="tc-btn"
              data-testid="bulk-clone"
              disabled={bulkBusy || !scopeActionable || unknownUnresolved || selectAllBusy}
              onClick={runBulkClone}
            >
              {L("Clone")}
            </button>
          )}
          {supportsBulkDelete && writable && (
            <button
              type="button"
              className="tc-btn"
              data-testid="bulk-delete"
              disabled={bulkBusy || !scopeActionable || unknownUnresolved || selectAllBusy}
              onClick={runBulkDelete}
            >
              {L("Delete")}
            </button>
          )}
          {supportsBulkReport && (
            <button
              type="button"
              className="tc-btn"
              data-testid="bulk-report"
              disabled={bulkBusy || !scopeActionable || selectAllBusy}
              onClick={runBulkReport}
            >
              {L("Report")}
            </button>
          )}
          {supportsGroup && writable && (
            <>
              <select
                aria-label="Bulk group"
                className="tc-select w-[220px]"
                data-testid="bulk-group-select"
                value={bulkGroup}
                disabled={bulkBusy || groupOptions.length === 0 || !scopeActionable || unknownUnresolved}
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
                disabled={!bulkGroup || bulkBusy || !scopeActionable || unknownUnresolved}
                onClick={() => void runBulkAssign()}
              >
                {bulkBusy ? "Assigning…" : "Assign"}
              </button>
            </>
          )}
          {supportsReplaceDomain && writable && (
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
        <div data-testid="bulk-result-box" className="mt-2 text-sm">
          <p
            role={bulkResult.error || bulkResult.failed.length > 0 ? "alert" : "status"}
            data-testid="bulk-result"
            className={`m-0 ${
              bulkResult.error || bulkResult.failed.length > 0
                ? "text-[var(--tc-warning-text)]"
                : "text-[var(--tc-success-strong)]"
            }`}
          >
            {bulkResult.error
              ? `${i18n.t("bulk.stoppedAfter", {
                  defaultValue: "Bulk action stopped after {{updated}} update(s)",
                  updated: bulkResult.updated,
                })}${bulkResult.failed.length > 0 ? i18n.t("bulk.notAppliedSuffix", { defaultValue: "; {{count}} not applied", count: bulkResult.failed.length }) : ""}: ${bulkResult.error}`
              : bulkResult.action === "state"
                ? `${i18n.t("bulk.stateDone", {
                    defaultValue: "State updated on {{updated}} of {{total}}",
                    updated: bulkResult.updated,
                    total: bulkResult.updated + bulkResult.failed.length,
                  })}${bulkResult.failed.length > 0 ? i18n.t("bulk.assignedFailedSuffix", { defaultValue: "; {{count}} failed", count: bulkResult.failed.length }) : ""}`
                : bulkResult.action === "clone"
                  ? `${i18n.t("bulk.clonedDone", {
                      defaultValue: "Cloned {{updated}} of {{total}}",
                      updated: bulkResult.updated,
                      total: bulkResult.updated + bulkResult.failed.length,
                    })}${bulkResult.failed.length > 0 ? i18n.t("bulk.assignedFailedSuffix", { defaultValue: "; {{count}} failed", count: bulkResult.failed.length }) : ""}`
                  : bulkResult.action === "delete"
                    ? `${i18n.t("bulk.deletedDone", {
                        defaultValue: "Deleted {{updated}} of {{total}}",
                        updated: bulkResult.updated,
                        total: bulkResult.updated + bulkResult.failed.length,
                      })}${bulkResult.failed.length > 0 ? i18n.t("bulk.assignedFailedSuffix", { defaultValue: "; {{count}} failed", count: bulkResult.failed.length }) : ""}`
                    : `${i18n.t("bulk.assigned", {
                        defaultValue: "Assigned {{updated}} of {{total}}",
                        updated: bulkResult.updated,
                        total: bulkResult.updated + bulkResult.failed.length,
                      })}${bulkResult.failed.length > 0 ? i18n.t("bulk.assignedFailedSuffix", { defaultValue: "; {{count}} failed", count: bulkResult.failed.length }) : ""}`}
          </p>
          {bulkResult.failed.length > 0 && (
            <p className="m-0" data-testid="bulk-failed-details">
              {L("Failed")}: {bulkResult.failed.map((f) => `${f.id} (${f.reason})`).join(", ")}
            </p>
          )}
          {(bulkResult?.unknown?.length ?? 0) > 0 && (
            <p className="m-0" data-testid="bulk-unknown">
              {L("Interrupted")}: {bulkResult.unknown?.length ?? 0} {L("results unknown")},{" "}
              {bulkResult.untried?.length ?? 0} {L("not attempted")}.{" "}
              {L("No automatic resend; reconcile before retrying")}.
            </p>
          )}
          {bulkResult.reconciled && (
            <p className="m-0" data-testid="bulk-reconciled">
              {L("Reconciled")}: {bulkResult.reconciled.alreadyApplied.length} {L("already in group")},{" "}
              {bulkResult.reconciled.pending.length} {L("still pending")}, {bulkResult.reconciled.missing.length}{" "}
              {L("missing")}.
            </p>
          )}
        </div>
      )}
      {/* #538 C06：未对账 unknown 的持久提示——dismiss/清空/全选不抹掉对账证据与阻断。
          Reconcile 按钮只在这里宿主（data-testid 与负控/既有 e2e 对齐）。 */}
      {unresolved && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm" data-testid="bulk-unknown-pending">
          <span className="text-[var(--tc-warning-text)]">
            {L("Interrupted")}: {unresolved.unknown.length} {L("results unknown")}.{" "}
            {L("No automatic resend; reconcile before retrying")}.
          </span>
          <button
            type="button"
            className="tc-btn"
            data-testid="bulk-reconcile"
            disabled={bulkBusy}
            onClick={() => void reconcileUnknown()}
          >
            {bulkBusy ? L("Reconciling…") : L("Reconcile & retry")}
          </button>
        </div>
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
      <QueryErrorNotice scope="list" error={q.error} fetching={q.isFetching} onRetry={() => q.refetch()} />
      <QueryErrorNotice
        scope="metrics"
        error={statsQ.error}
        fetching={statsQ.isFetching}
        onRetry={() => statsQ.refetch()}
      />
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
                    disabled={!scopeActionable}
                    onChange={() => {
                      // #538：placeholder 未决不可操作——placeholder 行不产生选择。
                      if (!scopeActionable) return;
                      setSelected((cur) =>
                        allOnPage ? cur.filter((id) => !pageIds.includes(id)) : [...new Set([...cur, ...pageIds])],
                      );
                    }}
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
                      {/* #26/#554：列宽拖拽手柄（触控用 pointer 事件；键盘 ←/→ ±16px，可聚焦）。 */}
                      <span
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`调整列宽 ${L(c.label)}，当前 ${Math.round(colWidth(c.key))} 像素，←/→ 每次 ±16`}
                        aria-valuenow={Math.round(colWidth(c.key))}
                        aria-valuemin={MIN_COL_WIDTH}
                        aria-valuemax={MAX_COL_WIDTH}
                        tabIndex={0}
                        className="tc-col-resize"
                        data-testid={`col-resize-${c.key}`}
                        onPointerDown={(e) => startResize(c.key, e)}
                        onKeyDown={(e) => resizeByKey(c.key, e)}
                      />
                    </th>
                  );
                })}
                {/* #552：Groups 占用计数列（服务端随行 occupancy 下发；失败显式「—」）。 */}
                {name === "groups" && (
                  <th className="w-[88px] text-right" data-col-key="occupancy">
                    <span className="block max-w-[84px] truncate">{L("Count")}</span>
                  </th>
                )}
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
                      ) : c.key === "flows" ? (
                        // #486：Flow 计数随 Campaigns 列表投影下发——unavailable（查询失败）/denied（无读取权）
                        // 提供可区分文案与 tooltip；数字（含真实 0）原样显示。
                        row.flow_count_status === "unavailable" ? (
                          <span
                            title={L("关联计数暂不可用")}
                            data-testid={`${name}-count-unavailable-${row.id}`}
                            className="block max-w-[80px] truncate"
                          >
                            {L("关联计数暂不可用")}
                          </span>
                        ) : row.flow_count_status === "denied" ? (
                          <span
                            title={L("Flows access required")}
                            data-testid={`${name}-count-denied-${row.id}`}
                            className="block max-w-[80px] truncate"
                          >
                            {L("Flows access required")}
                          </span>
                        ) : (
                          <span
                            className="block max-w-[80px] truncate"
                            title={String(cellText(c, row))}
                            data-testid={`flows-${row.id}`}
                          >
                            {cellText(c, row)}
                          </span>
                        )
                      ) : c.key === "offer_count" || c.key === "campaigns_count" ? (
                        // #620：关联计数不可用提供可识别 helper 文案（tooltip + 文本）；真实 0/数值原样。
                        row[`${c.key}_status`] === "unavailable" ? (
                          <span
                            title={L("关联计数暂不可用")}
                            data-testid={`${name}-count-unavailable-${row.id}`}
                            className="block max-w-[80px] truncate"
                          >
                            {L("关联计数暂不可用")}
                          </span>
                        ) : (
                          <span className="block max-w-[80px] truncate" title={String(cellText(c, row))}>
                            {cellText(c, row)}
                          </span>
                        )
                      ) : (
                        <span className="block max-w-[80px] truncate" title={String(cellText(c, row))}>
                          {cellText(c, row)}
                        </span>
                      )}
                    </td>
                  ))}
                  {/* #552：Groups 占用计数（随行 occupancy；unavailable 显式「—」以区分真实 0）。 */}
                  {name === "groups" && (
                    <td className="text-right">
                      {row.occupancy_status === "unavailable" ? (
                        <span title={L("关联计数暂不可用")} data-testid={`group-occupancy-unavailable-${row.id}`}>
                          —
                        </span>
                      ) : (
                        (() => {
                          const occupancy = row.occupancy as
                            { total?: number; byEntity?: Record<string, number> } | null | undefined;
                          const byEntity = occupancy?.byEntity ?? {};
                          const detail = Object.entries(byEntity)
                            .filter(([, n]) => (n ?? 0) > 0)
                            .map(([table, n]) => `${n} ${L(table)}`)
                            .join(", ");
                          return (
                            <span
                              title={detail ? `${L("Groups")}: ${detail}` : undefined}
                              data-testid={`group-occupancy-${row.id}`}
                            >
                              {occupancy?.total ?? 0}
                            </span>
                          );
                        })()
                      )}
                    </td>
                  )}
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
                      {/* #617：Domains 行级手动复检（非归档且具写权；与 Mantine 同语义，去重并发）。 */}
                      {name === "domains" && writable && (
                        <button
                          type="button"
                          className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--tc-active)]"
                          aria-label={`重新检查 ${row.id}`}
                          title={L("重新检查")}
                          data-testid={`row-recheck-${row.id}`}
                          disabled={recheckBusyIds.has(String(row.id)) || isArchived(row)}
                          onClick={() => void recheckDomain(row)}
                        >
                          <Icon name="refresh" width={15} height={15} className="text-[var(--tc-muted)]" />
                        </button>
                      )}
                      {/* #147/#303：Domains 行级 Cloudflare 附挂/解除（external ≠ attached）。#614：无写权不渲染。 */}
                      {name === "domains" &&
                        writable &&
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
                      {/* #62：行级 Duplicate——归档行禁复制（禁用态+原因），同名唯一列冲突提示 409。#614：无写权不渲染。 */}
                      {writable &&
                        (isArchived(row) ? (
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
                        ))}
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
                <tr data-testid="entity-totals" aria-busy={statsQ.isLoading}>
                  <td>
                    <span className="sr-only">Totals</span>
                  </td>
                  {visibleColumns.map((c) => (
                    <td
                      key={c.key}
                      className={c.align === "right" ? "text-right tabular-nums font-medium" : "font-medium"}
                    >
                      {c.metric
                        ? statsQ.isSuccess
                          ? (totalsText(c.metric, totalRows) ?? "—")
                          : "—"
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
        <p
          role={exportError.includes("failed") ? "alert" : "status"}
          data-testid="export-note"
          className="mt-3 text-sm"
        >
          {exportError}
        </p>
      )}
      {name === "domains" && cfError && (
        <p role="alert" data-testid="cf-error" className="mt-3 text-sm text-[var(--tc-neg)]">
          Cloudflare: {cfError}
        </p>
      )}
      {name === "domains" && recheckError && (
        <p role="alert" data-testid="recheck-error" className="mt-3 text-sm text-[var(--tc-neg)]">
          {recheckError}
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
        hasNext={to < total && page < maxOffsetPage(pageSize)}
        onPrev={() => stepPage(-1)}
        onNext={() => stepPage(1)}
        page={safePage + 1}
        pageCount={totalPages(total, pageSize)}
        onPage={(n) => goToPage(n - 1)}
        onExport={() => {
          void exportCsv();
        }}
        exportDisabled={!offersReadable || total === 0 || exportBusy || Boolean(q.error)}
      />
    </section>
  );
}
