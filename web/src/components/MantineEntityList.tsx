// CampaignsMantine.tsx —— Mantine 9 + Mantine DataTable 迁移竖切（新路由，不动旧 /campaigns）。
// 目标：验证服务端分页（首/末页/页码/页大小）、吸顶表头、冻结名称列、列宽拖拽、
// 名称全文 + 复制链接/报表/复制三动作；通过后再切主路由并迁移其余表格。
import {
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import QueryErrorNotice from "./QueryErrorNotice";
import ConfirmDialog from "./ConfirmDialog";
import CloudflareDomainsPanel from "./CloudflareDomainsPanel";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ActionIcon,
  Alert,
  Button,
  Checkbox,
  Group,
  NumberInput,
  Pagination,
  Popover,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { DataTable, type DataTableColumn } from "mantine-datatable";

import "./MantineEntityList.css";

import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import { useHelp } from "../components/HelpPanel";
import { Icon } from "../components/icons";
import DragHandle from "../components/DragHandle";
import StackedSelect from "./StackedSelect";
import { useColumnReorder } from "../lib/use-column-reorder";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";
import { applyTableHeaderSemantics } from "../lib/table-header-semantics";
import EntityRefLink from "../components/EntityRefLink";
// #1148 C：/flows 列表恢复 ★ 收藏与「Favourite flows」过滤（与 Campaign 编辑器 Flows 面板共用同一后端语义）。
import FlowFavouriteButton from "../components/FlowFavouriteButton";
import FlowFavouriteFilter from "../components/FlowFavouriteFilter";
import { apiFetch, ApiError } from "../lib/api";
import { csvCell } from "../lib/csv";
import {
  nextStateAfterMove,
  nextVisibleAfterToggle,
  saveMantineColumnState,
  type MantineColumnState,
} from "../lib/mantine-column-state";
import { defaultVisibleEntityKeys, entityColumnStorageKey, loadEntityColumnState } from "../lib/entity-columns";
import { queryKeys } from "../lib/query-keys";
import { reorderVisibleSlots } from "../lib/column-order";
import { ENTITY_UI, LP_METRIC_KEYS, entityExportMetricGap, type ListColumn } from "../lib/entity-ui";
import { entityConfig, getEntity, type EntityName, type BulkDeliveryReference } from "../lib/entities";
import { createPrefetchHandlers, shouldPrefetchData } from "../lib/prefetch";
import {
  classifyReconciled,
  makeSelectionEpoch,
  maskBulkReason,
  runBulkGroupAssignment,
  type ReconcileClassification,
  type SelectionEpoch,
} from "../lib/bulk-group";
import { refreshEntityCache } from "../lib/entity-cache";
import { flowCampaignIds } from "../lib/flow-membership";
import { entityHelpTopic } from "../lib/help";
import { metricText, metricTone, totalsText } from "../lib/entity-metrics";
import { L } from "../lib/ui-label";
import i18n from "../lib/i18n";
import { offerCapacityText } from "../lib/offer-capacity";
import { canRead, canWrite, sessionIdentity, useMe } from "../lib/use-me";
import { beginCsvExport, downloadRowsCsvAndRecord } from "../lib/exports";
import {
  bulkAssignGroup,
  createEntity,
  createTrackingLink,
  deleteEntity,
  listAllEntities,
  listEntitiesPage,
  updateEntity,
  type EntityRow,
} from "../lib/entities";
import { groupOccupancyDetail, groupOptionLabel, occupancyTotal, type GroupOccupancy } from "../lib/groups-occupancy";
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
import {
  clearCampaignListFilters,
  fromRowPage,
  hasActiveCampaignListFilters,
  parseCampaignListState,
  writeCampaignListState,
  type CampaignListState,
} from "../lib/campaign-list-state";
// #539：分页控件共享页数学（服务器 offset 预算 / 跳页解析）。
import { maxOffsetPage, parseJumpPage, totalPages } from "../lib/pagination";
import {
  RANGES,
  fetchDimensionReport,
  fetchNetworkReport,
  fetchLandingProgression,
  presetRange,
  type Dim,
  type LandingProgressionRow,
  type ReportRow,
} from "../lib/report";

const PAGE_SIZE_OPTIONS = [25, 50, 100, 250, 500, 1000];
type BulkAction = "assign" | "state" | "clone" | "delete";
/** 列表内联文案（错误/残留 aria/tooltip）走语义 key；缺词条回落英文源文案。 */
const entityTr = (key: string, defaultValue: string, values?: Record<string, unknown>): string =>
  i18n.t(key, { defaultValue, ...(values ?? {}) }) as string;
const AUDIT_SORT_COLUMNS = ["id", "created_at", "updated_at"] as const;
const METRIC_SORT_COLUMNS = new Set([
  "sales",
  "leads",
  "rejected",
  "cpc",
  "clicks",
  "uniques",
  "conversions",
  "cr",
  "revenue",
  "reportPayout",
  "cost",
  "profit",
  "roi",
  "epc",
  "offers",
  // #491 Sources 补充运营列（bot/UC stream·global/per-status 收入；botShare 为派生比例不入排序）。
  "bots",
  "streamUniques",
  "globalUniques",
  "revenueSale",
  "revenueLead",
  "revenueRejected",
  "revenueTrash",
]);
const REPORT_DIM: Partial<Record<EntityName, Dim>> = {
  campaigns: "campaignId",
  offers: "offerId",
  landings: "landingId",
  sources: "sourceId",
};
const EXPORT_MAX_ROWS = 5000;
const EXPORT_PAGE_SIZE = 250;

/** 列表渲染与 CSV 导出共用同一套指标合并（stats + Landings LP progression），避免只读展示用旧闭包。 */
function buildEntityStats(
  statsRows: ReportRow[] | undefined,
  landingRows: Map<string, LandingProgressionRow> | undefined,
  name: EntityName,
): Map<string, ReportRow> {
  const map = new Map<string, ReportRow>();
  for (const row of statsRows ?? []) map.set(row.name, row);
  // #465：只增强已在列表中的 landing 的 LP 指标；不凭空造行（phantom 行会污染列表渲染）。
  if (name === "landings" && landingRows) {
    for (const [landingId, lp] of landingRows) {
      const existing = map.get(landingId);
      if (!existing) continue;
      map.set(landingId, {
        ...existing,
        lpViews: lp.lpViews,
        lpClicks: lp.lpClicks,
        lpCtr: lp.lpCtr ?? undefined,
      });
    }
  }
  return map;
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

/**
 * #1539：搜索框是唯一需要本地草稿的字段——连续输入即时写 URL（replace）会带来
 * 受控输入回写竞争，因此保留 draft；当 URL 的 q 被外部导航改变（后退/前进/同路由链接/
 * Clear filters）时再同步回输入框。自身写入用 written ref 区分，避免把输入中的值回退。
 */
function useSyncedSearchField(urlValue: string): readonly [string, (next: string) => void] {
  const [value, setValue] = useState(urlValue);
  const written = useRef(urlValue);
  useEffect(() => {
    if (urlValue === written.current) return;
    written.current = urlValue;
    setValue(urlValue);
  }, [urlValue]);
  const write = useCallback((next: string) => {
    written.current = next.slice(0, 100);
    setValue(next);
  }, []);
  return [value, write] as const;
}

/**
 * #1539：受控 checkbox 的乐观草稿——原生 checkbox 在 URL 导航完成前会被受控 value 回弹，
 * 导致点击后短暂“未勾选”且自动化 check() 判定失败；与搜索一样保留 draft，URL 外部变化再同步。
 */
function useSyncedFlag(urlValue: boolean): readonly [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(urlValue);
  const written = useRef(urlValue);
  useEffect(() => {
    if (urlValue === written.current) return;
    written.current = urlValue;
    setValue(urlValue);
  }, [urlValue]);
  const write = useCallback((next: boolean) => {
    written.current = next;
    setValue(next);
  }, []);
  return [value, write] as const;
}

/**
 * #1539：翻页是即时交互（连续 p3→p4 不能因 router transition 合并而丢请求/丢目标页），
 * 因此 page 保留乐观 draft：点击立即驱动列表查询，URL 同步写入；外部前进/后退/深链再把 URL 值同步回来。
 */
function useSyncedNumberField(urlValue: number): readonly [number, (next: number) => void] {
  const [value, setValue] = useState(urlValue);
  const written = useRef(urlValue);
  useEffect(() => {
    if (urlValue === written.current) return;
    written.current = urlValue;
    setValue(urlValue);
  }, [urlValue]);
  const write = useCallback((next: number) => {
    const target = Math.max(0, Math.trunc(next));
    written.current = target;
    setValue(target);
  }, []);
  return [value, write] as const;
}

function EntityNameActions({
  row,
  onDuplicate,
  duplicateBusy,
  entityLabel,
  reportDim,
  allowCopyLink,
  allowDuplicate,
  narrow,
}: {
  row: EntityRow;
  onDuplicate: (row: EntityRow) => void;
  duplicateBusy: boolean;
  allowDuplicate: boolean;
  entityLabel: string;
  reportDim?: Dim;
  allowCopyLink: boolean;
  narrow?: boolean;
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
        <Tooltip label={copyError ?? (active ? (copied ? L("Copied") : L("Copy link")) : L("Copy link disabled"))}>
          <ActionIcon
            size={narrow ? "md" : "sm"}
            variant="subtle"
            color={copyError ? "red" : "gray"}
            aria-label={i18n.t("entity.copyLinkAria", { id, defaultValue: `Copy link ${id}` })}
            data-testid={`row-link-${id}`}
            disabled={!active}
            onClick={() => void copyLink()}
          >
            <Icon name="link" width={15} height={15} />
          </ActionIcon>
        </Tooltip>
      )}
      {reportDim && (
        <Tooltip label={L("View report")}>
          <ActionIcon
            size={narrow ? "md" : "sm"}
            variant="subtle"
            color="gray"
            component={Link}
            to={`/reports/create?dim=${reportDim}&value=${encodeURIComponent(id)}`}
            aria-label={i18n.t("entity.reportAria", { id, defaultValue: `Report ${id}` })}
            data-testid={`row-report-${id}`}
          >
            <Icon name="reports" width={15} height={15} />
          </ActionIcon>
        </Tooltip>
      )}
      {allowDuplicate && (
        <Tooltip
          label={
            duplicateBusy
              ? L("Duplicating…")
              : i18n.t("entity.duplicateTooltip", { label: entityLabel, defaultValue: `Duplicate ${entityLabel}` })
          }
        >
          <ActionIcon
            size={narrow ? "md" : "sm"}
            variant="subtle"
            color="gray"
            aria-label={i18n.t("entity.duplicateAria", { id, defaultValue: `Duplicate ${id}` })}
            data-testid={`row-duplicate-${id}`}
            loading={duplicateBusy}
            onClick={() => onDuplicate(row)}
          >
            <Icon name="copy" width={15} height={15} />
          </ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}

/**
 * #677：Groups 单元格 → 当前列表按该组筛选（一次点击完成，不再「进页面→开筛选器→选组」）。
 * 空组名降级为纯文本，避免生成无意义链接。
 */
function GroupFilterLink({ basePath, group }: { basePath: string; group: string | null | undefined }) {
  if (!group || group === "—") return <span>—</span>;
  return <Link to={`${basePath}?group=${encodeURIComponent(group)}`}>{group}</Link>;
}

/** #1542：排序按钮的可访问名包含当前方向；未排序时说明可排序。 */
function entitySortLabel(label: string, active: "asc" | "desc" | null): string {
  return active === "asc"
    ? i18n.t("ui.column.sortAsc", { label, defaultValue: `Sort by ${label} (ascending)` })
    : active === "desc"
      ? i18n.t("ui.column.sortDesc", { label, defaultValue: `Sort by ${label} (descending)` })
      : i18n.t("ui.column.sortBy", { label, defaultValue: `Sort by ${label}` });
}

function EntitySortIcon({ state }: { state: "asc" | "desc" | "none" }) {
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-flex",
        flexShrink: 0,
        marginLeft: 4,
        transform: state === "desc" ? "rotate(180deg)" : undefined,
        opacity: state === "none" ? 0.45 : 1,
      }}
    >
      <svg
        data-sort-icon={state === "none" ? "unsorted" : "sorted"}
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {state === "none" ? <path d="M7 15l5 5 5-5M7 9l5-5 5 5" /> : <path d="M12 19V5M12 5l-6 6M12 5l6 6" />}
      </svg>
    </span>
  );
}

export default function MantineEntityList({ name }: { name: EntityName }) {
  useLocation();
  // #538/#486：Offers 与 Campaigns（权限门控的 Flows 投影）按会话身份隔离缓存；换账号即整体重挂载。
  return (
    <MantineEntityListBody key={name === "offers" || name === "campaigns" ? sessionIdentity() : "entity"} name={name} />
  );
}

