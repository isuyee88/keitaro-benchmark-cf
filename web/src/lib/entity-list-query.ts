import { DEFAULT_CAMPAIGN_LIST_STATE } from "./campaign-list-state";
import { ENTITY_UI } from "./entity-ui";
import type { EntityName } from "./entities";
import type { EntityListKeyParams } from "./query-keys";

/**
 * 悬停预取可复现的实体列表首屏默认参数：空筛选、created_at desc、第 0 页。
 * 页面在同一默认 URL + localStorage 列可见性下构造出完全相同的键。
 */
export function defaultEntityListQueryParams(
  name: EntityName,
  options: { identity?: string; flowsColumnVisible?: boolean } = {},
): EntityListKeyParams {
  const ui = ENTITY_UI[name];
  return {
    search: undefined,
    state: undefined,
    group: undefined,
    source: undefined,
    network: undefined,
    landing: undefined,
    clicks: undefined,
    favourite: undefined,
    sort: DEFAULT_CAMPAIGN_LIST_STATE.sort,
    order: DEFAULT_CAMPAIGN_LIST_STATE.order,
    sinceIso: undefined,
    untilIso: undefined,
    page: 0,
    pageSize: ui.defaultPageSize ?? DEFAULT_CAMPAIGN_LIST_STATE.size,
    ...(name === "campaigns" ? { flowCounts: Boolean(options.flowsColumnVisible) } : {}),
    ...(options.identity ? { identity: options.identity } : {}),
  };
}
