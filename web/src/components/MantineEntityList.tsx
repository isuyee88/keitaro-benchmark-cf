// CampaignsMantine.tsx —— Mantine 9 + Mantine DataTable 迁移竖切（新路由，不动旧 /campaigns）。
// 目标：验证服务端分页（首/末页/页码/页大小）、吸顶表头、冻结名称列、列宽拖拽、
// 名称全文 + 复制链接/报表/复制三动作；通过后再切主路由并迁移其余表格。
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import QueryErrorNotice from "./QueryErrorNotice";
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

import "mantine-datatable/styles.layer.css";
import "./MantineEntityList.css";

import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import { useHelp } from "../components/HelpPanel";
import { Icon } from "../components/icons";
import DragHandle from "../components/DragHandle";
import { apiFetch, ApiError } from "../lib/api";
import { csvCell } from "../lib/csv";
import TcMantineProvider from "./TcMantineProvider";
import {
  loadMantineColumnState,
  nextStateAfterMove,
  nextVisibleAfterToggle,
  saveMantineColumnState,
  type MantineColumnState,
} from "../lib/mantine-column-state";
import { ENTITY_UI, type ListColumn } from "../lib/entity-ui";
import { entityConfig, type EntityName } from "../lib/entities";
import { flowCountByCampaign } from "../lib/flow-membership";
import { refreshEntityCache } from "../lib/entity-cache";
import { entityHelpTopic } from "../lib/help";
import { metricText, totalsText } from "../lib/entity-metrics";
import { L } from "../lib/ui-label";
import i18n from "../lib/i18n";
import { offerCapacityText } from "../lib/offer-capacity";
import { canRead, canWrite, sessionIdentity, useMe } from "../lib/use-me";
import { beginCsvExport, downloadRowsCsvAndRecord } from "../lib/exports";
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
// #539：分页控件共享页数学（服务器 offset 预算 / 跳页解析）。
import { maxOffsetPage, parseJumpPage, totalPages } from "../lib/pagination";
import { RANGES, fetchDimensionReport, fetchNetworkReport, presetRange, type Dim, type ReportRow } from "../lib/report";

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
]);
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
}: {
  row: EntityRow;
  onDuplicate: (row: EntityRow) => void;
  duplicateBusy: boolean;
  allowDuplicate: boolean;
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
      {allowDuplicate && (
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
      )}
    </Group>
  );
}