function MantineEntityListBody({ name }: { name: EntityName }) {
  const narrow = useIsNarrow();
  useTranslation();
  const help = useHelp();
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  // #614：会话权限（/auth/me 验签）——写入口只在具备对象写权时渲染；服务端 403 仍是最终裁决。
  const { me: sessionMe, loaded: meLoaded } = useMe();
  // #614：fail-closed——me 加载中/失败一律不渲染写入口（仅服务端确认写权后开放）；服务端 403 仍是最终裁决。
  const writable = meLoaded && canWrite(sessionMe, name);
  // #614-C21：Offer 与 Campaign 列表仅在当前会话已验证可读时读/渲染；身份键隔离列表缓存
  //（含受 Flow 读取权限门控的投影计数：同文档换账号不得命中前一账号的计数/聚合）。
  const offersReadable = name !== "offers" || (meLoaded && canRead(sessionMe, "offers"));
  const offersIdentity = name === "offers" ? sessionIdentity() : undefined;
  const campaignsIdentity = name === "campaigns" ? sessionIdentity() : undefined;
  const listIdentity = offersIdentity ?? campaignsIdentity;
  const assertOfferReadSession = () => {
    if (name === "offers" && (!offersReadable || offersIdentity !== sessionIdentity()))
      throw new Error("offers read permission required");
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
  const assertOfferWriteSession = () => {
    assertOfferReadSession();
    if (name === "offers" && !writable) throw new Error("offers write permission required");
  };
  // #46 E01：Campaigns/Offers/Landings 与 Sources/Networks 同源走 workbench 作用域——Σ 取全匹配集而非当前页。
  const scopedTotals =
    name === "sources" || name === "networks" || name === "campaigns" || name === "offers" || name === "landings";
  // 汇总能力 ≠ 服务端排序能力：metrics 排序白名单仍只覆盖 sources/networks（其余实体服务端不接受 metric sort）。
  const metricSortable = name === "sources" || name === "networks";
  const sortableKeys = useMemo(
    () =>
      new Set<string>([
        ...AUDIT_SORT_COLUMNS,
        ...config.fields.map((field) => field.key),
        ...(metricSortable
          ? ui.columns
              .filter((column) => column.metric && METRIC_SORT_COLUMNS.has(column.key))
              .map((column) => column.key)
          : []),
      ]),
    [config, metricSortable, ui],
  );
  const stateOptions = ui.filters.find((filter) => filter.key === "state")?.options ?? [];
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const defaultPageSize = ui.defaultPageSize ?? 25;
  const parseOptions = useMemo(
    () => ({
      sorts: sortableKeys,
      sizes: PAGE_SIZE_OPTIONS,
      states: stateOptions,
      // #539：缺省 size 与真实请求同源（Offers/Landings 默认 250），URL page 预算 clamp 不得按 25 放行越界 offset。
      defaultPageSize,
    }),
    [sortableKeys, stateOptions, defaultPageSize],
  );
  // #1539：URL 是唯一事实源——filters/search/sort/page/pageSize/dateRange 全部从 searchParams 派生，
  // 同路由导航、浏览器前进/后退、深链与手工改地址栏都能自然同步；本地只留输入草稿与纯展示状态。
  const urlState = useMemo(() => parseCampaignListState(params, parseOptions), [params, parseOptions]);
  const [search, writeSearch] = useSyncedSearchField(urlState.q);
  const deferredSearch = useDeferredValue(search);
  const state = urlState.state || null;
  const group = urlState.group || null;
  const source = urlState.source || null;
  const network = urlState.network || null;
  const landing = name === "offers" ? urlState.landing || null : null;
  // 翻页保留乐观 draft（连续快速翻页不被 router transition 合并吞掉），外部 URL 变化再同步。
  const [page, writePage] = useSyncedNumberField(urlState.page);
  // #540：With clicks（Sources 专属）——URL clicks=1 恢复；与生命周期状态取交集。
  const [withClicks, writeWithClicks] = useSyncedFlag(urlState.clicks === "1");
  // #1148 C：/flows「Favourite flows」过滤——URL favourite=1 恢复（刷新/深链保持），
  // 服务端 ?favourite=1 与 Campaign 编辑器 Flows 面板同一语义。
  const [favouriteOnly, writeFavouriteOnly] = useSyncedFlag(urlState.favourite === "1");
  const pageSize = urlState.size;
  const sort = urlState.sort;
  const order = urlState.order;
  const dateValue = useMemo<DateRangeValue>(() => {
    const custom = customRangeFromQueryValues(urlState.since, urlState.until);
    return custom ? { kind: "custom", range: custom } : { kind: "preset", key: presetRange(urlState.range) ?? "24h" };
  }, [urlState.since, urlState.until, urlState.range]);
  // 写入 URL：每次从当前地址栏读取最新参数再合并 patch（连续输入/筛选事件不会互相覆盖旧快照）。
  // 显式筛选/排序/翻页默认 push 形成可后退历史；搜索连续输入传 replace: true 避免堆积历史。
  const pendingSearchRef = useRef<string | null>(null);
  const writeListState = useCallback(
    (patch: Partial<CampaignListState>, options: { replace?: boolean } = {}) => {
      const live = new URLSearchParams(window.location.search);
      // 连续导航尚未提交时以 pending 目标为基线，避免第二次写入丢参数/被误判为无变化。
      const pending = pendingSearchRef.current;
      const current = pending !== null && pending !== live.toString() ? new URLSearchParams(pending) : live;
      const next = writeCampaignListState(
        current,
        { ...parseCampaignListState(current, parseOptions), ...patch },
        { defaultSize: defaultPageSize },
      );
      // page 是即时交互：先同步乐观页状态驱动查询，再写 URL（外部 URL 变化由 useSyncedNumberField 回填）。
      if (typeof patch.page === "number") writePage(patch.page);
      if (next.toString() === current.toString()) return;
      pendingSearchRef.current = next.toString();
      setParams(next, { replace: options.replace ?? false });
    },
    [parseOptions, defaultPageSize, setParams, writePage],
  );
  // URL 已提交（或外部导航接管）后清掉 pending 快照。
  useEffect(() => {
    pendingSearchRef.current = null;
  }, [params]);
  // #554：表格滚动视口可聚焦（方向键/PageUp/PageDown 键盘滚动），渲染后设置 tabIndex。
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    viewport.tabIndex = 0;
  }, []);
  // #539：记录“本次导航”时刻；越界纠偏只信任该时刻之后到达的响应，避免陈旧缓存 total 误纠偏。
  const pageNavRef = useRef(0);
  // #539：真实用户翻页标记：仅实际 page 变化置位，由 committed key 上的 effect 消费一次。
  // 初挂 / 同页 / size/filter/sort 作用域重置不置位（不作伪翻页）。
  const pendingNavRef = useRef(false);
  const goToPage = (next: number, mark = true) => {
    const target = Math.max(0, Math.trunc(next));
    pageNavRef.current = Date.now();
    if (mark && target !== page) pendingNavRef.current = true;
    writeListState({ page: target });
  };
  const [jumpValue, setJumpValue] = useState("");
  const [dateOpen, setDateOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // #538：选择代次——筛选/排序/清空/覆盖/离页使旧任务失效；同范围翻页保留选择。
  // 惰性 useState 保证只构造一次且身份稳定，不在 render 期访问 ref。
  const [selectionEpoch] = useState<SelectionEpoch>(() => makeSelectionEpoch());
  useEffect(() => () => selectionEpoch.bump(), [selectionEpoch]);
  const [initialColumnState] = useState(() => loadEntityColumnState(name));
  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    const order = [...initialColumnState.order];
    const hasCustomOrder = Boolean(localStorage.getItem(entityColumnStorageKey(name)));
    if (!hasCustomOrder) {
      const nameIdx = order.indexOf("name");
      if (nameIdx > 0) {
        order.splice(nameIdx, 1);
        order.unshift("name");
      }
    }
    return order;
  });
  const [visibleKeys, setVisibleKeys] = useState<string[]>(() => {
    const baseOrder = (() => {
      const hasCustomOrder = Boolean(localStorage.getItem(entityColumnStorageKey(name)));
      if (hasCustomOrder) return initialColumnState.order;
      const order = [...initialColumnState.order];
      const nameIdx = order.indexOf("name");
      if (nameIdx > 0) {
        order.splice(nameIdx, 1);
        order.unshift("name");
      }
      return order;
    })();
    return baseOrder.filter((key) => initialColumnState.visible.includes(key));
  });
  const [widths, setWidths] = useState<Record<string, number>>(initialColumnState.widths);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [columnsSearch, setColumnsSearch] = useState("");
  const [columnsDragging, setColumnsDragging] = useState(false);
  const dialogDepth = useContext(DialogDepth);
  const closeColumnsPanel = useCallback(() => {
    setColumnsOpen(false);
    setColumnsDragging(false);
  }, []);
  // Esc 由 dialog 栈顶独占：先收起列面板，不惊动下层页面/编辑器；拖拽中让位给 useColumnReorder 的 Esc。
  useEscapeLayer(closeColumnsPanel, columnsOpen && !columnsDragging);
  useEffect(() => {
    if (!columnsDragging) return;
    const stop = () => setColumnsDragging(false);
    window.addEventListener("pointerup", stop, true);
    window.addEventListener("pointercancel", stop, true);
    return () => {
      window.removeEventListener("pointerup", stop, true);
      window.removeEventListener("pointercancel", stop, true);
    };
  }, [columnsDragging]);
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selectAllBusy, setSelectAllBusy] = useState(false);
  // #538/#753：所有批量二次确认（Assign / Delete / Replace Domain / Report）统一走 Mantine ConfirmDialog，
  // 文案走 i18n；danger 色调并说明归档/不可回滚语义。空对象 = 无待确认动作。
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    tone: "default" | "danger";
    confirmLabel?: string;
    onConfirm: () => void;
  } | null>(null);
  const openConfirm = (request: Omit<NonNullable<typeof pendingConfirm>, "onConfirm"> & { onConfirm: () => void }) =>
    setPendingConfirm(request);
  const [bulkResult, setBulkResult] = useState<{
    updated: number;
    failed: Array<{ id: string; reason: string; references?: BulkDeliveryReference[] }>;
    error?: string;
    /** #538：本次批量动作类型（决定结果文案与确认语义）。 */
    action?: BulkAction;
    /** 分片中断后结果未知的对象（先只读对账）。 */
    unknown?: string[];
    /** 分片中断后尚未尝试的对象。 */
    untried?: string[];
    /** 未知项只读对账结果。 */
    reconciled?: ReconcileClassification;
    /** 本次确认时选定的目标组（对账必须用原目标，禁止按后来改动的下拉误判）。 */
    targetGroup?: string;
    /** clone 无法只读映射到新 ID：刷新列表后由用户显式确认。 */
    acknowledged?: boolean;
  } | null>(null);
  // #538 C06 + #1539：未对账的 unknown/untried 证据独立于可关闭/可清空的结果展示与选择状态——
  // dismiss/清空/全选不得抹掉未对账集合；同一动作（及所有批量写）在对账完成前保持不可重发。
  // 覆盖 Assign 与 state/clone/delete 非 Assign 动作。不引入持久任务系统。
  const [unresolved, setUnresolved] = useState<{
    action: BulkAction;
    unknown: string[];
    untried: string[];
    target: string;
    /** state 动作的目标状态，只读对账按它比较。 */
    stateValue?: string;
    failed: Array<{ id: string; reason: string }>;
  } | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // #544 (K4)：Offer CSV 导入——文件解析为 JSON 行 → dry-run 预览 → 确认提交（幂等键 name+network）。
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<null | {
    total: number;
    valid: number;
    skipped: Array<{ index: number; reason: string }>;
    failed: Array<{ index: number; reason: string }>;
  }>(null);
  const [importRows, setImportRows] = useState<Array<Record<string, unknown>>>([]);
  const [duplicateBusyId, setDuplicateBusyId] = useState<string | null>(null);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [cfBusyId, setCfBusyId] = useState<string | null>(null);
  const [cfError, setCfError] = useState<string | null>(null);
  // #617：域名手动复检——按 id 稳定 in-flight 防重（同 id 重复 0，异 id 允许并行）；409 明确提示重试。
  const [recheckBusyIds, setRecheckBusyIds] = useState<string[]>([]);
  const recheckInFlight = useRef<Set<string>>(new Set());
  const [recheckError, setRecheckError] = useState<string | null>(null);
  // #552：Groups 行删除——占用提示由 ConfirmDialog 承担；单独保留 busy/error 以便行内反馈。
  const [groupDeleteBusyId, setGroupDeleteBusyId] = useState<string | null>(null);
  const [groupDeleteError, setGroupDeleteError] = useState<string | null>(null);
  const [replaceDomain, setReplaceDomain] = useState("");
  const [replacePreview, setReplacePreview] = useState<{
    applied: number;
    skipped: Array<{ id: string; reason: string }>;
  } | null>(null);
  // #1539：Replace Domain 的 PUT 失败可能是“服务端已生效但回执丢失”——持久记录待只读对账的 ID 与目标 host，
  // 对账前禁止重复 Replace，避免把未知结果当普通失败重放。
  const [replaceUnresolved, setReplaceUnresolved] = useState<{ ids: string[]; host: string } | null>(null);
  const [replaceProgress, setReplaceProgress] = useState<{ done: number; total: number } | null>(null);
  const supportsReplaceDomain = name === "offers";
  const supportsGroup = config.fields.some((field) => field.key === "group_name");
  // #538：对象能力矩阵（Keitaro 双端矩阵）——仅矩阵内对象渲染对应批量动作，无越权动作。
  // bulk-state 支持 campaigns/offers/landings/sources（domains/networks 无同义启停状态语义）。
  const supportsBulkState = name === "campaigns" || name === "offers" || name === "landings" || name === "sources";
  const supportsBulkClone = name === "campaigns" || name === "offers" || name === "landings" || name === "sources";
  const supportsBulkDelete = supportsBulkClone || name === "domains";
  // #538：批量 Report（矩阵：仅 Campaigns）——报表页经 dims + filter_<dim>=in:… 共享选中集。
  const supportsBulkReport = name === "campaigns";
  const navigate = useNavigate();

  // Persist visibility/order immediately; width drags also converge through this effect.
  useEffect(() => {
    saveMantineColumnState(localStorage, entityColumnStorageKey(name), {
      order: columnOrder,
      visible: visibleKeys,
      widths,
    });
  }, [name, columnOrder, visibleKeys, widths]);

  const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);

  // #1539：外部导航（深链 / 前进后退 / 同路由 Group 链接）先规范化 URL：非法、越界或非白名单值
  // 回写为当前解析结果，仅 replace 不新增历史。dns/landing 等 schema 参数按解析结果原样保留，
  // 不再被旧本地 state 的「dns: ""」静默删除。
  useEffect(() => {
    // router 的 params 快照与地址栏不一致时可能是并发导航中间态，先不动，避免抢写别的目标。
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    const canonical = writeCampaignListState(params, urlState, { defaultSize: defaultPageSize });
    if (canonical.toString() === params.toString()) return;
    setParams(canonical, { replace: true });
  }, [params, urlState, defaultPageSize, setParams]);

  const listFilters = useMemo(
    () => ({
      search: deferredSearch.trim().slice(0, 100) || undefined,
      state: state || undefined,
      group: group || undefined,
      source: source || undefined,
      network: network || undefined,
      landing: landing || undefined,
      // #540：Sources With clicks——服务端在统计窗口内过滤 clicks > 0（URL clicks=1 可复现）。
      clicks: urlState.clicks === "1" || undefined,
      // #1148 C：Flows 收藏过滤——服务端只返回 ★ 收藏的 Flow（URL favourite=1 可复现）。
      favourite: urlState.favourite === "1" || undefined,
    }),
    [deferredSearch, state, group, source, network, landing, urlState.clicks, urlState.favourite],
  );
  const sortOptions = useMemo(
    () => ({
      sort,
      order,
      // #540：With clicks 需要统计窗口判定，任何时候开启都携带 since/until（不限于指标排序）。
      sinceIso: scopedTotals && (METRIC_SORT_COLUMNS.has(sort) || urlState.clicks === "1") ? since : undefined,
      untilIso: scopedTotals && (METRIC_SORT_COLUMNS.has(sort) || urlState.clicks === "1") ? until : undefined,
    }),
    [sort, order, scopedTotals, since, until, urlState.clicks],
  );
  // #486：只有 Campaigns 实际显示 Flows 列才携带投影计数（隐藏时目录/投影读取均为 0）。
  const flowsColumnVisible = name === "campaigns" && visibleKeys.includes("flows");
  // #539：queryKey 经 useMemo 以原子依赖稳定（query 与精准失效复用同一 key，避免对象身份抖动导致 effect 无休止重跑）。
  const listQueryKey = useMemo(
    () =>
      queryKeys.entities.list(name, {
        search: listFilters.search,
        state: listFilters.state,
        group: listFilters.group,
        source: listFilters.source,
        network: listFilters.network,
        landing: listFilters.landing,
        clicks: listFilters.clicks,
        favourite: listFilters.favourite,
        sort,
        order,
        sinceIso: sortOptions.sinceIso,
        untilIso: sortOptions.untilIso,
        page,
        pageSize,
        ...(name === "campaigns" ? { flowCounts: flowsColumnVisible } : {}),
        ...(listIdentity ? { identity: listIdentity } : {}),
      }),
    [
      name,
      listFilters.search,
      listFilters.state,
      listFilters.group,
      listFilters.source,
      listFilters.network,
      listFilters.landing,
      listFilters.clicks,
      listFilters.favourite,
      sort,
      order,
      sortOptions.sinceIso,
      sortOptions.untilIso,
      page,
      pageSize,
      flowsColumnVisible,
      listIdentity,
    ],
  );
  const listQ = useQuery({
    queryKey: listQueryKey,
    enabled: offersReadable,
    queryFn: ({ signal }) => {
      assertOfferReadSession();
      return listEntitiesPage(name, {
        limit: pageSize,
        offset: page * pageSize,
        ...listFilters,
        includeCapacity: name === "offers" ? true : undefined,
        includeFlowCounts: flowsColumnVisible ? true : undefined,
        ...sortOptions,
        signal,
      });
    },
    placeholderData: (previousData, previousQuery) =>
      (name !== "offers" && name !== "campaigns") ||
      (previousQuery?.queryKey[3] as { identity?: string } | undefined)?.identity === listIdentity
        ? previousData
        : undefined,
    retry: false,
  });
  // #538：placeholder/防抖未决不可操作——行选/批量只作用于“当前请求使用的有效筛选排序快照”。
  const scopeActionable = !listQ.isPlaceholderData && search === deferredSearch;
  // #538 C06：存在未对账的 unknown 时阻断重新派发（先只读对账），对账完成前 Assign/改组不可用。
  const unknownUnresolved = unresolved !== null;

  const sourcesQ = useQuery({
    queryKey: ["mantine-sources"],
    queryFn: () => listAllEntities("sources", {}, { maxRows: 10_000 }),
    enabled: name === "campaigns",
    staleTime: 60_000,
  });
  const groupsQ = useQuery({
    queryKey: ["mantine-groups"],
    queryFn: () => listAllEntities("groups", {}, { maxRows: 10_000 }),
    enabled:
      ui.filters.some((filter) => filter.enabled && filter.key === "group") || (supportsGroup && selected.length > 0),
    staleTime: 60_000,
  });
  const networksQ = useQuery({
    queryKey: ["mantine-network-options"],
    queryFn: () => listAllEntities("networks", {}, { maxRows: 10_000 }),
    enabled: ui.filters.some((filter) => filter.enabled && filter.key === "network"),
    staleTime: 60_000,
  });

  // #46 E01：workbench 作用域实体 → 报表实体名（前端透传 entity_scope）。
  const workbenchScope: Partial<Record<EntityName, string>> = {
    campaigns: "campaigns",
    offers: "offers",
    landings: "landings",
    sources: "sources",
  };
  const entityFilter = scopedTotals ? listFilters : undefined;
  const statsScope = name === "networks" ? undefined : workbenchScope[name];
  const hasMetrics = !!ui.dim || name === "networks";
  const statsQueryKey = useMemo(
    () => [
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
    [name, ui.dim, since, until, entityFilter, offersIdentity, campaignsIdentity],
  );
  const statsQ = useQuery({
    queryKey: statsQueryKey,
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
    staleTime: 30_000,
    retry: false,
  });
  // #465：Landings 额外读 progression AE 的落地页 LP 指标（LP clicks / LP CTR），并入 stats 供列渲染。
  // 读取非阻塞：progression 不可用/超时降级为空表，不阻塞列表主指标。
  const landingLpQueryKey = useMemo(() => ["entity-landing-lp", since, until], [since, until]);
  const landingLpQ = useQuery({
    queryKey: landingLpQueryKey,
    queryFn: () => (name === "landings" ? fetchLandingProgression(since, until) : new Map<string, never>()),
    enabled: name === "landings" && hasMetrics,
    staleTime: 30_000,
    retry: false,
  });
  const stats = useMemo(
    () => buildEntityStats(statsQ.data, landingLpQ.data, name),
    [statsQ.data, landingLpQ.data, name],
  );

  const totals = useMemo(
    // #540：With clicks 时 Σ 只统计窗口内 clicks > 0 的匹配对象（与服务端列表谓词同源 AE 数据）。
    () => (statsQ.data ?? []).filter((row) => urlState.clicks !== "1" || Number(row.clicks ?? 0) > 0),
    [statsQ.data, urlState.clicks],
  );
  const totalsReady = statsQ.isSuccess;

  const sourceNames = useMemo(
    () => new Map((sourcesQ.data ?? []).map((row) => [String(row.id), String(row.name ?? row.id)])),
    [sourcesQ.data],
  );

  // #678：Offers 列表「Aff. Network」列显示联盟名称而非原始 ID；缺失时回落 ID（不显示空白）。
  const networkNames = useMemo(
    () => new Map((networksQ.data ?? []).map((row) => [String(row.id), String(row.name ?? row.id)])),
    [networksQ.data],
  );

  const rows = offersReadable ? (listQ.data?.rows ?? []) : [];
  const total = offersReadable ? (listQ.data?.total ?? 0) : 0;
  // #539：1-based 总页数（受服务器 offset 预算截断）。
  const pages = totalPages(total, pageSize);
  const selectedRecords = rows.filter((row) => selected.includes(String(row.id)));
  const rangeLabel =
    dateValue.kind === "custom"
      ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
      : (RANGES.find((entry) => entry.key === dateValue.key)?.label ?? "Today");

  const applyJump = () => {
    const next = parseJumpPage(jumpValue, pages);
    if (next == null) return;
    goToPage(next - 1);
    setJumpValue("");
  };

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
  // 这样可避免 51→26→51 回升后命中旧 total 缓存把第三页误纠回第二页。
  useEffect(() => {
    if (!listQ.isSuccess || listQ.isPlaceholderData || listQ.dataUpdatedAt < pageNavRef.current) return;
    const last = Math.min(Math.max(0, Math.ceil(total / pageSize) - 1), maxOffsetPage(pageSize));
    if (Number.isInteger(page) && page > last) {
      // 渲染后微任务里纠偏，避免在 effect 内同步 setState（react-hooks/set-state-in-effect）。
      // 纠偏是实际翻页：标记 pending，由 committed key 消费时刷新目标页。
      queueMicrotask(() => {
        pageNavRef.current = Date.now();
        pendingNavRef.current = true;
        // 纠偏不是用户翻页：replace 当前历史项（urlState 仍指向越界页），由新 key 精确重查。
        writeListState({ page: last }, { replace: true });
      });
    }
  }, [listQ.isSuccess, listQ.isPlaceholderData, listQ.dataUpdatedAt, page, total, pageSize, writeListState]);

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

  const duplicate = async (row: EntityRow) => {
    setDuplicateBusyId(String(row.id));
    setDuplicateError(null);
    try {
      assertOfferWriteSession();
      const payload: Record<string, unknown> = { ...row };
      delete payload.id;
      delete payload.created_at;
      delete payload.updated_at;
      const nameKey = ui.columns.find((column) => column.kind === "name")?.key ?? "name";
      payload[nameKey] = `${String(row[nameKey] ?? row.id)} (copy)`;
      await createEntity(name, payload);
      assertOfferWriteSession();
      await refreshEntityCache(qc, name, [String(row.id)]);
      assertOfferWriteSession();
      await qc.invalidateQueries({ queryKey: ["entities", name] });
    } catch (error) {
      setDuplicateError((error as Error).message || entityTr("entityList.duplicateFailed", "duplicate failed"));
    } finally {
      setDuplicateBusyId(null);
    }
  };

  const clearSelection = useCallback(() => {
    // #538：清空即新代次——旧 in-flight 全选/分组的 success/error/finally 不得再回填。
    selectionEpoch.bump();
    setSelected([]);
    setBulkResult(null);
    setBulkGroup("");
  }, [selectionEpoch]);

  // #1542：排序改由 th 内的真实 button 触发（th 保持 columnheader + scope/aria-sort）。
  // 同列再次点击翻转方向；切换到其他列沿用当前方向（与旧 mantine-datatable 行为一致）。
  const sortByColumn = (key: string) => {
    if (!sortableKeys.has(key)) return;
    const nextOrder = sort === key ? (order === "asc" ? "desc" : "asc") : order;
    writeListState({ sort: key, order: nextOrder, page: 0 });
    clearSelection();
  };

  // #718 I6 + #1539：筛选/排序/页大小变化（含同路由链接、后退/前进、Clear filters）都是一次"范围已变"：
  // 在同一套 selectionEpoch 上 bump 并清空选择；page 不在范围签名内（同范围翻页保留选择）。
  // listFilters/sortOptions 身份稳定，只在真实值变化时触发。
  const scopeSignature = useMemo(
    () => JSON.stringify([name, listFilters, sortOptions, pageSize]),
    [name, listFilters, sortOptions, pageSize],
  );
  const scopeSignatureRef = useRef(scopeSignature);
  useEffect(() => {
    if (scopeSignatureRef.current === scopeSignature) return;
    scopeSignatureRef.current = scopeSignature;
    clearSelection();
  }, [scopeSignature, clearSelection]);

  const pageIds = rows.map((row) => String(row.id));

  const toggleColumn = (key: string, checked: boolean) => {
    setVisibleKeys((current) => nextVisibleAfterToggle(columnOrder, current, key, checked));
  };

  const resetColumns = () => {
    setColumnOrder(() => {
      const order = ui.columns.map((column) => column.key);
      const nameIdx = order.indexOf("name");
      if (nameIdx > 0) {
        order.splice(nameIdx, 1);
        order.unshift("name");
      }
      return order;
    });
    setVisibleKeys(defaultVisibleEntityKeys(name));
    setWidths({});
  };

  const moveColumn = useCallback(
    (fromKey: string, toKey: string) => {
      const current: MantineColumnState = { order: columnOrder, visible: visibleKeys, widths };
      const next = nextStateAfterMove(current, fromKey, toKey);
      if (next === current) return;
      setVisibleKeys(next.visible);
      setColumnOrder(next.order);
    },
    [columnOrder, visibleKeys, widths],
  );

  const reorder = useColumnReorder(visibleKeys, (nextVisible) => {
    setVisibleKeys(nextVisible);
    setColumnOrder((current) => reorderVisibleSlots(current, nextVisible));
  });
  const pickerReorder = useColumnReorder(visibleKeys, (nextVisible) => {
    setVisibleKeys(nextVisible);
    setColumnOrder((current) => reorderVisibleSlots(current, nextVisible));
  });
  const orderedPickerColumns = useMemo(() => {
    const byKey = new Map(ui.columns.map((column) => [column.key, column]));
    return columnOrder.map((key) => byKey.get(key)).filter((c): c is ListColumn => Boolean(c));
  }, [columnOrder, ui.columns]);
  const filteredPickerColumns = useMemo(() => {
    const term = columnsSearch.trim().toLowerCase();
    if (!term) return orderedPickerColumns;
    return orderedPickerColumns.filter(
      (column) => L(column.label).toLowerCase().includes(term) || column.key.toLowerCase().includes(term),
    );
  }, [orderedPickerColumns, columnsSearch]);
  const allFilteredPickerSelected =
    filteredPickerColumns.length > 0 && filteredPickerColumns.every((column) => visibleKeys.includes(column.key));
  const selectAllPickerColumns = (checked: boolean) => {
    let next = visibleKeys;
    for (const column of filteredPickerColumns) {
      next = nextVisibleAfterToggle(columnOrder, next, column.key, checked);
    }
    setVisibleKeys(next);
  };
  const onColumnsPanelPointerDownCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("input,select,textarea,[role='separator']")) return;
    if (target.closest("[data-column-key]")) setColumnsDragging(true);
  };

  const invertPage = () => {
    // #538：placeholder/防抖未决不可操作——placeholder 行不产生选择。
    if (!scopeActionable) return;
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
    if (total === 0 || !scopeActionable) return;
    // #538：覆盖选择产生新代次；绑定本次"有效筛选/排序快照"，旧请求不得回填。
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
          ...listFilters,
          ...sortOptions,
        });
        assertListSession();
        if (!selectionEpoch.isCurrent(epoch)) return; // 范围已变：丢弃旧响应，不回填选择
        ids.push(...data.rows.map((row) => String(row.id)));
        if (data.rows.length === 0) break;
      }
      assertListSession();
      if (!selectionEpoch.isCurrent(epoch)) return;
      setSelected([...new Set(ids)]);
    } catch (error) {
      if (selectionEpoch.isCurrent(epoch)) setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
    } finally {
      setSelectAllBusy(false);
    }
  };

  const executeBulkAssign = async (targetGroup: string) => {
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
          const result = await bulkAssignGroup(name, chunk, targetGroup);
          assertListSession();
          return result;
        },
      });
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
      const failed = outcome.confirmedFailed.map((f) => ({
        id: f.id,
        reason: maskBulkReason(f.reason),
        ...(f.references?.length ? { references: f.references } : {}),
      }));
      if (sessionIntact && outcome.unknown.length > 0)
        setUnresolved({
          action: "assign",
          unknown: outcome.unknown,
          untried: outcome.untried,
          target: targetGroup,
          failed,
        });
      if (!selectionEpoch.isCurrent(epoch) || !sessionIntact) return;
      setBulkResult({
        updated: outcome.updated,
        failed,
        unknown: outcome.unknown,
        untried: outcome.untried,
        error: outcome.error,
        targetGroup,
        action: "assign",
      });
      setSelected(failed.map((f) => f.id));
      if (failed.length === 0 && outcome.unknown.length === 0) setBulkGroup("");
    } finally {
      setBulkBusy(false);
    }
  };

  const runBulkAssign = () => {
    if (!bulkGroup || selected.length === 0) return;
    if (!scopeActionable) return;
    if (unknownUnresolved) return;
    const targetGroup = bulkGroup;
    openConfirm({
      title: L("Assign group"),
      message: i18n.t("bulk.assignConfirm", {
        defaultValue: `Assign {{count}} selected ${name} to group "{{group}}"?`,
        count: selected.length,
        name,
        group: targetGroup,
      }),
      tone: "default",
      confirmLabel: L("Assign"),
      onConfirm: () => void executeBulkAssign(targetGroup),
    });
  };

  /**
   * #538 C06 + #1539：未知项对账。Assign 比较原目标组、state 比较目标状态、delete 把已归档视为已应用；
   * 回填前重验代次/会话；404 落 missing 且不并入重试。clone 产生新 ID，无法只读映射——
   * 刷新列表后由用户显式确认（acknowledged）才清除持久警告。
   */
  const reconcileUnknown = async () => {
    if (!unresolved) return;
    const { action, unknown: ids, untried, target: targetGroup, failed, stateValue } = unresolved;
    const epoch = selectionEpoch.current();
    setBulkBusy(true);
    try {
      assertListSession();
      if (action === "clone") {
        // 克隆生成全新 ID，旧 ID 仍存在，无法用只读查询判断“哪些已克隆”：刷新列表供人工核对后显式确认。
        await qc.invalidateQueries({ queryKey: ["entities", name] });
        setBulkResult((current) => ({
          ...(current ?? { updated: 0, failed, unknown: ids, untried }),
          action,
          unknown: ids,
          untried,
          error: undefined,
          acknowledged: true,
        }));
        setUnresolved(null);
        return;
      }
      const rows: Array<{ id: string; groupName: string | null; state: string; archived: boolean }> = [];
      for (const id of ids) {
        // 逐条派发前/回执后校验原会话；单条 404 落 missing 并继续；非 404 错误保持未完成。
        assertListSession();
        try {
          const row = await getEntity(name, id);
          assertListSession();
          rows.push({
            id,
            groupName: (row.group_name as string | null | undefined) ?? null,
            state: String(row.state ?? row.status ?? ""),
            archived: Boolean(row.archived_at),
          });
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) continue;
          throw error;
        }
      }
      // 复用同一分类器表达三种动作的对账语义（assign=目标组；state=目标状态；delete=是否已归档）。
      const archiveTarget = "__archived__";
      const mapped = rows.map((row) => ({
        id: row.id,
        groupName:
          action === "assign" ? row.groupName : action === "state" ? row.state : row.archived ? archiveTarget : "",
      }));
      const target = action === "assign" ? targetGroup : action === "state" ? (stateValue ?? "") : archiveTarget;
      const classified = classifyReconciled(ids, target, mapped);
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
        const base = current ?? { updated: 0, failed, unknown: ids, untried, action };
        return { ...base, action, reconciled: classified, error: undefined, targetGroup };
      });
      // 只把仍待处理的并入选择；missing（详情已确认不存在）不进入重试。
      const keep = new Set(failed.map((f) => f.id));
      for (const id of classified.pending) keep.add(id);
      setSelected([...keep]);
      setUnresolved(null);
    } catch (error) {
      // 失败回填同样只在代次未过期时进行；unknown 边界（unresolved）保持不变。
      if (selectionEpoch.isCurrent(epoch))
        setBulkResult((current) => (current ? { ...current, error: (error as Error).message } : current));
    } finally {
      setBulkBusy(false);
    }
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
    if (!host || selected.length === 0 || unknownUnresolved || replaceUnresolved) return;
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
        assertOfferWriteSession();
        const data = await listEntitiesPage("offers", {
          limit: EXPORT_PAGE_SIZE,
          offset,
          ...listFilters,
          includeCapacity: true,
          ...sortOptions,
        });
        for (const row of data.rows) {
          const id = String(row.id);
          if (wanted.has(id)) selectedRows.set(id, row);
        }
        if (selectedRows.size >= wanted.size) break;
        if (data.rows.length < EXPORT_PAGE_SIZE || offset + data.rows.length >= data.total) break;
      }

      assertOfferWriteSession();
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
      const applyReplace = async () => {
        setBulkBusy(true);
        setReplaceProgress({ done: 0, total: selected.length });
        const appliedIds: string[] = [];
        try {
          let applied = 0;
          const putFailed: Array<{ id: string; reason: string }> = [];
          let done = 0;
          for (const id of selected) {
            done += 1;
            setReplaceProgress({ done, total: selected.length });
            if (skipped.some((entry) => entry.id === id)) continue;
            const row = selectedRows.get(id);
            const url = typeof row?.url === "string" ? row.url : "";
            const next = replaceHost(url, host);
            if (!next) {
              putFailed.push({ id, reason: "invalid URL" });
              continue;
            }
            try {
              assertOfferWriteSession();
              await updateEntity("offers", id, { url: next });
              appliedIds.push(id);
              applied += 1;
            } catch (error) {
              putFailed.push({ id, reason: (error as Error).message });
            }
          }
          setReplacePreview({ applied, skipped: [...skipped, ...putFailed] });
          setSelected([...new Set([...skipped, ...putFailed].map((entry) => entry.id))]);
          // PUT 失败可能是服务端已生效但回执丢失：保留待对账清单，对账前阻止重复 Replace。
          if (putFailed.length > 0) setReplaceUnresolved({ ids: putFailed.map((entry) => entry.id), host });
          if (putFailed.length === 0) setReplaceDomain("");
        } catch (error) {
          setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
        } finally {
          setBulkBusy(false);
          setReplaceProgress(null);
          if (appliedIds.length && offersIdentity === sessionIdentity()) void refreshEntityCache(qc, name, appliedIds);
        }
      };
      openConfirm({
        title: L("Replace domain"),
        message:
          `Replace domain in ${confirmApplied} of ${selected.length} selected offers with "${host}"? ` +
          `${skipped.length > 0 ? `${skipped.length} skipped (invalid/missing/unchanged). ` : ""}` +
          "Path and query are preserved. Applied rows are saved immediately (no rollback).",
        tone: "danger",
        confirmLabel: L("Replace"),
        onConfirm: () => void applyReplace(),
      });
      return;
    } catch (error) {
      setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
    } finally {
      setBulkBusy(false);
      if (succeeded.length && offersIdentity === sessionIdentity()) void refreshEntityCache(qc, name, succeeded);
    }
  };

  /** #1539：Replace Domain 未知宿主只读对账——回读 URL host，已换域名的计为已应用；确认后才恢复 Replace。 */
  const reconcileReplaceDomain = async () => {
    if (!replaceUnresolved) return;
    const { ids, host } = replaceUnresolved;
    const epoch = selectionEpoch.current();
    setBulkBusy(true);
    try {
      assertOfferWriteSession();
      const applied: string[] = [];
      const pending: Array<{ id: string; reason: string }> = [];
      for (const id of ids) {
        assertOfferWriteSession();
        try {
          const row = await getEntity("offers", id);
          assertOfferWriteSession();
          const url = typeof row.url === "string" ? row.url : "";
          if (urlHost(url) === host) applied.push(id);
          else pending.push({ id, reason: "host not replaced yet" });
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) continue;
          throw error;
        }
      }
      try {
        if (applied.length) await refreshEntityCache(qc, "offers", applied);
      } catch {
        /* 缓存刷新尽力而为。 */
      }
      if (!selectionEpoch.isCurrent(epoch)) return;
      setReplacePreview({ applied: applied.length, skipped: pending });
      setSelected(pending.map((entry) => entry.id));
      setReplaceUnresolved(null);
    } catch (error) {
      setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
    } finally {
      setBulkBusy(false);
    }
  };

  // #538：通用批量动作执行器——分片写入（200/片，未知中断三分）→ 失败保留/成功缓存刷新。
  // Delete 的二次确认由打开的 ConfirmDialog 承担（#753）；状态/复制类直接调用端点。
  // 与批量 Assign 共用 runBulkGroupAssignment（确认成功/结果未知/尚未尝试三分 + 代次/会话校验）。
  const executeBulkAction = async ({
    action,
    endpoint,
    payload,
    stateValue,
  }: {
    action: "state" | "clone" | "delete";
    endpoint: string;
    payload: (chunk: string[]) => Record<string, unknown>;
    /** state 动作的目标状态：持久 unresolved 对账按它比较实际状态（不使用后来改动的 UI）。 */
    stateValue?: string;
  }) => {
    if (selected.length === 0 || !scopeActionable || unknownUnresolved || bulkBusy || selectAllBusy) return;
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
          const data = await apiFetch<{
            ok: true;
            updated?: number;
            failed?: Array<{ id: string; reason: string; references?: BulkDeliveryReference[] }>;
          }>(endpoint, {
            method: "POST",
            timeoutMs: 45_000,
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload(chunk)),
          });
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
      const failed = outcome.confirmedFailed.map((f) => ({
        id: f.id,
        reason: maskBulkReason(f.reason),
        ...(f.references?.length ? { references: f.references } : {}),
      }));
      // #1539：非 Assign 动作的 unknown/untried 同样写入持久 unresolved（独立于可关闭的结果 Alert/选择），
      // 即使范围已变也保留证据；对账前阻断重复提交。
      if (sessionIntact && outcome.unknown.length > 0)
        setUnresolved({
          action,
          unknown: outcome.unknown,
          untried: outcome.untried,
          target: "",
          ...(stateValue ? { stateValue } : {}),
          failed,
        });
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
    // #538：状态/复制类动作直接调批量端点（brief：#753 仅 Delete 需二次确认）。
    void executeBulkAction({
      action: "state",
      endpoint: `/api/admin/${name}/bulk-state`,
      payload: (chunk) => ({ ids: chunk, state: "active" }),
      stateValue: "active",
    });
  };
  const runBulkDisable = () => {
    // #538：offers/landings/sources 的停用值为 paused；campaigns 为 inactive。
    const off = name === "campaigns" ? "inactive" : "paused";
    void executeBulkAction({
      action: "state",
      endpoint: `/api/admin/${name}/bulk-state`,
      payload: (chunk) => ({ ids: chunk, state: off }),
      stateValue: off,
    });
  };
  const runBulkClone = () => {
    void executeBulkAction({
      action: "clone",
      endpoint: `/api/admin/${name}/bulk-clone`,
      payload: (chunk) => ({ ids: chunk }),
    });
  };
  const runBulkDelete = () => {
    openConfirm({
      title: L("Delete"),
      message: i18n.t("bulk.deleteConfirm", {
        defaultValue: `Delete {{count}} selected ${name}? They are archived and can be restored from Archive.`,
        count: selected.length,
        name,
      }),
      tone: "danger",
      confirmLabel: i18n.t("bulk.deleteConfirmAction", {
        defaultValue: "Archive",
      }),
      onConfirm: () =>
        void executeBulkAction({
          action: "delete",
          endpoint: `/api/admin/${name}/bulk-delete`,
          payload: (chunk) => ({ ids: chunk }),
        }),
    });
  };
  // #538：批量 Report——报表页完全由 URL 派生（dims + filter_<dim>=in:ids），
  // 不触碰报表路由；服务端 filter 值上限 128 字符，超限明确提示并中止而非静默截断。
  const runBulkReport = () => {
    if (selected.length === 0 || !scopeActionable || bulkBusy) return;
    const dim = REPORT_DIM[name];
    if (!dim) return;
    const encoded = `in:${selected.join(",")}`;
    if (encoded.length > 120) {
      setBulkResult({
        updated: 0,
        failed: [],
        error: i18n.t("bulk.reportTooMany", {
          defaultValue:
            "Selection is too large for a shared report URL (limit 120 characters). Narrow the selection and retry.",
        }),
      });
      return;
    }
    openConfirm({
      title: L("Report"),
      message: i18n.t("bulk.reportConfirm", {
        defaultValue: `Open a report for {{count}} selected ${name}?`,
        count: selected.length,
        name,
      }),
      tone: "default",
      confirmLabel: L("Open"),
      onConfirm: () => navigate(`/reports/create?dims=${dim}&filter_${dim}=${encodeURIComponent(encoded)}`),
    });
  };

  // #544：极简 CSV 解析（支持双引号转义 + 首行表头映射列名；未知列忽略）。
  const parseCsvRows = (text: string): Array<Record<string, string>> => {
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const records: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;
    for (const ch of normalized) {
      if (ch === '"') {
        quoted = !quoted;
      } else if (ch === "," && !quoted) {
        row.push(cell);
        cell = "";
      } else if (ch === "\n" && !quoted) {
        row.push(cell);
        cell = "";
        records.push(row);
        row = [];
      } else {
        cell += ch;
      }
    }
    if (cell !== "" || row.length > 0) {
      row.push(cell);
      records.push(row);
    }
    const header = (records.shift() ?? []).map((name) => name.trim().toLowerCase());
    const alias: Record<string, string> = {
      name: "name",
      "offer name": "name",
      url: "url",
      "offer url": "url",
      payout: "payout",
      currency: "currency",
      group: "group_name",
      "group name": "group_name",
      group_name: "group_name",
      network: "network_id",
      "network id": "network_id",
      network_id: "network_id",
      "offer type": "offer_type",
      offer_type: "offer_type",
      status: "status",
      notes: "notes",
    };
    const out: Array<Record<string, string>> = [];
    for (const record of records) {
      if (record.length === 1 && record[0].trim() === "") continue;
      const object: Record<string, string> = {};
      for (let index = 0; index < record.length; index += 1) {
        const key = alias[header[index]];
        if (!key) continue;
        const value = record[index].trim();
        if (value) object[key] = value;
      }
      if (Object.keys(object).length > 0) out.push(object);
    }
    return out;
  };
  const importOffersDryRun = async (rows: Array<Record<string, unknown>>) => {
    const data = await apiFetch<{
      ok: true;
      total: number;
      valid: number;
      skipped: Array<{ index: number; reason: string }>;
      failed: Array<{ index: number; reason: string }>;
    }>(`/api/admin/offers/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows, dryRun: true }),
    });
    return data;
  };
  const handleOfferCsvFile = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    setImportPreview(null);
    try {
      const rows = parseCsvRows(await file.text());
      if (rows.length === 0) {
        setImportError(i18n.t("csvImport.empty", { defaultValue: "No rows parsed from the CSV file." }));
        return;
      }
      setImportRows(rows);
      setImportBusy(true);
      const preview = await importOffersDryRun(rows);
      setImportPreview({ ...preview });
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "CSV import failed");
    } finally {
      setImportBusy(false);
    }
  };
  const confirmOfferImport = async () => {
    if (importRows.length === 0 || importBusy || !importPreview) return;
    setImportBusy(true);
    try {
      const result = await apiFetch<{
        ok: true;
        total: number;
        valid: number;
        inserted: number;
        skipped: Array<{ index: number; reason: string }>;
        failed: Array<{ index: number; reason: string }>;
      }>(`/api/admin/offers/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rows: importRows, dryRun: false }),
      });
      setImportPreview({
        total: importPreview.total,
        valid: result.inserted + result.failed.length,
        skipped: result.skipped,
        failed: result.failed,
      });
      void refreshEntityCache(qc, "offers");
      if (csvInputRef.current) csvInputRef.current.value = "";
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "CSV import failed");
    } finally {
      setImportBusy(false);
    }
  };

  const exportCsv = async () => {
    const notify = beginCsvExport(setExportError);
    setExportBusy(true);
    setExportError(null);
    try {
      assertOfferReadSession();
      assertListSession();
      // #1539：先确认可见指标列的数据已成功就绪（未就绪则 await 查询，失败则抛错中止），
      // 避免把未加载/失败的指标静默写成 “—” 并记入导出历史。失败时不生成文件、不记历史。
      const exportStats = await ensureExportMetrics();
      assertListSession();
      const all = await listAllEntities(
        name,
        {
          ...listFilters,
          includeCapacity: name === "offers" ? true : undefined,
          // #486 返工：列可见并执行全量 CSV 时，各分页请求携带受权限的 Flows 投影，避免把正数导成假 0。
          includeFlowCounts: flowsColumnVisible ? true : undefined,
          ...sortOptions,
        },
        { maxRows: EXPORT_MAX_ROWS, beforePage: assertListSession },
      );
      assertListSession(); // 末页回执后、生成文件/记录导出历史前再校验原会话
      const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
      const rangeKey = dateValue.kind === "preset" ? dateValue.key : urlState.range;
      assertListSession();
      downloadRowsCsvAndRecord(
        `${name}-${rangeKey}.csv`,
        all,
        (rows) =>
          [
            head,
            ...rows.map((row) =>
              visibleColumns.map((column) => csvCell(entityCellText(column, row, exportStats, true))).join(","),
            ),
          ].join("\r\n"),
        { onNotice: notify },
      );
    } catch (error) {
      notify(
        entityTr("entityList.exportFailed", "Export failed: {{message}}. No file was downloaded.", {
          message: (error as Error).message,
        }),
      );
    } finally {
      setExportBusy(false);
    }
  };

  const baseWidthByKey: Record<string, number> = {
    id: 72,
    name: narrow ? 260 : 320,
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
    lpViews: 96,
    lpClicks: 96,
    lpCtr: 92,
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
  // #554/C08：列宽键盘调整——分隔符可聚焦，←/→ 按 16px 步进（沿用最小/最大约束并持久化）。
  const resizeByKey = (key: string, event: React.KeyboardEvent<HTMLElement>) => {
    const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (direction === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = Math.round(Math.min(600, Math.max(60, columnWidth(key) + direction * 16)));
    setWidths((current) => ({ ...current, [key]: next }));
  };

  const columnByKey = new Map(ui.columns.map((column) => [column.key, column]));
  const visibleColumns = visibleKeys
    .map((key) => columnByKey.get(key))
    .filter((column): column is ListColumn => Boolean(column));
  /**
   * #1539：CSV 导出前确认可见指标列对应的查询已成功（未成功先 await 重试，仍失败则抛错中止），
   * 返回与当前查询结果同源的统计 Map，避免用渲染旧闭包导出一份 “—” 数据。
   */
  const ensureExportMetrics = async (): Promise<Map<string, ReportRow>> => {
    const metricColumnsVisible = visibleColumns.some((column) => column.metric != null);
    const lpMetricColumnsVisible =
      name === "landings" &&
      visibleColumns.some((column) => column.metric != null && LP_METRIC_KEYS.has(column.metric));
    let statsSuccess = statsQ.isSuccess;
    let lpSuccess = landingLpQ.isSuccess;
    const nextGap = () =>
      entityExportMetricGap({
        metricColumnsVisible,
        lpMetricColumnsVisible,
        stats: { isSuccess: statsSuccess },
        landingProgression: { isSuccess: lpSuccess },
      });
    let gap = nextGap();
    if (gap === "stats") {
      const result = await statsQ.refetch({ cancelRefetch: false });
      statsSuccess = result.isSuccess;
      if (!statsSuccess) {
        throw new Error(
          entityTr("entityList.metricsUnavailable", "metrics are unavailable ({{message}}); export was cancelled", {
            message: result.error?.message ?? entityTr("entityList.requestFailed", "request failed"),
          }),
        );
      }
      gap = nextGap();
    }
    if (gap === "landing-progression") {
      const result = await landingLpQ.refetch({ cancelRefetch: false });
      lpSuccess = result.isSuccess;
      if (!lpSuccess) {
        throw new Error(
          entityTr(
            "entityList.landingMetricsUnavailable",
            "landing metrics are unavailable ({{message}}); export was cancelled",
            { message: result.error?.message ?? entityTr("entityList.requestFailed", "request failed") },
          ),
        );
      }
    }
    const freshStats = qc.getQueryData<ReportRow[]>(statsQueryKey) ?? statsQ.data;
    const freshLp = qc.getQueryData<Map<string, LandingProgressionRow>>(landingLpQueryKey) ?? landingLpQ.data;
    return buildEntityStats(freshStats, freshLp, name);
  };
  const entityCellText = (
    column: ListColumn,
    row: EntityRow,
    statsMap: Map<string, ReportRow> = stats,
    statsReady: boolean = statsQ.isSuccess,
  ): string => {
    if (column.kind === "id") return String(row.id);
    switch (column.key) {
      case "capacity":
        return offerCapacityText(row.capacity, entityTr);
      case "features": {
        const features = [
          Number(row.crawlers) === 1 ? entityTr("entityList.featureCrawlers", "Crawlers") : null,
          Number(row.admin_dashboard) === 1 ? entityTr("entityList.featureAdmin", "Admin") : null,
          Number(row.https_only) === 1 ? entityTr("entityList.featureHttps", "HTTPS") : null,
        ].filter(Boolean);
        return features.length > 0 ? features.join(", ") : "—";
      }
      case "index":
        return row.index_page == null ? "—" : String(row.index_page);
      case "check_status":
        if (row.check_status === "unverified")
          return entityTr("entityList.checkUnverified", "DNS resolved; HTTP/TLS unverified");
        if (row.check_status === "fail") return entityTr("entityList.checkFailed", "DNS check failed");
        return i18n.t("object.notProbed");
      case "cf_status":
        switch (row.cf_status) {
          case "attached":
            return entityTr("entityList.cfAttached", "Attached");
          case "attaching":
          case "detaching":
            return "…";
          case "detached":
            return entityTr("entityList.cfDetached", "Detached");
          case "error":
            return entityTr("entityList.cfError", "Error");
          case "external":
          case "":
          case null:
          case undefined:
            return entityTr("entityList.cfExternal", "External");
          default:
            return String(row.cf_status);
        }
      default:
        break;
    }
    // #620：关联计数查询失败（`${key}_status=unavailable`）≠ 真实 0——纯文本/CSV 口径给“—”而非误导 0。
    if (row[`${column.key}_status`] === "unavailable") return "—";
    if (column.kind === "name") return String(name === "domains" ? (row.hostname ?? "") : (row.name ?? row.id));
    if (column.kind === "count") {
      if (name !== "campaigns") return "—";
      // #486：计数随列表投影下发；失败（unavailable/denied）与缺字段均为未知，不冒充 0。
      const status = row.flow_count_status;
      if (status === "unavailable" || status === "denied") return "—";
      return row.flow_count == null ? "—" : String(row.flow_count);
    }
    if (column.metric) return statsReady ? metricText(column.metric, statsMap.get(String(row.id))) : "—";
    switch (column.key) {
      case "source":
        return (
          sourceNames.get(String(row.default_source_id ?? "")) ?? String(row.source ?? row.default_source_id ?? "—")
        );
      case "group":
        // 纯文本口径（CSV/标签复用）；可点击版本见表格单元格 case "group"（#677）。
        return String(row.group_name ?? "—");
      case "campaign_count":
        // #1148 C：Flows 列表「Campaigns」列＝服务端按 campaign_flows 派生的 campaign_ids 长度
        // （未关联显示 0，不显示“—”）。d4d5963e 退役 ObjectList 时该口径未接回，列表只剩“—”。
        return String(flowCampaignIds(row).length);
      case "network_id":
        // #678：CSV 与单元格同口径输出联盟名称；联盟缺失时回落 ID。
        return (
          networkNames.get(String(row.network_id ?? "")) ?? (row.network_id == null ? "—" : String(row.network_id))
        );
      default:
        return row[column.key] == null ? "—" : String(row[column.key]);
    }
  };

  const applyCfAction = async (row: EntityRow, action: "attach" | "detach") => {
    if (name !== "domains") return;
    setCfBusyId(String(row.id));
    setCfError(null);
    try {
      await apiFetch(`/api/admin/domains/${row.id}/${action}`, { method: "POST" });
      await qc.invalidateQueries({ queryKey: ["entities", "domains"] });
    } catch (error) {
      setCfError((error as Error).message || entityTr("entityList.cfOperationFailed", "cloudflare operation failed"));
    } finally {
      setCfBusyId(null);
    }
  };

  // #552/F-ENTITY-17：Cloudflare detach 是破坏性写动作（移除自定义域名绑定，域名立即停止承载流量），
  // 统一走 danger 色调 ConfirmDialog；取消零 POST，确认后刷新实体缓存并保持错误反馈。
  // 其余 Cloudflare 写动作（attach / 盘点导入 / recheck）为非破坏性或只读探测，不增加阻断确认。
  const toggleCf = (row: EntityRow) => {
    if (name !== "domains") return;
    if (row.cf_status !== "attached") {
      void applyCfAction(row, "attach");
      return;
    }
    const hostname = String(row.hostname ?? row.id);
    openConfirm({
      title: i18n.t("domains.detachConfirmTitle", { defaultValue: "Detach from Cloudflare" }),
      message: i18n.t("domains.detachConfirmBody", {
        hostname,
        defaultValue: `Detach "${hostname}" from Cloudflare? Its custom domain binding will be removed and the hostname stops serving tracker traffic until it is attached again.`,
      }),
      tone: "danger",
      confirmLabel: i18n.t("domains.detachConfirmAction", { defaultValue: "Detach" }),
      onConfirm: () => void applyCfAction(row, "detach"),
    });
  };

  const recheckDomain = async (row: EntityRow) => {
    if (name !== "domains") return;
    const id = String(row.id);
    // #617：按 id 稳定的 in-flight 防重——同 id 并发重复点击 0 请求；不同 id 互不阻塞（按原需求并行）。
    if (recheckInFlight.current.has(id)) return;
    recheckInFlight.current.add(id);
    setRecheckBusyIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
    setRecheckError(null);
    try {
      // 真实路由为 POST（src/routes/admin.ts `r.post("/:id/check")`）。
      await apiFetch(`/api/admin/domains/${id}/check`, { method: "POST" });
      // 成功只刷新该域名实体（invalidate 实体前缀，非全局），无需整页刷新。
      await qc.invalidateQueries({ queryKey: ["entities", "domains"] });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setRecheckError(L("Domain changed during recheck"));
      } else {
        setRecheckError((error as Error).message || entityTr("entityList.domainCheckFailed", "domain check failed"));
      }
    } finally {
      recheckInFlight.current.delete(id);
      setRecheckBusyIds((ids) => ids.filter((busy) => busy !== id));
    }
  };

  // #552：Groups 行删除——二次确认走 Mantine ConfirmDialog。
  // 有占用的组显示影响面（per-type），后端仍会以 409 拒绝归档在用组，失败在此如实提示。
  const confirmDeleteGroup = (row: EntityRow) => {
    if (name !== "groups") return;
    const id = String(row.id);
    const groupLabel = String(row.name ?? row.id);
    const occupancy = row["occupancy"] as GroupOccupancy | null;
    const inUse = row["occupancy_status"] !== "unavailable" && occupancyTotal(occupancy) > 0;
    const detail = groupOccupancyDetail(occupancy, L);
    openConfirm({
      title: L("Delete"),
      message: inUse
        ? i18n.t("groups.deleteInUse", {
            defaultValue: `Group "${groupLabel}" is referenced by {{total}} objects ({{detail}}). Groups in use cannot be archived until those references are removed or reassigned.`,
            name: groupLabel,
            total: occupancyTotal(occupancy),
            detail,
          })
        : i18n.t("groups.deleteEmpty", {
            defaultValue: `Delete group "${groupLabel}"? It will be archived and can be restored from Archive.`,
            name: groupLabel,
          }),
      tone: "danger",
      confirmLabel: i18n.t("bulk.deleteConfirmAction", { defaultValue: "Archive" }),
      onConfirm: () => void doDeleteGroup(id),
    });
  };
  const doDeleteGroup = async (id: string) => {
    setGroupDeleteBusyId(id);
    setGroupDeleteError(null);
    try {
      await deleteEntity("groups", id);
      await refreshEntityCache(qc, "groups", [id]);
      await qc.invalidateQueries({ queryKey: ["entities", "groups"] });
    } catch (error) {
      // 后端对仍被引用的组返回 409 及 references；展示其 error 文案（含影响面），不冒充成功。
      setGroupDeleteError((error as Error).message || entityTr("entityList.deleteFailed", "delete failed"));
    } finally {
      setGroupDeleteBusyId(null);
    }
  };

  const exportRow = async (row: EntityRow) => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      assertOfferReadSession();
      assertCampaignReadSession();
      assertListSession();
      // #1539：行导出与整表导出同规则——先等待/校验指标查询，失败则报错且不下载文件。
      const exportStats = await ensureExportMetrics();
      assertListSession(); // 生成文件/记录导出历史前再校验原会话
      const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
      downloadRowsCsvAndRecord(
        `${name}-${row.id}.csv`,
        [row],
        (rows) =>
          [
            head,
            ...rows.map((r) =>
              visibleColumns.map((column) => csvCell(entityCellText(column, r, exportStats, true))).join(","),
            ),
          ].join("\r\n"),
        { onNotice: setExportError },
      );
    } catch (error) {
      setExportError(
        entityTr("entityList.exportFailed", "Export failed: {{message}}. No file was downloaded.", {
          message: (error as Error).message,
        }),
      );
    } finally {
      setExportBusy(false);
    }
  };

  // #1148 E2：表头 tooltip 优先展示 column.hint（列口径说明）；无 hint 才回退 label + drag to reorder。
  const columns: DataTableColumn<EntityRow>[] = visibleColumns.map((column, index) => ({
    accessor: column.key,
    title: (
      <span
        data-testid={`${name}-col-header-${column.key}`}
        data-col-key={column.key}
        title={
          column.hint
            ? L(column.hint)
            : entityTr("entityList.colHeaderTooltip", "{{label}} — drag to reorder", { label: L(column.label) })
        }
        {...reorder.headerProps(column.key)}
        className={`tc-col-drag ${reorder.over === column.key ? "tc-col-drag-over" : ""}`}
      >
        {sortableKeys.has(column.key) ? (
          <button
            type="button"
            aria-label={entitySortLabel(L(column.label), sort === column.key ? order : null)}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              sortByColumn(column.key);
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              flex: "1 1 auto",
              minWidth: 0,
              padding: 0,
              border: 0,
              background: "transparent",
              color: "inherit",
              font: "inherit",
              fontWeight: "inherit",
              textAlign: "left",
              cursor: "pointer",
            }}
          >
            {L(column.label)}
            <EntitySortIcon state={sort === column.key ? order : "none"} />
          </button>
        ) : (
          <span>{L(column.label)}</span>
        )}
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
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={i18n.t("ui.column.resizeWithWidth", {
              label: L(column.label),
              width: String(columnWidth(column.key)),
              defaultValue: `Resize ${L(column.label)}, current ${columnWidth(column.key)} px, ←/→ ±16 each`,
            })}
            aria-valuenow={columnWidth(column.key)}
            aria-valuemin={60}
            aria-valuemax={600}
            className="tc-col-resize"
            data-testid={`${name}-col-resize-${column.key}`}
            onPointerDown={(event) => startResize(column.key, event)}
            onKeyDown={(event) => resizeByKey(column.key, event)}
          />
        )}
      </span>
    ),
    width: columnWidth(column.key),
    textAlign: column.align === "right" ? "right" : undefined,
    cellsClassName: column.align === "right" || column.kind === "id" ? "tabular-nums" : undefined,
    // #1542：库不负责排序交互，避免把 th 的 role 覆盖为 button；排序由上方真实 button 承担。
    sortable: false,
    resizable: false,
    ...(column.kind === "name" && !narrow && visibleColumns[0]?.kind === "name"
      ? {
          customCellAttributes: () => ({ "data-pinned": "left" }),
        }
      : {}),
    render: (row) => {
      if (column.kind === "name") {
        const label = String(name === "domains" ? (row.hostname ?? "") : (row.name ?? row.id));
        return (
          <Group gap={4} wrap="nowrap" className="tc-name-cell">
            {/* #1148 C：Flows 列表名称列恢复 ★ 收藏开关（与 Campaign 编辑器 Flows 面板同一后端语义）。 */}
            {name === "flows" && (
              <FlowFavouriteButton
                flowId={String(row.id)}
                flowName={label}
                isFavourite={Number(row.is_favourite) === 1}
              />
            )}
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
              allowDuplicate={writable}
              narrow={narrow}
            />
          </Group>
        );
      }
      if (column.kind === "count") {
        if (name !== "campaigns") return "—";
        // #486：三态可区分——数字（含真实 0）、unavailable（查询失败，可刷新恢复）、denied（无 Flow 读取权）；
        // 投影未取回的占位行/缺字段不冒充 0（"—" 未知，待真实响应落地更新）。
        const status = row.flow_count_status;
        if (status === "unavailable") {
          return (
            <span data-testid={`${name}-count-unavailable-${row.id}`} title={L("Count temporarily unavailable")}>
              {L("Count temporarily unavailable")}
            </span>
          );
        }
        if (status === "denied") {
          return (
            <span data-testid={`${name}-count-denied-${row.id}`} title={L("Flows access required")}>
              {L("Flows access required")}
            </span>
          );
        }
        return row.flow_count == null ? (
          <span data-testid={`flows-${row.id}`}>—</span>
        ) : (
          // #677：Flows 计数直达该 Campaign 的 Flows 区，省去「进详情再找 Flows」的跳转。
          <Link to={`/campaigns/${encodeURIComponent(String(row.id))}`} data-testid={`flows-${row.id}`}>
            {String(row.flow_count)}
          </Link>
        );
      }
      if (column.metric) {
        const statsRow = stats.get(String(row.id));
        const text = statsQ.isLoading || statsQ.error ? "—" : metricText(column.metric, statsRow);
        const rawValue = statsRow && column.metric !== "botShare" ? statsRow[column.metric] : undefined;
        const tone = metricTone(column.metric, rawValue);
        if (tone) {
          return <span className={tone}>{text}</span>;
        }
        return text;
      }
      switch (column.key) {
        case "id":
          return String(row.id);
        case "offer_count":
        case "campaigns_count":
          // #620：失败≠真实 0——用可区分文案而非“—”/0，title 说明可经刷新（既有重试）恢复。
          if (row[`${column.key}_status`] === "unavailable") {
            return (
              <span data-testid={`${name}-count-unavailable-${row.id}`} title={L("Count temporarily unavailable")}>
                {L("Count temporarily unavailable")}
              </span>
            );
          }
          // #677 × 7：Networks 的 Offers 计数一步直达 `/offers?network=<id>`（后端已支持 network 筛选）。
          if (name === "networks" && column.key === "offer_count" && row.offer_count != null) {
            return (
              <Link
                to={`/offers?network=${encodeURIComponent(String(row.id))}`}
                data-testid={`${name}-count-link-${row.id}`}
              >
                {String(row.offer_count)}
              </Link>
            );
          }
          // #537 / #677：Landings 的 Offers 计数一步直达 `/offers?landing=<id>`（与 readLandingOfferCounts 同口径）。
          if (name === "landings" && column.key === "offer_count" && row.offer_count != null) {
            return (
              <Link
                to={`/offers?landing=${encodeURIComponent(String(row.id))}`}
                data-testid={`${name}-count-link-${row.id}`}
              >
                {String(row.offer_count)}
              </Link>
            );
          }
          return entityCellText(column, row);
        case "source": {
          // #677：Source 引用可点击直达 `/sources/:id`，标签沿用名称回退。
          const sourceId = String(row.default_source_id ?? row.source ?? "");
          const sourceLabel = sourceNames.get(sourceId) ?? String(row.source ?? row.default_source_id ?? "—");
          return <EntityRefLink entity="sources" id={sourceId} label={sourceLabel} />;
        }
        case "network_id": {
          // #678 + #677：联盟名称 + 直达 `/networks/:id`。
          const networkId = String(row.network_id ?? "");
          const networkLabel = networkNames.get(networkId) ?? (networkId || "—");
          return <EntityRefLink entity="networks" id={networkId} label={networkLabel} />;
        }
        case "group":
          return <GroupFilterLink basePath={config.path} group={row.group_name as string | null | undefined} />;
        default:
          return entityCellText(column, row);
      }
    },
  }));

  const metricColumns = visibleColumns.filter((column) => column.metric);
  // #552：Groups 占用计数列（服务端随行 occupancy 下发；失败显式「—」以区分真实 0）。
  const groupsCountColumn: DataTableColumn<EntityRow>[] =
    name === "groups"
      ? [
          {
            accessor: "occupancy",
            title: L("Count"),
            width: 88,
            resizable: false,
            sortable: false,
            render: (row) => {
              if (row["occupancy_status"] === "unavailable") {
                return (
                  <span
                    data-testid={`group-occupancy-unavailable-${row.id}`}
                    title={L("Count temporarily unavailable")}
                  >
                    —
                  </span>
                );
              }
              const occupancy = row["occupancy"] as GroupOccupancy | null;
              const detail = groupOccupancyDetail(occupancy, L);
              return (
                <span
                  data-testid={`group-occupancy-${row.id}`}
                  title={detail ? L("Groups") + ": " + detail : undefined}
                >
                  {occupancyTotal(occupancy)}
                </span>
              );
            },
          },
        ]
      : [];
  // #1541：移动端行操作为 44px 命中盒，操作列需按图标数量留宽（桌面仍用紧凑宽）。
  const actionIconCount = 1 + (name === "domains" && writable ? 2 : 0) + (name === "groups" && writable ? 1 : 0);
  const actionsWidth = name === "domains" && writable ? 96 : name === "groups" && writable ? 68 : 44;
  const narrowActionsWidth = Math.max(actionsWidth, actionIconCount * 44 + (actionIconCount - 1) * 4 + 16);
  const columnsWithActions: DataTableColumn<EntityRow>[] = [
    ...columns,
    ...groupsCountColumn,
    {
      accessor: "__actions",
      title: "",
      width: narrow ? narrowActionsWidth : actionsWidth,
      resizable: false,
      render: (row) => (
        <Group gap={narrow ? 4 : 2} wrap="nowrap">
          {name === "domains" && writable && (
            <ActionIcon
              size={narrow ? "md" : "sm"}
              variant="subtle"
              color="gray"
              aria-label={
                row.cf_status === "attached"
                  ? i18n.t("domains.detachRow", {
                      hostname: String(row.hostname ?? row.id),
                      defaultValue: `Detach ${String(row.hostname ?? row.id)} from Cloudflare`,
                    })
                  : i18n.t("domains.attachRow", {
                      hostname: String(row.hostname ?? row.id),
                      defaultValue: `Attach ${String(row.hostname ?? row.id)} to Cloudflare`,
                    })
              }
              data-testid={`row-cf-${row.id}`}
              loading={cfBusyId === String(row.id)}
              disabled={row.status === "archived"}
              onClick={() => void toggleCf(row)}
            >
              <Icon name={row.cf_status === "attached" ? "link" : "link-off"} width={15} height={15} />
            </ActionIcon>
          )}
          {name === "domains" && writable && (
            <ActionIcon
              size={narrow ? "md" : "sm"}
              variant="subtle"
              color="gray"
              aria-label={`${L("Recheck")} ${row.id}`}
              data-testid={`row-recheck-${row.id}`}
              loading={recheckBusyIds.includes(String(row.id))}
              disabled={recheckBusyIds.includes(String(row.id)) || row.status === "archived"}
              onClick={() => void recheckDomain(row)}
            >
              <Icon name="refresh" width={15} height={15} />
            </ActionIcon>
          )}
          {name === "groups" && writable && (
            <ActionIcon
              size={narrow ? "md" : "sm"}
              variant="subtle"
              color="red"
              aria-label={entityTr("entityList.deleteAria", "Delete {{id}}", { id: row.id })}
              data-testid={`row-delete-${row.id}`}
              loading={groupDeleteBusyId === String(row.id)}
              disabled={groupDeleteBusyId !== null}
              onClick={() => confirmDeleteGroup(row)}
            >
              <Icon name="trash" width={15} height={15} />
            </ActionIcon>
          )}
          <ActionIcon
            size={narrow ? "md" : "sm"}
            variant="subtle"
            color="gray"
            aria-label={entityTr("entityList.exportAria", "Export {{id}}", { id: row.id })}
            data-testid={`row-export-${row.id}`}
            onClick={() => void exportRow(row)}
          >
            <Icon name="download" width={15} height={15} />
          </ActionIcon>
        </Group>
      ),
    },
  ];

  // #1542：排序交互已由表头 button 承担；这里经 tableRef 给真实 th 写 scope/aria-sort。
  const tableRef = useRef<HTMLTableElement | null>(null);
  const setTableRef = useCallback((node: HTMLTableElement | null) => {
    tableRef.current = node;
  }, []);
  const semanticColumns = useMemo(
    () => visibleColumns.map((column) => ({ key: column.key, sortable: sortableKeys.has(column.key) })),
    [visibleColumns, sortableKeys],
  );
  useLayoutEffect(() => {
    applyTableHeaderSemantics(tableRef.current, semanticColumns, { key: sort, dir: order });
  }, [semanticColumns, sort, order]);

  const prefetchPage = (targetPage: number) => {
    if (!shouldPrefetchData() || targetPage < 0 || targetPage >= pages) return;
    const nextKey = [
      listQueryKey[0],
      listQueryKey[1],
      listQueryKey[2],
      { ...listQueryKey[3], page: targetPage },
    ] as const;
    void qc
      .prefetchQuery({
        queryKey: nextKey,
        queryFn: ({ signal }) => {
          assertOfferReadSession();
          return listEntitiesPage(name, {
            limit: pageSize,
            offset: targetPage * pageSize,
            ...listFilters,
            includeCapacity: name === "offers" ? true : undefined,
            includeFlowCounts: flowsColumnVisible ? true : undefined,
            ...sortOptions,
            signal,
          });
        },
        staleTime: 25_000,
      })
      .catch(() => {});
  };

  return (
    <Stack gap="sm" className="tc-mantine-page" data-testid={`object-list-${name}`}>
      <Group justify="space-between" align="center" wrap="wrap" gap="xs">
        <Group gap="xs" align="center" wrap="wrap">
          <Title order={2} mr={4}>
            {L(config.title)}
          </Title>
          {writable && (
            <span data-testid="object-create">
              <Button
                component={Link}
                to={`${config.path}/new`}
                size="xs"
                className="tc-btn tc-btn-primary"
                style={{
                  background: "var(--tc-primary)",
                  color: "var(--tc-on-success)",
                  borderColor: "var(--tc-primary)",
                }}
                data-testid={`${name}-create`}
              >
                {L(ui.createLabel)}
              </Button>
            </span>
          )}
          {/* #544 (K4)：Offer CSV 批量导入（dry-run 预览 → 确认）。 */}
          {name === "offers" && writable && (
            <>
              <input
                hidden
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                data-testid={`${name}-csv-input`}
                onChange={(event) => void handleOfferCsvFile(event.target.files?.[0])}
              />
              <Button
                size="xs"
                variant="default"
                data-testid={`${name}-import-csv`}
                loading={importBusy}
                onClick={() => csvInputRef.current?.click()}
              >
                {L("Import CSV")}
              </Button>
            </>
          )}
          {ui.groups && (
            <span data-testid="groups-link">
              <Button component={Link} to="/groups" size="xs" variant="default" data-testid={`${name}-groups`}>
                {L("Groups")}
              </Button>
            </span>
          )}
          <Button
            size="xs"
            variant="subtle"
            data-testid={`${name}-help`}
            onClick={() => help.open(entityHelpTopic(name))}
          >
            {L("Help")}
          </Button>
        </Group>

        <Group gap="xs" align="center" wrap="wrap" justify="flex-end" ml="auto" className="tc-entity-tools">
          {ui.range && (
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
          )}
          <Tooltip label={L("Refresh")}>
            <ActionIcon
              variant="default"
              size={30}
              aria-label={L("Refresh")}
              data-testid={`${name}-refresh`}
              loading={listQ.isFetching || (scopedTotals && statsQ.isFetching)}
              // #539：与 Legacy 刷新同语义——失效本实体全部页缓存（含未挂载页），
              // 使数据回升后跳回曾缓存空页/旧 total 的页码时真正重查，而不是命中 60s 内仍新鲜的旧缓存。
              onClick={() =>
                void Promise.all([
                  qc.invalidateQueries({ queryKey: ["entities", name] }),
                  ...(scopedTotals ? [statsQ.refetch()] : []),
                ])
              }
            >
              <Icon name="refresh" width={15} height={15} />
            </ActionIcon>
          </Tooltip>
          <Popover
            opened={columnsOpen}
            onChange={(next) => {
              setColumnsOpen(next);
              if (!next) setColumnsDragging(false);
            }}
            position="bottom-end"
            width="min(320px, calc(100vw - 2rem))"
            withinPortal
            trapFocus
            returnFocus
            closeOnEscape={false}
            middlewares={{ flip: true, shift: { padding: 16 }, size: { padding: 16 } }}
            zIndex={popupZIndex(dialogDepth)}
            shadow="lg"
            id={`${name}-columns-popover`}
          >
            <Tooltip label={L("Columns")}>
              <span data-testid="column-picker" className="inline-flex">
                <Popover.Target>
                  <ActionIcon
                    variant="default"
                    size={30}
                    aria-label={L("Columns")}
                    data-testid={`${name}-columns`}
                    onClick={() => setColumnsOpen((open) => !open)}
                  >
                    <Icon name="columns" width={15} height={15} />
                  </ActionIcon>
                </Popover.Target>
              </span>
            </Tooltip>
            <Popover.Dropdown
              data-testid="column-picker-panel"
              p="sm"
              className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] shadow-lg"
              style={{ maxHeight: "calc(100dvh - 24px)", overflowY: "auto", overscrollBehavior: "contain" }}
              onPointerDownCapture={onColumnsPanelPointerDownCapture}
            >
              <div data-testid={`${name}-columns-panel`}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{L("Columns")}</span>
                  <Button
                    size="xs"
                    variant="subtle"
                    aria-label={L("Reset")}
                    data-testid={`${name}-columns-reset`}
                    onClick={resetColumns}
                  >
                    {L("Reset")}
                  </Button>
                </div>
                <TextInput
                  type="search"
                  size="xs"
                  aria-label={i18n.t("columnPicker.searchLabel", { defaultValue: "Search columns" })}
                  placeholder={i18n.t("columnPicker.searchPlaceholder", { defaultValue: "Search..." })}
                  data-testid={`${name}-column-search`}
                  value={columnsSearch}
                  onChange={(event) => setColumnsSearch(event.currentTarget.value)}
                />
                <Checkbox
                  mt="xs"
                  label={i18n.t("columnPicker.selectAll", { defaultValue: "Select All" })}
                  checked={allFilteredPickerSelected}
                  disabled={filteredPickerColumns.length === 0}
                  data-testid={`${name}-column-select-all`}
                  onChange={(event) => selectAllPickerColumns(event.currentTarget.checked)}
                />
                <Stack
                  gap={4}
                  mt="xs"
                  data-testid="column-order-list"
                  data-column-order-group
                  onClickCapture={pickerReorder.onClickCapture}
                >
                  {filteredPickerColumns.length === 0 && (
                    <p className="text-sm text-[var(--tc-text-muted)]">
                      {i18n.t("columnPicker.noMatch", { defaultValue: "No matching columns" })}
                    </p>
                  )}
                  {filteredPickerColumns.map((column) => {
                    const position = visibleKeys.indexOf(column.key);
                    return (
                      <Group
                        key={column.key}
                        gap={4}
                        wrap="nowrap"
                        className="tc-entity-column-row tc-column-picker-row"
                        {...pickerReorder.headerProps(column.key)}
                        data-column-key={column.key}
                      >
                        <Checkbox
                          label={
                            <span>
                              {L(column.label)}
                              {column.hint && (
                                <span className="block text-xs" style={{ color: "var(--tc-text-muted)" }}>
                                  {L(column.hint)}
                                </span>
                              )}
                            </span>
                          }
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
                              className="tc-entity-column-grip"
                              aria-label={i18n.t("ui.column.reorder", {
                                label: L(column.label),
                                defaultValue: `Reorder ${L(column.label)}`,
                              })}
                              title={L("Drag to reorder; Alt+↑ / Alt+↓")}
                              data-testid={`${name}-column-grip-${column.key}`}
                              data-drag-handle="true"
                              {...pickerReorder.handleProps(column.key)}
                            >
                              <DragHandle />
                            </ActionIcon>
                            <ActionIcon
                              size="xs"
                              variant="subtle"
                              color="gray"
                              className="tc-column-picker-move"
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
                              className="tc-column-picker-move"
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
                </Stack>
              </div>
            </Popover.Dropdown>
          </Popover>
        </Group>
      </Group>

      <Group gap="xs" align="center" wrap="wrap">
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
              // 连续输入用 replace，不把每个按键写进浏览器历史。
              writeListState({ q: next.slice(0, 100), page: 0 }, { replace: true });
              clearSelection();
            }}
          />
        </div>
        {/* #1148 C：Flows「Favourite flows」过滤——与 ★ 列同源（服务端 ?favourite=1），URL 可复现/可刷新。 */}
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
              const patch: Partial<CampaignListState> = { page: 0 };
              if (filter.key === "state") patch.state = next ?? "";
              else if (filter.key === "group") patch.group = next ?? "";
              else if (filter.key === "source") patch.source = next ?? "";
              else if (filter.key === "network") patch.network = next ?? "";
              else return;
              // 显式筛选 push 历史：浏览器后退可恢复上一次筛选。
              writeListState(patch);
              clearSelection();
            };
            const options =
              filter.key === "state"
                ? (filter.options ?? []).map((option) => ({
                    value: option,
                    label: i18n.t(`state.${option}`, { defaultValue: option }),
                  }))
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
            const widthClass =
              filter.key === "network"
                ? "tc-entity-filter-input--wide"
                : filter.key === "group" || filter.key === "source"
                  ? "tc-entity-filter-input--mid"
                  : "";
            return (
              <div key={filter.key} data-testid={`${name}-filter-${filter.key}`} className="tc-entity-filter">
                <StackedSelect
                  size="xs"
                  className={`tc-entity-filter-input ${widthClass}`.trim()}
                  aria-label={L(filter.label)}
                  placeholder={L(filter.label)}
                  clearable
                  searchable={filter.key !== "state"}
                  value={value}
                  onChange={setValue}
                  data={options}
                />
              </div>
            );
          })}
        {/* #540：With clicks（Sources）——独立于生命周期状态的统计条件，可与状态取交集。 */}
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
        {/* #1539：/offers?landing=<id> 深链筛选必须有可见的选中态与清除入口（不能只暗中生效）。 */}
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
      </Group>

      {listQ.isLoading && (
        <Text size="sm" data-testid={`${name}-loading`}>
          {L("Loading…")}
        </Text>
      )}
      <QueryErrorNotice scope="list" error={listQ.error} fetching={listQ.isFetching} onRetry={() => listQ.refetch()} />
      {duplicateError && (
        <Alert color="red" title={L("Duplicate failed")} withCloseButton onClose={() => setDuplicateError(null)}>
          {duplicateError}
        </Alert>
      )}
      {/* #544：CSV 导入预览 / 结果（dry-run 后确认；失败逐行原因）。 */}
      {importError && (
        <Alert color="red" title={L("Import failed")} withCloseButton onClose={() => setImportError(null)}>
          {importError}
        </Alert>
      )}
      {importPreview && (
        <Alert
          color={importPreview.failed.length > 0 ? "yellow" : "teal"}
          title={L("Import CSV")}
          withCloseButton
          onClose={() => {
            setImportPreview(null);
            if (csvInputRef.current) csvInputRef.current.value = "";
          }}
        >
          <Text size="sm">
            {i18n.t("csvImport.preview", {
              defaultValue: "{{valid}} valid, {{skipped}} duplicates skipped, {{failed}} errors",
              valid: importPreview.valid,
              skipped: importPreview.skipped.length,
              failed: importPreview.failed.length,
            })}
          </Text>
          {importPreview.failed.length > 0 && (
            <Text size="xs" mt={4}>
              {importPreview.failed
                .slice(0, 5)
                .map((failure) => `#${failure.index + 2}: ${failure.reason}`)
                .join("; ")}
            </Text>
          )}
          <Button
            size="xs"
            mt={8}
            variant="filled"
            data-testid="offers-import-confirm"
            disabled={importPreview.valid === 0 || importBusy}
            loading={importBusy}
            onClick={() => void confirmOfferImport()}
          >
            {L("Import")}
          </Button>
        </Alert>
      )}
      <QueryErrorNotice
        scope="metrics"
        error={statsQ.error}
        fetching={statsQ.isFetching}
        onRetry={() => statsQ.refetch()}
      />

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
              disabled={!scopeActionable}
              onClick={() => void selectAllMatching()}
            >
              {L("Select all")} {Math.min(total, EXPORT_MAX_ROWS)}
            </Button>
          )}
          <Button
            size="xs"
            variant="default"
            data-testid={`${name}-bulk-invert-page`}
            disabled={!scopeActionable}
            onClick={invertPage}
          >
            {L("Invert page")}
          </Button>
          <Button size="xs" variant="default" data-testid={`${name}-bulk-clear`} onClick={clearSelection}>
            {L("Clear")}
          </Button>
          {/* #538：对象能力矩阵渲染的批量动作（Keitaro 双端矩阵；Enable/Disable 仅 Campaigns）。 */}
          {supportsBulkState && writable && (
            <>
              <Button
                size="xs"
                variant="default"
                data-testid={`${name}-bulk-enable`}
                loading={bulkBusy}
                disabled={!scopeActionable || bulkBusy || selectAllBusy || unknownUnresolved}
                onClick={runBulkEnable}
              >
                {L("Enable")}
              </Button>
              <Button
                size="xs"
                variant="default"
                data-testid={`${name}-bulk-disable`}
                loading={bulkBusy}
                disabled={!scopeActionable || bulkBusy || selectAllBusy || unknownUnresolved}
                onClick={runBulkDisable}
              >
                {L("Disable")}
              </Button>
            </>
          )}
          {supportsBulkClone && writable && (
            <Button
              size="xs"
              variant="default"
              data-testid={`${name}-bulk-clone`}
              loading={bulkBusy}
              disabled={!scopeActionable || bulkBusy || selectAllBusy || unknownUnresolved}
              onClick={runBulkClone}
            >
              {L("Clone")}
            </Button>
          )}
          {supportsBulkDelete && writable && (
            <Button
              size="xs"
              variant="default"
              color="red"
              data-testid={`${name}-bulk-delete`}
              loading={bulkBusy}
              disabled={!scopeActionable || bulkBusy || selectAllBusy || unknownUnresolved}
              onClick={runBulkDelete}
            >
              {L("Delete")}
            </Button>
          )}
          {supportsBulkReport && (
            <Button
              size="xs"
              variant="default"
              data-testid={`${name}-bulk-report`}
              disabled={!scopeActionable || bulkBusy || selectAllBusy}
              onClick={runBulkReport}
            >
              {L("Report")}
            </Button>
          )}
          {supportsReplaceDomain && writable && (
            <>
              <input
                aria-label={L("Replace with domain")}
                className="tc-input w-full sm:w-[200px]"
                placeholder={L("new-domain.com")}
                data-testid={`${name}-bulk-replace-domain-input`}
                value={replaceDomain}
                disabled={bulkBusy || unknownUnresolved || replaceUnresolved !== null}
                onChange={(event) => {
                  setReplaceDomain(event.currentTarget.value);
                  setReplacePreview(null);
                }}
              />
              <Button
                size="xs"
                variant="default"
                data-testid={`${name}-bulk-replace-domain`}
                disabled={!replaceDomain.trim() || bulkBusy || unknownUnresolved || replaceUnresolved !== null}
                onClick={() => void runReplaceDomain()}
              >
                {L("Replace Domain")}
              </Button>
            </>
          )}
          {supportsGroup && writable && (
            <>
              <div data-testid={`${name}-bulk-assign-group`}>
                <StackedSelect
                  placeholder={L("Assign to group...")}
                  data={(groupsQ.data ?? []).map((row) => ({
                    value: String(row.name),
                    // #552：标注该组当前被哪些对象类型引用（per-type），帮助按类型选组。
                    label: groupOptionLabel(String(row.name), row["occupancy"] as GroupOccupancy | null, L),
                  }))}
                  value={bulkGroup}
                  disabled={!scopeActionable || bulkBusy || unknownUnresolved}
                  onChange={(value) => setBulkGroup(value ?? "")}
                  w={200}
                  size="xs"
                />
              </div>
              <Button
                size="xs"
                data-testid={`${name}-bulk-assign`}
                disabled={!bulkGroup || bulkBusy || !scopeActionable || unknownUnresolved}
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
            ? i18n.t("bulk.stopped", {
                defaultValue: "Bulk action stopped: {{error}}",
                error: bulkResult.error,
              })
            : bulkResult.action === "state"
              ? i18n.t("bulk.stateDone", {
                  defaultValue: "State updated on {{updated}} of {{total}}",
                  updated: bulkResult.updated,
                  total: bulkResult.updated + bulkResult.failed.length,
                })
              : bulkResult.action === "clone"
                ? i18n.t("bulk.clonedDone", {
                    defaultValue: "Cloned {{updated}} of {{total}}",
                    updated: bulkResult.updated,
                    total: bulkResult.updated + bulkResult.failed.length,
                  })
                : bulkResult.action === "delete"
                  ? i18n.t("bulk.deletedDone", {
                      defaultValue: "Deleted {{updated}} of {{total}}",
                      updated: bulkResult.updated,
                      total: bulkResult.updated + bulkResult.failed.length,
                    })
                  : i18n.t("bulk.assigned", {
                      defaultValue: "Assigned {{updated}} of {{total}}",
                      updated: bulkResult.updated,
                      total: bulkResult.updated + bulkResult.failed.length,
                    })}
          {bulkResult.failed.length > 0 && (
            <div data-testid={`${name}-bulk-failed-details`}>
              {L("Failed")}:{" "}
              {bulkResult.failed
                .map(
                  (failure) =>
                    `${failure.id} (${failure.reason}${
                      failure.references?.length
                        ? ` — used by ${failure.references
                            .map((r) => `Flow #${r.flowId} in Campaign #${r.campaignId}`)
                            .join("; ")}`
                        : ""
                    })`,
                )
                .join(", ")}
            </div>
          )}
          {(bulkResult?.unknown?.length ?? 0) > 0 && (
            <div data-testid={`${name}-bulk-unknown`}>
              <Text span size="sm">
                {L("Interrupted")}: {bulkResult.unknown?.length ?? 0} {L("results unknown")},{" "}
                {bulkResult.untried?.length ?? 0} {L("not attempted")}.{" "}
                {L("No automatic resend; reconcile before retrying")}.
              </Text>
            </div>
          )}
          {bulkResult.reconciled && (
            <div data-testid={`${name}-bulk-reconciled`}>
              <Text span size="sm">
                {L("Reconciled")}: {bulkResult.reconciled.alreadyApplied.length}{" "}
                {bulkResult.action === "assign"
                  ? L("already in group")
                  : bulkResult.action === "state"
                    ? L("already updated")
                    : L("already archived")}
                , {bulkResult.reconciled.pending.length} {L("still pending")}, {bulkResult.reconciled.missing.length}{" "}
                {L("missing")}.
              </Text>
            </div>
          )}
          {bulkResult.acknowledged && (
            <div data-testid={`${name}-bulk-acknowledged`}>
              <Text span size="sm">
                {L(
                  "Clone results cannot be verified automatically. The list was refreshed; review the copies before continuing.",
                )}
              </Text>
            </div>
          )}
        </Alert>
      )}
      {/* #538 C06：未对账 unknown 的持久提示——dismiss/清空/全选不抹掉对账证据与阻断。
             Reconcile 按钮只在这里宿主（data-testid 保持 />与负控/既有 e2e 对齐）。 */}
      {unresolved && (
        <Alert color="yellow" data-testid={`${name}-bulk-unknown-pending`}>
          <Group gap="sm" wrap="wrap">
            <Text span size="sm">
              {L("Interrupted")}: {unresolved.unknown.length} {L("results unknown")}
              {unresolved.untried.length > 0 ? `, ${unresolved.untried.length} ${L("not attempted")}` : ""}.{" "}
              {L("No automatic resend; reconcile before retrying")}.
            </Text>
            <Button
              size="xs"
              variant="default"
              data-testid={`${name}-bulk-reconcile`}
              disabled={bulkBusy}
              loading={bulkBusy}
              onClick={() => void reconcileUnknown()}
            >
              {unresolved.action === "clone" ? L("Refresh & acknowledge") : L("Reconcile & retry")}
            </Button>
          </Group>
        </Alert>
      )}
      {replacePreview && (
        <Alert color={replacePreview.skipped.length ? "yellow" : "green"} data-testid={`${name}-replace-domain-result`}>
          {entityTr("entityList.replacedSkipped", "Replaced {{applied}}; skipped {{skipped}}", {
            applied: replacePreview.applied,
            skipped: replacePreview.skipped.length,
          })}
        </Alert>
      )}
      {replaceProgress && (
        <Text size="xs" data-testid={`${name}-replace-domain-progress`}>
          {L("Replacing")} {replaceProgress.done} / {replaceProgress.total}…
        </Text>
      )}
      {replaceUnresolved && (
        <Alert color="yellow" data-testid={`${name}-replace-domain-unresolved`}>
          <Group gap="sm" wrap="wrap">
            <Text span size="sm">
              {L("Interrupted")}: {replaceUnresolved.ids.length} {L("results unknown")}.{" "}
              {L("No automatic resend; reconcile before retrying")}.
            </Text>
            <Button
              size="xs"
              variant="default"
              data-testid={`${name}-replace-domain-reconcile`}
              disabled={bulkBusy}
              loading={bulkBusy}
              onClick={() => void reconcileReplaceDomain()}
            >
              {L("Reconcile & retry")}
            </Button>
          </Group>
        </Alert>
      )}
      {exportError && (
        <Alert
          color={exportError.includes("failed") || exportError.includes("失败") ? "red" : "blue"}
          data-testid={`${name}-export-error`}
          withCloseButton
          onClose={() => setExportError(null)}
        >
          <span data-testid="export-note">{exportError}</span>
        </Alert>
      )}
      {cfError && (
        <Alert color="red" data-testid={`${name}-cf-error`} withCloseButton onClose={() => setCfError(null)}>
          {cfError}
        </Alert>
      )}
      {recheckError && (
        <Alert
          color="yellow"
          data-testid={`${name}-recheck-error`}
          withCloseButton
          onClose={() => setRecheckError(null)}
        >
          {recheckError}
        </Alert>
      )}
      {groupDeleteError && (
        <Alert
          color="red"
          data-testid={`${name}-delete-error`}
          withCloseButton
          onClose={() => setGroupDeleteError(null)}
        >
          {groupDeleteError}
        </Alert>
      )}

      {name === "domains" && writable && <CloudflareDomainsPanel />}

      {/* #753：批量 Delete 走 Mantine ConfirmDialog 二次确认。 */}
      {pendingConfirm && (
        <ConfirmDialog
          open
          title={pendingConfirm.title}
          message={pendingConfirm.message}
          tone={pendingConfirm.tone}
          confirmLabel={pendingConfirm.confirmLabel}
          onConfirm={() => {
            const { onConfirm } = pendingConfirm;
            setPendingConfirm(null);
            onConfirm();
          }}
          onCancel={() => setPendingConfirm(null)}
        />
      )}

      {name === "networks" && (
        <Text size="xs" c="dimmed" data-testid="network-metrics-note">
          {entityTr(
            "entityList.networkMetricsNote",
            "Metrics group offers by their current network. Moving an offer reassigns its historical totals. Offers includes archived offers.",
          )}
        </Text>
      )}

      {/* #1539：空态可行动指引放在表格外（表格 emptyState 内部按钮会被滚动视口拦截），
          有筛选时一键清空，有写权限时直达创建。 */}
      {listQ.isSuccess &&
        !listQ.isFetching &&
        !listQ.isPlaceholderData &&
        total === 0 &&
        (hasActiveCampaignListFilters(urlState) || writable) && (
          <Group gap="xs" wrap="wrap" data-testid={`${name}-empty-actions`}>
            {hasActiveCampaignListFilters(urlState) && (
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
        )}

      <div data-testid="entity-table" data-column-order-group onClickCapture={reorder.onClickCapture}>
        <DataTable
          className="tc-mantine-table"
          data-testid={`${name}-table`}
          records={rows}
          columns={columnsWithActions}
          idAccessor={(row) => String(row.id)}
          fetching={listQ.isFetching}
          height="calc(100dvh - 300px)"
          minHeight={420}
          scrollViewportRef={scrollViewportRef}
          tableRef={setTableRef}
          highlightOnHover
          withTableBorder
          pinFirstColumn={!narrow}
          pinLastColumn={narrow}
          selectionTrigger="cell"
          allRecordsSelectionCheckboxProps={{
            "aria-label": i18n.t("table.selectAllRows", { defaultValue: "Select all rows on this page" }),
          }}
          getRecordSelectionCheckboxProps={(_record, index) => ({
            "aria-label": i18n.t("table.selectRow", {
              index: String(index + 1),
              defaultValue: `Select row ${index + 1}`,
            }),
          })}
          selectedRecords={selectedRecords}
          onSelectedRecordsChange={(records) => {
            // #538：placeholder/防抖未决时行选不落（placeholder 行不产生选择）。
            if (!scopeActionable) return;
            const kept = selected.filter((id) => !pageIds.includes(id));
            setSelected([...new Set([...kept, ...records.map((row) => String(row.id))])]);
          }}
          emptyState={
            listQ.isLoading || listQ.isFetching || listQ.isError ? (
              <></>
            ) : (
              <div data-testid="entity-empty">
                <Text data-testid={`${name}-mantine-empty`} style={{ color: "var(--tc-text)" }}>
                  {L("No data")}
                </Text>
              </div>
            )
          }
          noRecordsText={listQ.isLoading || listQ.isFetching || listQ.isError ? "" : L("No data")}
        />
      </div>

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
          getControlProps={(control) =>
            control === "first"
              ? {
                  "aria-label": i18n.t("common.firstPage", { defaultValue: "First page" }),
                  ...createPrefetchHandlers(() => prefetchPage(0)),
                }
              : control === "last"
                ? {
                    "aria-label": i18n.t("common.lastPage", { defaultValue: "Last page" }),
                    ...createPrefetchHandlers(() => prefetchPage(Math.max(0, pages - 1))),
                  }
                : control === "previous"
                  ? {
                      "aria-label": i18n.t("common.previousPage", { defaultValue: "Previous page" }),
                      ...createPrefetchHandlers(() => prefetchPage(page - 1)),
                    }
                  : {
                      "aria-label": i18n.t("common.nextPage", { defaultValue: "Next page" }),
                      ...createPrefetchHandlers(() => prefetchPage(page + 1)),
                    }
          }
        />
        {total > 0 && (
          <Text size="xs" data-testid="page-total" style={{ color: "var(--tc-text-muted)" }}>
            {Math.min(page + 1, pages)} / {pages}
          </Text>
        )}
        {total > 0 && pages > 1 && (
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
                } else if (event.key === "Home") {
                  event.preventDefault();
                  goToPage(0);
                  setJumpValue("");
                } else if (event.key === "End") {
                  event.preventDefault();
                  goToPage(pages - 1);
                  setJumpValue("");
                }
              }}
            />
            <Button size="xs" variant="default" data-testid="page-jump-go" onClick={applyJump}>
              {L("Go")}
            </Button>
          </Group>
        )}
        <Button
          size="xs"
          variant="default"
          ml="auto"
          data-testid={`${name}-export`}
          loading={exportBusy}
          disabled={!offersReadable}
          onClick={() => void exportCsv()}
        >
          {L("Export")}
        </Button>
      </Group>

      <Group gap="md" wrap="wrap" data-testid={`${name}-totals`} aria-busy={statsQ.isLoading}>
        <Text size="xs" fw={700}>
          Σ
        </Text>
        {metricColumns.map((column) => (
          <Text size="xs" key={column.key}>
            <Text span>{L(column.label)}: </Text>
            {column.metric && totalsReady ? (totalsText(column.metric, totals) ?? "—") : "—"}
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
          onClick={clearSelection}
          data-testid={`${name}-mantine-clear-selection`}
        >
          {entityTr("entityList.clearSelection", "Clear selection")}
        </Button>
      </Group>
    </Stack>
  );
}
