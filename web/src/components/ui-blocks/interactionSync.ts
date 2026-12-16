/**
 * Issue #1641 Step 3–5 交互同步与状态区分工具：
 * 1. 筛选条件变更时重置分页页码/游标，防止停留在旧页导致误判为空结果。
 * 2. 列表结果更新后校验当前打开的详情记录是否仍在结果集中，避免详情与列表错位。
 * 3. 明确区分请求/链路失败（error）与筛选无数据（empty），防止将故障误判为空流量。
 */

export type DataViewStateKind = 'loading' | 'error' | 'empty' | 'ready';

export function resolveDataViewStateKind(params: {
  isLoading: boolean;
  error: unknown;
  itemCount: number;
}): DataViewStateKind {
  if (params.isLoading) return 'loading';
  if (params.error) return 'error';
  if (params.itemCount <= 0) return 'empty';
  return 'ready';
}

export function shouldResetPageOnFilterChange(
  prevFilterKey: string,
  nextFilterKey: string,
): boolean {
  return prevFilterKey !== nextFilterKey;
}

export function reconcileSelectedRecordId<T extends { id: string | number }>(
  selectedId: string | number | null | undefined,
  items: ReadonlyArray<T>,
): string | number | null {
  if (selectedId === null || selectedId === undefined) return null;
  const exists = items.some((item) => item.id === selectedId);
  return exists ? selectedId : null;
}
