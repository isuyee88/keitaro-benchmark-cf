// CampaignsMantine.tsx —— Mantine 9 + Mantine DataTable 迁移竖切（新路由，不动旧 /campaigns）。
// 目标：验证服务端分页（首/末页/页码/页大小）、吸顶表头、冻结名称列、列宽拖拽、
// 名称全文 + 复制链接/报表/复制三动作；通过后再切主路由并迁移其余表格。
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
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
  Paper,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { DataTable, type DataTableColumn, type DataTableSortStatus } from "mantine-datatable";

import "./MantineEntityList.css";

import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import { useHelp } from "../components/HelpPanel";
import { Icon } from "../components/icons";
import DragHandle from "../components/DragHandle";
import { useColumnReorder } from "../lib/use-column-reorder";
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
import { ENTITY_UI, type ListColumn } from "../lib/entity-ui";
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
import { fromRowPage, parseCampaignListState, writeCampaignListState } from "../lib/campaign-list-state";
// #539：分页控件共享页数学（服务器 offset 预算 / 跳页解析）。
import { maxOffsetPage, parseJumpPage, totalPages } from "../lib/pagination";
import {
  RANGES,
  fetchDimensionReport,
  fetchNetworkReport,
  fetchLandingProgression,
  presetRange,
  type Dim,
  type ReportRow,
} from "../lib/report";