export default function MantineEntityList({ name }: { name: EntityName }) {
  useLocation();
  return <MantineEntityListBody key={name === "offers" ? sessionIdentity() : "entity"} name={name} />;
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
  // #614-C21：Offer 列表仅在当前会话已验证可读时读/渲染；身份键隔离列表缓存（同文档切换不被旧账号快照污染）。
  const offersReadable = name !== "offers" || (meLoaded && canRead(sessionMe, "offers"));
  const offersIdentity = name === "offers" ? sessionIdentity() : undefined;
  const assertOfferReadSession = () => {
    if (name === "offers" && (!offersReadable || offersIdentity !== sessionIdentity()))
      throw new Error("offers read permission required");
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
  const fallbackVisible = defaultVisibleKeys(name);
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
  const [page, setPage] = useState(init.page);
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
  const [initialColumnState] = useState(() =>
    loadMantineColumnState(
      localStorage,
      columnStorageKey(name),
      ui.columns.map((column) => column.key),
      fallbackVisible,
    ),
  );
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
  // #617：域名手动复检——按 id 稳定 in-flight 防重（同 id 重复 0，异 id 允许并行）；409 明确提示重试。
  const [recheckBusyIds, setRecheckBusyIds] = useState<string[]>([]);
  const recheckInFlight = useRef<Set<string>>(new Set());
  const [recheckError, setRecheckError] = useState<string | null>(null);
  const [replaceDomain, setReplaceDomain] = useState("");
  const [replacePreview, setReplacePreview] = useState<{
    applied: number;
    skipped: Array<{ id: string; reason: string }>;
  } | null>(null);
  const supportsReplaceDomain = name === "offers";
  const supportsGroup = config.fields.some((field) => field.key === "group_name");

  // Persist visibility/order immediately; width drags also converge through this effect.
  useEffect(() => {
    saveMantineColumnState(localStorage, columnStorageKey(name), { order: columnOrder, visible: visibleKeys, widths });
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
        dns: "",
        page,
        size: pageSize,
        sort,
        order,
        range: ui.range ? (dateValue.kind === "preset" ? dateValue.key : init.range) : "",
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
    }),
    [deferredSearch, state, group, source, network],
  );
  const sortOptions = useMemo(
    () => ({
      sort,
      order,
      sinceIso: scopedTotals && METRIC_SORT_COLUMNS.has(sort) ? since : undefined,
      untilIso: scopedTotals && METRIC_SORT_COLUMNS.has(sort) ? until : undefined,
    }),
    [sort, order, scopedTotals, since, until],
  );
  // #539：queryKey 经 useMemo 以原子依赖稳定（query 与精准失效复用同一 key，避免对象身份抖动导致 effect 无休止重跑）。
  const listQueryKey = useMemo(
    () =>
      [
        "entities",
        name,
        "mantine",
        {
          search: listFilters.search,
          state: listFilters.state,
          group: listFilters.group,
          source: listFilters.source,
          network: listFilters.network,
          sort,
          order,
          sinceIso: sortOptions.sinceIso,
          untilIso: sortOptions.untilIso,
          page,
          pageSize,
          ...(offersIdentity ? { identity: offersIdentity } : {}),
        },
      ] as const,
    [
      name,
      listFilters.search,
      listFilters.state,
      listFilters.group,
      listFilters.source,
      listFilters.network,
      sort,
      order,
      sortOptions.sinceIso,
      sortOptions.untilIso,
      page,
      pageSize,
      offersIdentity,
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
        ...sortOptions,
        signal,
      });
    },
    placeholderData: (previousData, previousQuery) =>
      name !== "offers" ||
      (previousQuery?.queryKey[3] as { identity?: string } | undefined)?.identity === offersIdentity
        ? previousData
        : undefined,
    retry: false,
  });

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
  const flowsQ = useQuery({
    queryKey: ["mantine-flows"],
    queryFn: () => listAllEntities("flows", {}, { maxRows: 10_000 }),
    enabled: name === "campaigns",
    staleTime: 60_000,
    retry: false,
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
    queryKey: ["entity-stats", name, ui.dim, since, until, entityFilter, ...(offersIdentity ? [offersIdentity] : [])],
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
  const stats = useMemo(() => {
    const map = new Map<string, ReportRow>();
    for (const row of statsQ.data ?? []) map.set(row.name, row);
    return map;
  }, [statsQ.data]);

  const totals = statsQ.data ?? [];
  const totalsReady = statsQ.isSuccess;

  const sourceNames = useMemo(
    () => new Map((sourcesQ.data ?? []).map((row) => [String(row.id), String(row.name ?? row.id)])),
    [sourcesQ.data],
  );
  // 归属以服务端派生的 campaign_ids（campaign_flows 关联）为准；镜像列只命名其中一个 Campaign。
  const flowCount = useMemo(() => flowCountByCampaign(flowsQ.data ?? []), [flowsQ.data]);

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
    const reposition = () => placeColumnsPanel();
    window.addEventListener("resize", reposition);
    return () => window.removeEventListener("resize", reposition);
  }, [columnsOpen]);

  const selectionGenRef = useRef(0);
  const clearSelection = () => {
    selectionGenRef.current += 1;
    setSelected([]);
    setBulkResult(null);
    setBulkGroup("");
  };

  useEffect(() => {
    selectionGenRef.current += 1;
  }, [name, listFilters, sortOptions]);

  const pageIds = rows.map((row) => String(row.id));

  const toggleColumn = (key: string, checked: boolean) => {
    setVisibleKeys((current) => nextVisibleAfterToggle(columnOrder, current, key, checked));
  };

  const resetColumns = () => {
    setColumnOrder(ui.columns.map((column) => column.key));
    setVisibleKeys(fallbackVisible);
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
    const gen = selectionGenRef.current;
    setSelectAllBusy(true);
    setBulkResult(null);
    try {
      const ids: string[] = [];
      for (let offset = 0; offset < Math.min(total, EXPORT_MAX_ROWS); offset += EXPORT_PAGE_SIZE) {
        assertOfferReadSession();
        const data = await listEntitiesPage(name, {
          limit: EXPORT_PAGE_SIZE,
          offset,
          ...listFilters,
          ...sortOptions,
        });
        if (gen !== selectionGenRef.current) return;
        ids.push(...data.rows.map((row) => String(row.id)));
        if (data.rows.length === 0) break;
      }
      if (gen !== selectionGenRef.current) return;
      assertOfferReadSession();
      setSelected([...new Set(ids)]);
    } catch (error) {
      if (gen !== selectionGenRef.current) return;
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
        assertOfferWriteSession();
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
    if (succeeded.length && (name !== "offers" || offersIdentity === sessionIdentity()))
      await refreshEntityCache(qc, name, succeeded);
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
          assertOfferWriteSession();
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
      if (succeeded.length && offersIdentity === sessionIdentity()) void refreshEntityCache(qc, name, succeeded);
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
          ...sortOptions,
        },
        { maxRows: EXPORT_MAX_ROWS, beforePage: assertOfferReadSession },
      );
      assertOfferReadSession();
      const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
      const rangeKey = dateValue.kind === "preset" ? dateValue.key : init.range;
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
    // #620：关联计数查询失败（`${key}_status=unavailable`）≠ 真实 0——纯文本/CSV 口径给“—”而非误导 0。
    if (row[`${column.key}_status`] === "unavailable") return "—";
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
        setRecheckError(L("检查期间域名被修改，请重试"));
      } else {
        setRecheckError((error as Error).message || "domain check failed");
      }
    } finally {
      recheckInFlight.current.delete(id);
      setRecheckBusyIds((ids) => ids.filter((busy) => busy !== id));
    }
  };

  const exportRow = (row: EntityRow) => {
    try {
      assertOfferReadSession();
    } catch (error) {
      setExportError((error as Error).message);
      return;
    }
    const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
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
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={`调整列宽 ${L(column.label)}`}
            aria-valuemin={60}
            aria-valuemax={600}
            aria-valuenow={columnWidth(column.key)}
            className="tc-col-resize"
            data-testid={`${name}-col-resize-${column.key}`}
            onPointerDown={(event) => startResize(column.key, event)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              const delta = event.key === "ArrowRight" ? 16 : -16;
              const next = Math.round(Math.min(600, Math.max(60, columnWidth(column.key) + delta)));
              setWidths((current) => ({ ...current, [column.key]: next }));
            }}
          />
        )}
      </span>
    ),
    width: columnWidth(column.key),
    textAlign: column.align === "right" ? "right" : undefined,
    cellsClassName: column.align === "right" || column.kind === "id" ? "tabular-nums" : undefined,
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
              allowDuplicate={writable}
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
        case "offer_count":
        case "campaigns_count":
          // #620：失败≠真实 0——用可区分文案而非“—”/0，title 说明可经刷新（既有重试）恢复。
          if (row[`${column.key}_status`] === "unavailable") {
            return (
              <span data-testid={`${name}-count-unavailable-${row.id}`} title={L("关联计数暂不可用")}>
                {L("关联计数暂不可用")}
              </span>
            );
          }
          return entityCellText(column, row);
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
  const columnsWithActions: DataTableColumn<EntityRow>[] = [
    ...columns,
    {
      accessor: "__actions",
      title: "",
      width: 56,
      resizable: false,
      render: (row) => (
        <Group gap={2} wrap="nowrap">
          {name === "domains" && writable && (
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
          {name === "domains" && writable && (
            <ActionIcon
              size="sm"
              variant="subtle"
              color="gray"
              aria-label={`${L("重新检查")} ${row.id}`}
              data-testid={`row-recheck-${row.id}`}
              loading={recheckBusyIds.includes(String(row.id))}
              disabled={recheckBusyIds.includes(String(row.id)) || row.status === "archived"}
              onClick={() => void recheckDomain(row)}
            >
              <Icon name="refresh" width={15} height={15} />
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
    <TcMantineProvider>
      <Stack gap="sm" className="tc-mantine-page" data-testid={`object-list-${name}`}>
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={2}>{L(config.title)}</Title>
          </div>
        </Group>

        <Group gap="xs" align="flex-end" wrap="wrap">
          {writable && (
            <span data-testid="object-create">
              <Button component={Link} to={`${config.path}/new`} color="dark" data-testid={`${name}-create`}>
                {L(ui.createLabel)}
              </Button>
            </span>
          )}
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
            disabled={!offersReadable}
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
        <QueryErrorNotice
          scope="list"
          error={listQ.error}
          fetching={listQ.isFetching}
          onRetry={() => listQ.refetch()}
        />
        {name === "campaigns" && (
          <QueryErrorNotice
            scope="flows"
            error={flowsQ.error}
            fetching={flowsQ.isFetching}
            onRetry={() => flowsQ.refetch()}
          />
        )}
        {duplicateError && (
          <Alert color="red" title="Duplicate failed" withCloseButton onClose={() => setDuplicateError(null)}>
            {duplicateError}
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
          <Alert
            color={replacePreview.skipped.length ? "yellow" : "green"}
            data-testid={`${name}-replace-domain-result`}
          >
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

        <Group justify="space-between" align="center" wrap="wrap" gap="sm" data-testid={`${name}-pagination`}>
          <Text size="xs" data-testid="page-range">
            {total === 0
              ? ""
              : `${Math.min(total, page * pageSize + 1)} - ${Math.min(total, (page + 1) * pageSize)} ${L("of")} ${total}`}
          </Text>
          <Pagination
            total={Math.max(1, pages)}
            value={Math.min(page + 1, Math.max(1, pages))}
            onChange={(value) => goToPage(fromRowPage(value))}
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
          {total > 0 && (
            <Text size="xs" data-testid="page-total" style={{ color: "var(--tc-muted)" }}>
              {Math.min(page + 1, pages)} / {pages}
            </Text>
          )}
          {total > 0 && pages > 1 && (
            <Group gap="xs" wrap="nowrap" data-testid="page-jump">
              <Text size="xs" style={{ color: "var(--tc-muted)" }}>
                {L("Go to page")}
              </Text>
              <NumberInput
                aria-label={L("跳页")}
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
            onClick={() => setSelected([])}
            data-testid={`${name}-mantine-clear-selection`}
          >
            Clear selection
          </Button>
        </Group>
      </Stack>
    </TcMantineProvider>
  );
}
