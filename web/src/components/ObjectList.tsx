// ObjectList.tsx —— M6.3 对象线统一列表模板。
// 对齐参考：两行工具条（Create/Groups/Search/help + 过滤/刷新/齿轮）、
// 复选框 + ID + Name 表格、底部 prev/next/页大小/区间 + Export 分裂按钮。
import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";

import ColumnPicker from "./ColumnPicker";
import DragHandle from "./DragHandle";
import { Icon } from "./icons";
import Pagination from "./Pagination";
import { csvCell } from "../lib/csv";
import { downloadCsvAndRecord } from "../lib/exports";
import { entityConfig, listEntities, listEntitiesPage, type EntityName, type EntityRow } from "../lib/entities";
import { defaultVisibleColumns, ENTITY_UI, type ListColumn, type MetricKey } from "../lib/entity-ui";
import {
  fetchDimensionReport,
  fmtInt,
  fmtMoney,
  fmtPct,
  RANGES,
  rangeHours,
  sinceFromHours,
  type Dim,
  type ReportRow,
} from "../lib/report";
import { useDisplayCurrency } from "../lib/display-currency";

const COLUMN_STORAGE_PREFIX = "entity.columns.";
const PAGE_SIZE_OPTIONS = [25, 100, 250];
/** #24：与服务端白名单一致——审计列 + 实体可写列才可排序。 */
const AUDIT_SORT_COLUMNS = ["id", "created_at", "updated_at"];
const EXPORT_PAGE_SIZE = 200;
const EXPORT_MAX_ROWS = 5000;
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

function loadVisible(name: EntityName): string[] {
  try {
    const raw = localStorage.getItem(storageKey(name));
    if (!raw) return defaultVisibleColumns(name);
    const parsed = JSON.parse(raw);
    const all = defaultVisibleColumns(name);
    if (!Array.isArray(parsed)) return all;
    const valid = parsed.filter((k): k is string => all.includes(k));
    return valid.length > 0 ? valid : all;
  } catch {
    return defaultVisibleColumns(name);
  }
}

function saveVisible(name: EntityName, cols: string[]) {
  try {
    localStorage.setItem(storageKey(name), JSON.stringify(cols));
  } catch {
    /* 隐私模式/配额满：不阻断表格 */
  }
}

/** #25：URL 状态（刷新可复现）。非法值一律回退默认，不抛错。 */
interface ListUrlState {
  q: string;
  stateFilter: string;
  page: number;
  size: number;
  sort: string;
  order: "asc" | "desc";
}

function parseUrlState(
  sp: URLSearchParams,
  sortable: Set<string>,
  stateOptions: string[],
  defaultSize: number
): ListUrlState {
  const rawSize = Number(sp.get("size"));
  const rawPage = Number(sp.get("page"));
  const sort = sp.get("sort") ?? "created_at";
  const state = sp.get("state") ?? "";
  return {
    q: (sp.get("q") ?? "").slice(0, 100),
    stateFilter: stateOptions.includes(state) ? state : "",
    page: Number.isInteger(rawPage) && rawPage >= 0 ? rawPage : 0,
    size: PAGE_SIZE_OPTIONS.includes(rawSize) ? rawSize : defaultSize,
    sort: sortable.has(sort) ? sort : "created_at",
    order: (sp.get("order") ?? "").toLowerCase() === "asc" ? "asc" : "desc",
  };
}

function metricText(metric: MetricKey | undefined, stats: ReportRow | undefined): string {
  if (!stats) return "0";
  switch (metric) {
    case "clicks":
    case "uniques":
      return fmtInt(stats.clicks);
    case "conversions":
      return fmtInt(stats.conversions);
    case "cost":
      return fmtMoney(stats.cost);
    case "revenue":
      return fmtMoney(stats.revenue);
    case "profit":
      return fmtMoney(stats.profit);
    case "cr":
      return fmtPct(stats.cr);
    case "roi":
      return fmtPct(stats.roi);
    case "epc":
      return fmtMoney(stats.epc);
    default:
      return "—";
  }
}