const PAGE_SIZE_OPTIONS = [25, 50, 100, 250, 500, 1000];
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
        <Tooltip label={copyError ?? (active ? (copied ? "已复制" : "复制链接") : "对象未激活，无法签发链接")}>
          <ActionIcon
            size={narrow ? "md" : "sm"}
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
            size={narrow ? "md" : "sm"}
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
      {allowDuplicate && (
        <Tooltip label={duplicateBusy ? "复制中…" : `复制 ${entityLabel}`}>
          <ActionIcon
            size={narrow ? "md" : "sm"}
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
  const [init] = useState(() =>
    parseCampaignListState(params, {
      sorts: sortableKeys,
      sizes: PAGE_SIZE_OPTIONS,
      states: stateOptions,
      // #539：缺省 size 与真实请求同源（Offers/Landings 默认 250），URL page 预算 clamp 不得按 25 放行越界 offset。
      defaultPageSize: ui.defaultPageSize ?? 25,
    }),
  );
  const [search, setSearch] = useState(init.q);
  const deferredSearch = useDeferredValue(search);
  const [state, setState] = useState<string | null>(init.state || null);
  const [group, setGroup] = useState<string | null>(init.group || null);
  const [source, setSource] = useState<string | null>(init.source || null);
  const [network, setNetwork] = useState<string | null>(init.network || null);
  const [landing, setLanding] = useState<string | null>(name === "offers" ? init.landing || null : null);
  const [page, setPage] = useState(init.page);
  // #540：With clicks（Sources 专属）——URL clicks=1 恢复；与生命周期状态取交集。
  const [withClicks, setWithClicks] = useState(() => init.clicks === "1");
  // #1148 C：/flows「Favourite flows」过滤——URL favourite=1 恢复（刷新/深链保持），
  // 服务端 ?favourite=1 与 Campaign 编辑器 Flows 面板同一语义。
  const [favouriteOnly, setFavouriteOnly] = useState(() => init.favourite === "1");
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
    pageNavRef.current = Date.now();
    if (mark && next !== page) pendingNavRef.current = true;
    setPage(next);
  };
  const [jumpValue, setJumpValue] = useState("");
  // #539：parser 已按实际默认页大小定 size，此处直接取同源值。
  const [pageSize, setPageSize] = useState(init.size);
  const [sort, setSort] = useState(init.sort);
  const [order, setOrder] = useState<"asc" | "desc">(init.order);
  const [dateValue, setDateValue] = useState<DateRangeValue>(() => {
    const custom = customRangeFromQueryValues(init.since, init.until);
    return custom ? { kind: "custom", range: custom } : { kind: "preset", key: presetRange(init.range) ?? "24h" };
  });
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
  const columnsButtonRef = useRef<HTMLButtonElement>(null);
  const columnsPanelRef = useRef<HTMLDivElement>(null);
  const [columnsPosition, setColumnsPosition] = useState({ top: 0, left: 0, maxHeight: 0 });
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selectAllBusy, setSelectAllBusy] = useState(false);
  // #538/#753：批量 Delete 走 Mantine ConfirmDialog 二次确认（禁用 window.confirm），
  // 内容走 i18n；danger 色调并说明归档语义。空对象 = 无待确认动作。
  // Assign / Replace Domain / Report 按 brief「保留」维持 window.confirm。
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

  useEffect(() => {
    const custom = dateValue.kind === "custom" ? customRangeToQueryValues(dateValue.range) : { since: "", until: "" };
    const next = writeCampaignListState(
      params,
      {
        q: search,
        state: state ?? "",
        group: group ?? "",
        source: source ?? "",
        network: network ?? "",
        landing: landing ?? "",
        dns: "",
        clicks: withClicks ? "1" : "",
        favourite: favouriteOnly ? "1" : "",
        page,
        size: pageSize,
        sort,
        order,
        range: ui.range ? (dateValue.kind === "preset" ? dateValue.key : init.range) : "24h",
        since: ui.range ? custom.since : "",
        until: ui.range ? custom.until : "",
      },
      { defaultSize: ui.defaultPageSize ?? 25 },
    );
    // #539：序列化相等才 replace（与 Legacy 同步守卫同语义）——router setter 总触发导航，
    // 无条件 setParams 会产生多余导航；page=0 规范化等收敛即止。
    if (next.toString() === params.toString()) return;
    setParams(next, { replace: true });
  }, [
    search,
    state,
    group,
    source,
    network,
    landing,
    withClicks,
    favouriteOnly,
    page,
    pageSize,
    sort,
    order,
    dateValue,
    init.range,
    ui.range,
    ui.defaultPageSize,
    params,
    setParams,
  ]);

  const listFilters = useMemo(
    () => ({
      search: deferredSearch.trim() || undefined,
      state: state || undefined,
      group: group || undefined,
      source: source || undefined,
      network: network || undefined,
      landing: landing || undefined,
      // #540：Sources With clicks——服务端在统计窗口内过滤 clicks > 0（URL clicks=1 可复现）。
      clicks: withClicks || undefined,
      // #1148 C：Flows 收藏过滤——服务端只返回 ★ 收藏的 Flow（URL favourite=1 可复现）。
      favourite: favouriteOnly || undefined,
    }),
    [deferredSearch, state, group, source, network, landing, withClicks, favouriteOnly],
  );
  const sortOptions = useMemo(
    () => ({
      sort,
      order,
      // #540：With clicks 需要统计窗口判定，任何时候开启都携带 since/until（不限于指标排序）。
      sinceIso: scopedTotals && (METRIC_SORT_COLUMNS.has(sort) || withClicks) ? since : undefined,
      untilIso: scopedTotals && (METRIC_SORT_COLUMNS.has(sort) || withClicks) ? until : undefined,
    }),
    [sort, order, scopedTotals, since, until, withClicks],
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
    staleTime: 30_000,
    retry: false,
  });
  // #465：Landings 额外读 progression AE 的落地页 LP 指标（LP clicks / LP CTR），并入 stats 供列渲染。
  // 读取非阻塞：progression 不可用/超时降级为空表，不阻塞列表主指标。
  const landingLpQ = useQuery({
    queryKey: ["entity-landing-lp", since, until],
    queryFn: () => (name === "landings" ? fetchLandingProgression(since, until) : new Map<string, never>()),
    enabled: name === "landings" && hasMetrics,
    staleTime: 30_000,
    retry: false,
  });
  const stats = useMemo(() => {
    const map = new Map<string, ReportRow>();
    for (const row of statsQ.data ?? []) map.set(row.name, row);
    // #465：只增强已在列表中的 landing 的 LP 指标；不凭空造行（phantom 行会污染列表渲染）。
    if (name === "landings" && landingLpQ.data) {
      for (const [landingId, lp] of landingLpQ.data) {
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
  }, [statsQ.data, landingLpQ.data, name]);

  const totals = useMemo(
    // #540：With clicks 时 Σ 只统计窗口内 clicks > 0 的匹配对象（与服务端列表谓词同源 AE 数据）。
    () => (statsQ.data ?? []).filter((row) => !withClicks || Number(row.clicks ?? 0) > 0),
    [statsQ.data, withClicks],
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

  // #539：size/filter/sort 作用域重置：不作伪翻页（不标记），目标页由全新 key 挂载自然取数。
  const resetPage = () => goToPage(0, false);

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
        setPage(last);
      });
    }
  }, [listQ.isSuccess, listQ.isPlaceholderData, listQ.dataUpdatedAt, page, total, pageSize]);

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
    placeColumnsPanel();
    columnsPanelRef.current?.focus();
    const reposition = () => placeColumnsPanel();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (columnsPanelRef.current?.contains(target) || columnsButtonRef.current?.contains(target)) return;
      setColumnsOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setColumnsOpen(false);
        columnsButtonRef.current?.focus();
      }
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [columnsOpen]);

  const clearSelection = () => {
    // #538：清空即新代次——旧 in-flight 全选/分组的 success/error/finally 不得再回填。
    selectionEpoch.bump();
    setSelected([]);
    setBulkResult(null);
    setBulkGroup("");
  };

  // #718 I6：筛选/排序变化同样是一次"范围已变"，并入 selectionEpoch 这同一套代次保护
  // （而非再维护一个独立计数器）；listFilters/sortOptions 已用 useMemo 稳定身份，
  // 只在真实值变化时才 bump，不会每次渲染误触发。
  useEffect(() => {
    selectionEpoch.bump();
  }, [name, listFilters, sortOptions, selectionEpoch]);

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
        setUnresolved({ unknown: outcome.unknown, target: targetGroup, failed });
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
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) continue;
          throw error;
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
        const appliedIds: string[] = [];
        try {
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
          if (putFailed.length === 0) setReplaceDomain("");
        } catch (error) {
          setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
        } finally {
          setBulkBusy(false);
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

  // #538：通用批量动作执行器——分片写入（200/片，未知中断三分）→ 失败保留/成功缓存刷新。
  // Delete 的二次确认由打开的 ConfirmDialog 承担（#753）；状态/复制类直接调用端点。
  // 与批量 Assign 共用 runBulkGroupAssignment（确认成功/结果未知/尚未尝试三分 + 代次/会话校验）。
  const executeBulkAction = async ({
    action,
    endpoint,
    payload,
  }: {
    action: "state" | "clone" | "delete";
    endpoint: string;
    payload: (chunk: string[]) => Record<string, unknown>;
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
    });
  };
  const runBulkDisable = () => {
    // #538：offers/landings/sources 的停用值为 paused；campaigns 为 inactive。
    const off = name === "campaigns" ? "inactive" : "paused";
    void executeBulkAction({
      action: "state",
      endpoint: `/api/admin/${name}/bulk-state`,
      payload: (chunk) => ({ ids: chunk, state: off }),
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
      const rangeKey = dateValue.kind === "preset" ? dateValue.key : init.range;
      assertListSession();
      downloadRowsCsvAndRecord(
        `${name}-${rangeKey}.csv`,
        all,
        (rows) =>
          [
            head,
            ...rows.map((row) => visibleColumns.map((column) => csvCell(entityCellText(column, row))).join(",")),
          ].join("\r\n"),
        { onNotice: notify },
      );
    } catch (error) {
      notify(`Export failed: ${(error as Error).message}. No file was downloaded.`);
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
    if (column.metric)
      return statsQ.isLoading || statsQ.error ? "—" : metricText(column.metric, stats.get(String(row.id)));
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
        setRecheckError((error as Error).message || "domain check failed");
      }
    } finally {
      recheckInFlight.current.delete(id);
      setRecheckBusyIds((ids) => ids.filter((busy) => busy !== id));
    }
  };

  // #552：Groups 行删除——二次确认走 Mantine ConfirmDialog（禁用 window.confirm）。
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
      setGroupDeleteError((error as Error).message || "delete failed");
    } finally {
      setGroupDeleteBusyId(null);
    }
  };

  const exportRow = (row: EntityRow) => {
    try {
      assertOfferReadSession();
      assertCampaignReadSession();
    } catch (error) {
      setExportError((error as Error).message);
      return;
    }
    const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
    assertListSession(); // 生成文件/记录导出历史前再校验原会话
    downloadRowsCsvAndRecord(
      `${name}-${row.id}.csv`,
      [row],
      (rows) =>
        [head, ...rows.map((r) => visibleColumns.map((column) => csvCell(entityCellText(column, r))).join(","))].join(
          "\r\n",
        ),
      { onNotice: setExportError },
    );
  };

  // #1148 E2：表头 tooltip 优先展示 column.hint（列口径说明）；无 hint 才回退 label + drag to reorder。
  const columns: DataTableColumn<EntityRow>[] = visibleColumns.map((column, index) => ({
    accessor: column.key,
    title: (
      <span
        data-testid={`${name}-col-header-${column.key}`}
        data-col-key={column.key}
        title={column.hint ? L(column.hint) : `${L(column.label)} — drag to reorder`}
        {...reorder.headerProps(column.key)}
        className={`tc-col-drag ${reorder.over === column.key ? "tc-col-drag-over" : ""}`}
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
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={i18n.t("ui.column.resizeWithWidth", {
              label: L(column.label),
              width: String(columnWidth(column.key)),
              defaultValue: `调整列宽 ${L(column.label)}，当前 ${columnWidth(column.key)} 像素，←/→ 每次 ±16`,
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
    sortable: sortableKeys.has(column.key),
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
        const text = statsQ.isLoading || statsQ.error ? "—" : metricText(column.metric, stats.get(String(row.id)));
        if (column.metric === "revenue" || column.metric === "profit" || column.metric === "roi") {
          const value = stats.get(String(row.id))?.[column.metric];
          // #676：正 profit/roi 走 tc-prof（绿字+喷涂底+左缘），负值 tc-neg，revenue 沿用 tc-pos/tc-neg。
          const tone = metricTone(column.metric, value);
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
  const actionsWidth = name === "domains" && writable ? 96 : name === "groups" && writable ? 68 : 44;
  const columnsWithActions: DataTableColumn<EntityRow>[] = [
    ...columns,
    ...groupsCountColumn,
    {
      accessor: "__actions",
      title: "",
      width: narrow ? Math.max(actionsWidth, 64) : actionsWidth,
      resizable: false,
      render: (row) => (
        <Group gap={2} wrap="nowrap">
          {name === "domains" && writable && (
            <ActionIcon
              size={narrow ? "md" : "sm"}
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
              aria-label={`删除 ${row.id}`}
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

        <Group gap="xs" align="center" wrap="nowrap" ml="auto">
          {ui.range && (
            <div className="relative">
              <Button
                size="xs"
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
          <div className="relative">
            <span
              data-testid="column-picker"
              onClick={() => {
                const next = !columnsOpen;
                setColumnsOpen(next);
                if (next) placeColumnsPanel();
              }}
            >
              <Tooltip label={L("Columns")}>
                <ActionIcon
                  ref={columnsButtonRef}
                  variant="default"
                  size={30}
                  aria-label={L("Columns")}
                  data-testid={`${name}-columns`}
                  aria-expanded={columnsOpen}
                  aria-haspopup="dialog"
                >
                  <Icon name="columns" width={15} height={15} />
                </ActionIcon>
              </Tooltip>
            </span>
            {columnsOpen && (
              <div data-testid="column-picker-panel">
                <Paper
                  ref={columnsPanelRef}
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
                    if (event.key === "Escape") {
                      setColumnsOpen(false);
                      columnsButtonRef.current?.focus();
                    }
                  }}
                >
                  <Stack
                    gap={4}
                    data-testid="column-order-list"
                    data-column-order-group
                    onClickCapture={pickerReorder.onClickCapture}
                  >
                    {orderedPickerColumns.map((column) => {
                      const position = visibleKeys.indexOf(column.key);
                      return (
                        <Group
                          key={column.key}
                          gap={4}
                          wrap="nowrap"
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
                                aria-label={i18n.t("ui.column.reorder", {
                                  label: L(column.label),
                                  defaultValue: `调整列序 ${L(column.label)}`,
                                })}
                                title="Drag to reorder; Alt+↑ / Alt+↓"
                                data-testid={`${name}-column-grip-${column.key}`}
                                {...pickerReorder.handleProps(column.key)}
                              >
                                <DragHandle />
                              </ActionIcon>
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
        </Group>
      </Group>

      <Group gap="xs" align="center" wrap="wrap">
        <div data-testid={`${name}-search`}>
          <TextInput
            size="xs"
            aria-label={L("Search")}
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
        {/* #1148 C：Flows「Favourite flows」过滤——与 ★ 列同源（服务端 ?favourite=1），URL 可复现/可刷新。 */}
        {name === "flows" && (
          <div data-testid={`${name}-filter-favourite`}>
            <FlowFavouriteFilter
              value={favouriteOnly}
              onChange={(next) => {
                setFavouriteOnly(next);
                clearSelection();
                resetPage();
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
                  size="xs"
                  aria-label={L(filter.label)}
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
        {/* #540：With clicks（Sources）——独立于生命周期状态的统计条件，可与状态取交集。 */}
        {name === "sources" && (
          <div data-testid={`${name}-filter-clicks`}>
            <Checkbox
              size="xs"
              label={L("With clicks")}
              checked={withClicks}
              onChange={(event) => {
                setWithClicks(event.currentTarget.checked);
                clearSelection();
                resetPage();
              }}
            />
          </div>
        )}
      </Group>

      {listQ.isLoading && (
        <Text size="sm" data-testid={`${name}-loading`}>
          {L("Loading…")}
        </Text>
      )}
      <QueryErrorNotice scope="list" error={listQ.error} fetching={listQ.isFetching} onRetry={() => listQ.refetch()} />
      {duplicateError && (
        <Alert color="red" title="Duplicate failed" withCloseButton onClose={() => setDuplicateError(null)}>
          {duplicateError}
        </Alert>
      )}
      {/* #544：CSV 导入预览 / 结果（dry-run 后确认；失败逐行原因）。 */}
      {importError && (
        <Alert color="red" title="Import failed" withCloseButton onClose={() => setImportError(null)}>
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
          {supportsGroup && writable && (
            <>
              <div data-testid={`${name}-bulk-assign-group`}>
                <Select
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
                {L("Reconciled")}: {bulkResult.reconciled.alreadyApplied.length} {L("already in group")},{" "}
                {bulkResult.reconciled.pending.length} {L("still pending")}, {bulkResult.reconciled.missing.length}{" "}
                {L("missing")}.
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
              {L("Interrupted")}: {unresolved.unknown.length} {L("results unknown")}.{" "}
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
              {L("Reconcile & retry")}
            </Button>
          </Group>
        </Alert>
      )}
      {replacePreview && (
        <Alert color={replacePreview.skipped.length ? "yellow" : "green"} data-testid={`${name}-replace-domain-result`}>
          Replaced {replacePreview.applied}; skipped {replacePreview.skipped.length}
        </Alert>
      )}
      {exportError && (
        <Alert
          color={exportError.includes("failed") ? "red" : "blue"}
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

      {/* #753：批量 Delete 走 Mantine ConfirmDialog 二次确认（禁用 window.confirm）。 */}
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
          Metrics group offers by their current network. Moving an offer reassigns its historical totals. Offers
          includes archived offers.
        </Text>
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
          highlightOnHover
          withTableBorder
          pinFirstColumn={!narrow}
          sortStatus={sortStatus}
          onSortStatusChange={(status) => {
            setSort(String(status.columnAccessor));
            setOrder(status.direction);
            clearSelection();
            resetPage();
          }}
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
            <Select
              size="xs"
              aria-label={L("Rows")}
              data={PAGE_SIZE_OPTIONS.map(String)}
              value={String(pageSize)}
              onChange={(value) => {
                if (!value) return;
                setPageSize(Number(value));
                clearSelection();
                resetPage();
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
          total={Math.max(1, pages)}
          value={Math.min(page + 1, Math.max(1, pages))}
          onChange={(value) => goToPage(fromRowPage(value))}
          withEdges
          withControls
          getControlProps={(control) =>
            control === "first"
              ? { "aria-label": "First page", ...createPrefetchHandlers(() => prefetchPage(0)) }
              : control === "last"
                ? { "aria-label": "Last page", ...createPrefetchHandlers(() => prefetchPage(Math.max(0, pages - 1))) }
                : control === "previous"
                  ? { "aria-label": "Previous page", ...createPrefetchHandlers(() => prefetchPage(page - 1)) }
                  : { "aria-label": "Next page", ...createPrefetchHandlers(() => prefetchPage(page + 1)) }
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
          Clear selection
        </Button>
      </Group>
    </Stack>
  );
}
