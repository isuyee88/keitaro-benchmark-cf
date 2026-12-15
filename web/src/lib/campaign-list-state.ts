import { customRangeFromQueryValues } from "./calendar";
import { clampUrlPage } from "./pagination";
import { RANGES } from "./report";

/** Campaigns list URL state. URL pages are 0-based; DataTable renders 1-based pages. */
export interface CampaignListState {
  q: string;
  state: string;
  group: string;
  source: string;
  network: string;
  dns: string;
  page: number;
  size: number;
  sort: string;
  order: "asc" | "desc";
  range: string;
  since: string;
  until: string;
  /** #540：With clicks（Sources 专属；"1" = 仅统计窗口内 clicks > 0 的对象，与生命周期状态取交集）。 */
  clicks?: string;
  /** #537 / #677：按关联 Landing ID 过滤 Offers（由 Landings 列表 Offers 计数跳转写入）。 */
  landing?: string;
  /** #1148 C：`/flows` 列表「Favourite flows」过滤（"1" = 仅 ★ 收藏的 Flow；服务端 `?favourite=1`）。 */
  favourite?: string;
}

export const DEFAULT_CAMPAIGN_LIST_STATE: CampaignListState = {
  q: "",
  state: "",
  group: "",
  source: "",
  network: "",
  dns: "",
  page: 0,
  size: 25,
  sort: "created_at",
  order: "desc",
  range: "24h",
  since: "",
  until: "",
};

const MANAGED_KEYS = [
  "q",
  "state",
  "group",
  "source",
  "network",
  "dns",
  "clicks",
  "landing",
  "favourite",
  "page",
  "size",
  "sort",
  "order",
  "range",
  "since",
  "until",
];
const DEFAULT_SIZES = [25, 50, 100, 250, 500, 1000];

export interface CampaignListStateOptions {
  sorts?: ReadonlySet<string>;
  sizes?: readonly number[];
  states?: readonly string[];
  /** 缺省 size 时实际采用的页大小（Offers/Landings 等 ui 默认 250）；clamp 必须与真实请求 size 同源。 */
  defaultPageSize?: number;
}

export function parseCampaignListState(
  params: URLSearchParams,
  options: CampaignListStateOptions = {},
): CampaignListState {
  const sizes = options.sizes ?? DEFAULT_SIZES;
  const states = options.states ?? ["active", "inactive"];
  const rawSize = Number(params.get("size"));
  const rawPage = Number(params.get("page"));
  const rawState = params.get("state") ?? "";
  const rawRange = params.get("range") ?? "24h";
  const rawSort = params.get("sort") ?? DEFAULT_CAMPAIGN_LIST_STATE.sort;
  const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
  // size 先定（受选项白名单约束，缺省取调用方实际默认），再按预算 clamp page，保证 offset = page * size ≤ 100000。
  const size = sizes.includes(rawSize) ? rawSize : (options.defaultPageSize ?? DEFAULT_CAMPAIGN_LIST_STATE.size);

  return {
    q: (params.get("q") ?? "").slice(0, 100),
    state: states.includes(rawState) ? rawState : "",
    group: (params.get("group") ?? "").slice(0, 200),
    source: (params.get("source") ?? "").slice(0, 128),
    network: (params.get("network") ?? "").slice(0, 128),
    dns: (params.get("dns") ?? "").slice(0, 64),
    page: Number.isInteger(rawPage) && rawPage >= 0 ? clampUrlPage(rawPage, size) : 0,
    size,
    sort: options.sorts ? (options.sorts.has(rawSort) ? rawSort : DEFAULT_CAMPAIGN_LIST_STATE.sort) : rawSort,
    order: (params.get("order") ?? "").toLowerCase() === "asc" ? "asc" : "desc",
    range: RANGES.some((entry) => entry.key === rawRange) ? rawRange : DEFAULT_CAMPAIGN_LIST_STATE.range,
    since: custom ? (params.get("since") ?? "") : "",
    until: custom ? (params.get("until") ?? "") : "",
    clicks: params.get("clicks") === "1" ? "1" : undefined,
    landing: (params.get("landing") ?? "").trim().slice(0, 128) || undefined,
    favourite: params.get("favourite") === "1" ? "1" : undefined,
  };
}

/** Keep unrelated params; write only values that diverge from defaults. */
export function writeCampaignListState(
  current: URLSearchParams,
  state: CampaignListState,
  options: { defaultSize?: number } = {},
): URLSearchParams {
  const next = new URLSearchParams(current);
  const defaultSize = options.defaultSize ?? DEFAULT_CAMPAIGN_LIST_STATE.size;
  for (const key of MANAGED_KEYS) next.delete(key);

  if (state.q) next.set("q", state.q);
  if (state.state) next.set("state", state.state);
  if (state.group) next.set("group", state.group);
  if (state.source) next.set("source", state.source);
  if (state.network) next.set("network", state.network);
  if (state.dns) next.set("dns", state.dns);
  if (state.clicks === "1") next.set("clicks", "1");
  if (state.landing) next.set("landing", state.landing);
  if (state.favourite === "1") next.set("favourite", "1");
  if (state.page > 0) next.set("page", String(state.page));
  if (state.size !== defaultSize) next.set("size", String(state.size));
  if (state.sort !== DEFAULT_CAMPAIGN_LIST_STATE.sort) next.set("sort", state.sort);
  if (state.order !== DEFAULT_CAMPAIGN_LIST_STATE.order) next.set("order", state.order);

  if (state.since && state.until) {
    next.set("since", state.since);
    next.set("until", state.until);
  } else if (state.range !== DEFAULT_CAMPAIGN_LIST_STATE.range) {
    next.set("range", state.range);
  }

  return next;
}

/** DataTable page (1-based) from the URL page (0-based). */
export function toRowPage(page: number): number {
  return Math.max(1, Math.trunc(page) + 1);
}

/** URL page (0-based) from a DataTable page (1-based). */
export function fromRowPage(rowPage: number): number {
  return Math.max(0, Math.trunc(rowPage) - 1);
}

/** #1539：是否有用户可见的筛选条件（排序/分页/页大小/时间范围不算筛选）。 */
export function hasActiveCampaignListFilters(state: CampaignListState): boolean {
  return Boolean(
    state.q ||
    state.state ||
    state.group ||
    state.source ||
    state.network ||
    state.dns ||
    state.clicks ||
    state.landing ||
    state.favourite,
  );
}

/** #1539：清空全部筛选（保留排序、页大小与时间范围），并回到第一页，供空态「Clear filters」使用。 */
export function clearCampaignListFilters(state: CampaignListState): CampaignListState {
  return {
    ...state,
    q: "",
    state: "",
    group: "",
    source: "",
    network: "",
    dns: "",
    clicks: undefined,
    landing: undefined,
    favourite: undefined,
    page: 0,
  };
}
