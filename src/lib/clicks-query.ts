import type { FilterRule } from "../../shared/table-filters";
import { edgeCache, readThroughEdgeJson } from "../infra/cache";
import type { Env } from "../types";
import { clickAeDataset } from "./ae-dataset";
import { clickDetailQuery, mapClickRows, type ClickDetailRow, type ClickSortKey } from "./clicks";
import { rowEntityLabels } from "./entity-labels";
import { loadEntityLabelsCached } from "./entity-labels-cache";
import { closedClicksCacheTtlSeconds } from "./env-tuning";
import { queryReport } from "./report";
import { resolveClickNetworkFilters } from "./table-filters";

const CLOSED_HOUR_BUFFER_MS = 70 * 60_000;

export function isClosedClickPage(before?: string, until?: string): boolean {
  const cutoff = Date.now() - CLOSED_HOUR_BUFFER_MS;
  const b = before ? Date.parse(before) : NaN;
  const u = until ? Date.parse(until) : NaN;
  return (Number.isFinite(b) && b <= cutoff) || (Number.isFinite(u) && u <= cutoff);
}

export interface ClicksPageQuery {
  since: string;
  until?: string;
  before?: string;
  beforeId?: string;
  campaignId?: string;
  offerId?: string;
  country?: string;
  subId?: string;
  idSearch?: string;
  filters?: FilterRule[];
  limit: number;
  sortCol?: ClickSortKey;
  sortDir?: "asc" | "desc";
  offset?: number;
  cacheKeySuffix?: string;
}

export interface ClicksPageResult {
  ok: true;
  since: string;
  limit: number;
  rows: Array<ClickDetailRow & { labels: ReturnType<typeof rowEntityLabels> }>;
  has_more: boolean;
  next_before: string | null;
  next_before_id: string | null;
}

function buildClicksCacheKey(dataset: string, params: ClicksPageQuery): string {
  const suffix =
    params.cacheKeySuffix ?? JSON.stringify([params.since, params.until ?? "", params.campaignId ?? "", params.limit]);
  return `clicks-page:${dataset}:${suffix}`;
}

/** Query paginated AE click details with closed-window edge caching and entity labels. */
export async function loadClicksPage(env: Env, params: ClicksPageQuery): Promise<ClicksPageResult> {
  const filters = params.filters ?? [];
  const sortActive = Boolean(params.sortCol);
  const networkFilters = await resolveClickNetworkFilters(env.DB, filters);
  const dataset = clickAeDataset(env.ENVIRONMENT);
  const runAe = () =>
    queryReport<Record<string, unknown>>(
      env.ANALYTICS_SQL,
      clickDetailQuery({
        dataset,
        sinceISO: params.since,
        // sort 模式走 OFFSET 分页，before 游标只对固定 ts 排序有效，忽略之。
        beforeISO: sortActive ? undefined : params.before,
        beforeId: sortActive ? undefined : params.beforeId,
        campaignId: params.campaignId,
        offerId: params.offerId,
        country: params.country,
        subId: params.subId,
        idSearch: params.idSearch,
        filters,
        networkFilters,
        limit: params.limit,
        sortCol: params.sortCol,
        sortDir: params.sortDir,
        offset: sortActive ? params.offset : undefined,
        untilISO: params.until,
      }),
    );
  const closed = isClosedClickPage(sortActive ? undefined : params.before, params.until);
  const rows = closed
    ? await readThroughEdgeJson(
        edgeCache(),
        buildClicksCacheKey(dataset, params),
        closedClicksCacheTtlSeconds(env),
        runAe,
      )
    : await runAe();
  const hasMore = rows.length > params.limit;
  const page = mapClickRows(hasMore ? rows.slice(0, params.limit) : rows);
  const tail = !sortActive && hasMore ? page[page.length - 1] : undefined;
  const labels = await loadEntityLabelsCached(env, {
    campaigns: page.map((row) => row.campaignId),
    offers: page.map((row) => row.offerId),
    flows: page.map((row) => row.flowId ?? ""),
    landings: page.map((row) => row.landingId ?? ""),
    sources: page.map((row) => row.sourceId ?? ""),
  });
  return {
    ok: true,
    since: params.since,
    limit: params.limit,
    rows: page.map((row) => ({ ...row, labels: rowEntityLabels(labels, row) })),
    has_more: hasMore,
    next_before: tail?.ts ?? null,
    next_before_id: tail?.clickId ?? null,
  };
}