export default function ObjectList({ name }: { name: EntityName }) {
  useDisplayCurrency();
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const sortableKeys = useMemo(
    () => new Set([...AUDIT_SORT_COLUMNS, ...config.fields.map((f) => f.key)]),
    [config]
  );
  const stateOptions = useMemo(() => ui.filters.find((f) => f.key === "state")?.options ?? [], [ui]);
  // 只在挂载时读 URL：后续输入由本地 state 驱动，避免受控输入被路由回写打断。
  const initial = useRef<ListUrlState | null>(null);
  if (initial.current === null) {
    initial.current = parseUrlState(params, sortableKeys, stateOptions, ui.range ? 250 : 25);
  }
  const init = initial.current;

  const [search, setSearch] = useState(init.q);
  const [stateFilter, setStateFilter] = useState(init.stateFilter);
  const [range, setRange] = useState("24h");
  const [page, setPage] = useState(init.page);
  const [pageSize, setPageSize] = useState(init.size);
  const [selected, setSelected] = useState<string[]>([]);
  const [visible, setVisible] = useState<string[]>(() => loadVisible(name));
  const [sort, setSort] = useState(init.sort);
  const [order, setOrder] = useState<"asc" | "desc">(init.order);
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    setPage(0);
    setSelected([]);
  }, [search, stateFilter, pageSize, sort, order, name]);

  // 筛选/分页/排序写回 URL（replace，不污染 history）；与当前 URL 相同则跳过，避免循环。
  useEffect(() => {
    const next = new URLSearchParams();
    if (search.trim()) next.set("q", search.trim());
    if (stateFilter) next.set("state", stateFilter);
    if (page > 0) next.set("page", String(page));
    if (pageSize !== (ui.range ? 250 : 25)) next.set("size", String(pageSize));
    if (sort !== "created_at") next.set("sort", sort);
    if (order !== "desc") next.set("order", order);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [search, stateFilter, page, pageSize, sort, order, params, setParams, ui.range]);

  const q = useQuery({
    queryKey: ["entities", name, page, pageSize, search.trim(), stateFilter, sort, order],
    queryFn: () =>
      listEntitiesPage(name, {
        limit: pageSize,
        offset: page * pageSize,
        search: search.trim() || undefined,
        state: stateFilter || undefined,
        sort,
        order,
      }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const since = useMemo(() => sinceFromHours(rangeHours(range)), [range]);
  const statsQ = useQuery({
    queryKey: ["entity-stats", name, ui.dim, since],
    queryFn: () => fetchDimensionReport(ui.dim!, since, { metrics: true }),
    enabled: !!ui.dim,
    retry: false,
  });
  const stats = useMemo(() => {
    const m = new Map<string, ReportRow>();
    for (const r of statsQ.data ?? []) m.set(r.name, r);
    return m;
  }, [statsQ.data]);

  // Campaign 列表的 Flows 列来自 flows 表（参考为每 campaign 的 flow 数）。
  const flowsQ = useQuery({
    queryKey: ["entities", "flows"],
    queryFn: () => listEntities("flows", 200),
    enabled: name === "campaigns",
    retry: false,
  });
  const flowCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of flowsQ.data ?? []) {
      const cid = String(f.campaign_id ?? "");
      if (cid) m.set(cid, (m.get(cid) ?? 0) + 1);
    }
    return m;
  }, [flowsQ.data]);

  const rows = q.data?.rows ?? [];
  const total = q.data?.total ?? 0;

  const from = total === 0 ? 0 : page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  const pageIds = rows.map((r) => r.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));

  const visibleColumns = ui.columns.filter((c) => visible.includes(c.key));

  const cellText = (col: ListColumn, row: EntityRow): string => {
    switch (col.kind) {
      case "id":
        return String(row.id);
      case "name":
        return String(name === "domains" ? (row.hostname ?? "") : (row.name ?? ""));
      case "count":
        return String(flowCount.get(String(row.id)) ?? 0);
      default:
        break;
    }
    if (col.metric) return metricText(col.metric, stats.get(String(row.id)));
    switch (col.key) {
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
      case "rejected":
        return "—";
      case "status":
        return row.status == null ? "—" : String(row.status);
      case "is_default":
        return Number(row.is_default) === 1 ? "Yes" : "No";
      case "campaign_id":
      case "offer_id":
      case "landing_id":
        return row[col.key] == null ? "—" : String(row[col.key]);
      default:
        return row[col.key] == null ? "—" : String(row[col.key]);
    }
  };

  const exportCsv = async () => {
    // #24：导出当前过滤条件下的全部行（服务端分页后逐页取），上限 EXPORT_MAX_ROWS。
    let all = rows;
    if (total > rows.length) {
      const collected: EntityRow[] = [];
      try {
        for (let offset = 0; offset < Math.min(total, EXPORT_MAX_ROWS); offset += EXPORT_PAGE_SIZE) {
          const data = await listEntitiesPage(name, {
            limit: EXPORT_PAGE_SIZE,
            offset,
            search: search.trim() || undefined,
            state: stateFilter || undefined,
            sort,
            order,
          });
          collected.push(...data.rows);
          if (data.rows.length === 0) break;
        }
        all = collected;
      } catch {
        /* 导出取数失败：退回当前页，不阻断下载 */
        all = rows;
      }
    }
    const head = visibleColumns.map((c) => csvCell(c.label)).join(",");
    const body = all.map((r) => visibleColumns.map((c) => csvCell(cellText(c, r))).join(","));
    const csv = [head, ...body].join("\r\n");
    downloadCsvAndRecord(`${name}-${range}.csv`, csv);
  };

  const toggleSort = (key: string) => {
    if (!sortableKeys.has(key)) return;
    if (sort === key) setOrder((o) => (o === "asc" ? "desc" : "asc"));
    else {
      setSort(key);
      setOrder("asc");
    }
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

  const toggleSelected = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["entities", name] });
    if (ui.dim) void qc.invalidateQueries({ queryKey: ["entity-stats", name, ui.dim] });
    if (name === "campaigns") void qc.invalidateQueries({ queryKey: ["entities", "flows"] });
  };

  return (
    <section className="entity-page" data-testid={`object-list-${name}`}>
      <h1 className="sr-only">{config.title}</h1>

      <div className="flex flex-wrap items-center gap-2">
        <Link to={`${config.path}/new`} className="tc-btn tc-btn-primary min-w-[72.6px]" data-testid="object-create">
          {ui.createLabel}
        </Link>
        {ui.groups && (
          <button type="button" className="tc-btn" disabled title="Groups not captured yet (F7)">
            Groups
          </button>
        )}
        <input
          aria-label="搜索"
          className="tc-input w-[208px]"
          placeholder={ui.searchPlaceholder}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <a className="tc-link ml-2 inline-flex items-center gap-1" href="#" onClick={(e) => e.preventDefault()}>
          <Icon name="external" width={14} height={14} />
          {ui.help}
        </a>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {ui.filters.map((f) => {
          const enabled = !!f.enabled;
          return (
            <select
              key={f.key}
              aria-label={f.label}
              className={`tc-select ${
                f.key === "group" || f.key === "source" ? "w-[276px]" : f.key === "network" ? "w-[286px]" : "w-[170px]"
              }`}
              value={f.key === "state" ? stateFilter : ""}
              disabled={!enabled}
              title={enabled ? undefined : "Not captured yet (F7)"}
              onChange={(e) => setStateFilter(e.target.value)}
            >
              <option value="">{f.label}</option>
              {(f.options ?? []).map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          );
        })}
        {ui.range && (
          <select
            aria-label="时间范围"
            className="tc-select w-[170px]"
            value={range}
            onChange={(e) => setRange(e.target.value)}
          >
            {RANGES.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
        )}
        <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={refresh}>
          <Icon name="refresh" width={18} height={18} className="text-[#9E9E9E]" />
        </button>
        <ColumnPicker
          columns={ui.columns.map((c) => ({ key: c.key, label: c.label }))}
          visible={visible}
          onToggle={(key) =>
            setVisible((cur) => {
              const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
              saveVisible(name, next);
              return next;
            })
          }
          onReset={() => {
            const next = defaultVisibleColumns(name);
            saveVisible(name, next);
            setVisible(next);
          }}
          label="列设置"
        />
      </div>

      {q.isLoading && <p className="mt-3 text-sm text-[#6D7174]">Loading…</p>}
      {q.error && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          Load failed: {(q.error as Error).message}
        </p>
      )}
      {statsQ.error && (
        <p role="alert" className="mt-2 text-sm text-amber-700">
          Metrics failed: {(statsQ.error as Error).message}
        </p>
      )}

      {name === "networks" && (
        <p className="mt-2 text-xs text-[#6D7174]" data-testid="network-metrics-note">
          Click and conversion metrics are not collected for affiliate networks yet.
        </p>
      )}

      {/* relative：把表内绝对定位元素（如 sr-only）约束在滚动容器内，
          否则其静态位置会把 documentElement.scrollWidth 撑出视口（#25 视觉基线回归）。 */}
      {!q.error && (
        <div className="relative mt-3 overflow-x-auto border-y border-[#E0E0E0]">
          <table className="tc-table" data-testid="entity-table">
            <thead>
              <tr>
                <th className="w-[36px]">
                  <input
                    type="checkbox"
                    aria-label="全选本页"
                    checked={allOnPage}
                    onChange={() =>
                      setSelected((cur) =>
                        allOnPage ? cur.filter((id) => !pageIds.includes(id)) : [...new Set([...cur, ...pageIds])]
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
                      aria-sort={active ? (order === "asc" ? "ascending" : "descending") : undefined}
                      className={c.align === "right" ? "text-right" : ""}
                    >
                      <span className={`inline-flex items-center gap-2 ${c.align === "right" ? "justify-end" : ""}`}>
                        {sortable ? (
                          <button
                            type="button"
                            className="tc-th-sort"
                            data-sort-key={c.key}
                            onClick={() => toggleSort(c.key)}
                          >
                            {c.label}
                          </button>
                        ) : (
                          <span>{c.label}</span>
                        )}
                        <DragHandle />
                      </span>
                    </th>
                  );
                })}
                <th className="w-[68px]">
                  <span className="sr-only">Actions</span>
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
                        <Link className="tc-link" to={`${config.path}/${row.id}`}>
                          {cellText(c, row)}
                        </Link>
                      ) : (
                        cellText(c, row)
                      )}
                    </td>
                  ))}
                  <td>
                    {/* #25：行级报表 / 行级 Export；无 AE 维度的对象报表入口禁用并说明原因。 */}
                    <span className="inline-flex items-center gap-1">
                      {reportHref(row) ? (
                        <Link
                          className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[#F5F5F5]"
                          to={reportHref(row)!}
                          aria-label={`报表 ${row.id}`}
                          data-testid={`row-report-${row.id}`}
                        >
                          <Icon name="reports" width={15} height={15} className="text-[#6D7174]" />
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded text-[#BDBDBD]"
                          aria-label={`报表 ${row.id}`}
                          title="该对象没有报表维度"
                          disabled
                        >
                          <Icon name="reports" width={15} height={15} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="tc-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[#F5F5F5]"
                        aria-label={`导出 ${row.id}`}
                        data-testid={`row-export-${row.id}`}
                        onClick={() => exportRow(row)}
                      >
                        <Icon name="download" width={15} height={15} className="text-[#6D7174]" />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
              {!q.isLoading && rows.length === 0 && (
                <tr>
                  <td
                    colSpan={visibleColumns.length + 2}
                    className="py-8 text-center text-sm text-[#9E9E9E]"
                    data-testid="entity-empty"
                  >
                    No data
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <Pagination
        pageSize={pageSize}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        onPageSize={setPageSize}
        from={from}
        to={to}
        total={total}
        hasPrev={page > 0}
        hasNext={to < total}
        onPrev={() => setPage((p) => Math.max(0, p - 1))}
        onNext={() => setPage((p) => p + 1)}
        onExport={() => {
          void exportCsv();
        }}
        exportDisabled={total === 0}
      />
    </section>
  );
}
