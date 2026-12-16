import React, { useMemo, useState } from 'react';
import {
  reconcileSelectedRecordId,
  resolveDataViewStateKind,
  shouldResetPageOnFilterChange,
  type DataViewStateKind,
} from './interactionSync';
import { UI_1641_BASELINE_CONTRACT } from './index';

export interface LogToolbarContractProps {
  title: string;
  subtitle?: string;
  createLabel?: string;
  onCreate?: () => void;
  columnPickerSlot?: React.ReactNode;
  extraActionsSlot?: React.ReactNode;
}

/**
 * Issue #1641 Step 3 & Style Contract：统一日志/报表页头与工具栏的对齐基准。
 * - 工具栏操作与自定义列控件对齐基准统一为 end（右侧对齐、不因页面而忽左忽右）。
 * - 创建按钮尺寸统一收敛至 UI_1641_BASELINE_CONTRACT.createButtonSize。
 */
export function LogToolbarHeader({
  title,
  subtitle,
  createLabel,
  onCreate,
  columnPickerSlot,
  extraActionsSlot,
}: LogToolbarContractProps) {
  return (
    <div
      className="tc-log-toolbar-header"
      data-testid="ui1641-log-toolbar-header"
      data-toolbar-align={UI_1641_BASELINE_CONTRACT.toolbarAlign}
    >
      <div className="tc-log-toolbar-header__titles">
        <h2 className="tc-log-toolbar-header__title">{title}</h2>
        {subtitle ? <p className="tc-log-toolbar-header__subtitle">{subtitle}</p> : null}
      </div>
      <div className="tc-log-toolbar-header__actions" data-testid="ui1641-toolbar-actions">
        {extraActionsSlot}
        {columnPickerSlot}
        {createLabel && onCreate ? (
          <button
            type="button"
            className="tc-btn tc-btn--primary"
            data-size={UI_1641_BASELINE_CONTRACT.createButtonSize}
            data-testid="ui1641-create-action"
            onClick={onCreate}
          >
            {createLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface DataViewGuardProps<T extends { id: string | number }> {
  isLoading: boolean;
  error: unknown;
  items: ReadonlyArray<T>;
  selectedId: string | number | null | undefined;
  onReconcileSelectedId?: (nextSelectedId: string | number | null) => void;
  filterSignature?: string;
  onResetPage?: () => void;
  errorMessage?: string;
  emptyMessage?: string;
  onRetry?: () => void;
  onResetFilters?: () => void;
  children: React.ReactNode;
}

/**
 * Issue #1641 Step 3–5 视图状态与浮层详情守卫：
 * 1. 明确区分 loading / error / empty / ready，防止把请求/链路异常误判为“筛选无数据”。
 * 2. 筛选签名变化时触发页码重置；列表变化时同步校验当前打开的详情记录 ID。
 */
export function DataViewGuard<T extends { id: string | number }>({
  isLoading,
  error,
  items,
  selectedId,
  onReconcileSelectedId,
  filterSignature,
  onResetPage,
  errorMessage = '数据加载或链路请求失败，请稍后重试。',
  emptyMessage = '当前筛选条件下暂无匹配记录。',
  onRetry,
  onResetFilters,
  children,
}: DataViewGuardProps<T>) {
  const [trackedFilterSignature, setTrackedFilterSignature] = useState<string | undefined>(
    filterSignature,
  );

  React.useEffect(() => {
    if (typeof filterSignature !== 'string') return;
    if (trackedFilterSignature === undefined) {
      setTrackedFilterSignature(filterSignature);
      return;
    }
    if (shouldResetPageOnFilterChange(trackedFilterSignature, filterSignature)) {
      setTrackedFilterSignature(filterSignature);
      onResetPage?.();
    }
  }, [filterSignature, trackedFilterSignature, onResetPage]);

  const reconciledSelectedId = useMemo(
    () => reconcileSelectedRecordId(selectedId, items),
    [selectedId, items],
  );

  React.useEffect(() => {
    if (!onReconcileSelectedId) return;
    if (reconciledSelectedId !== (selectedId ?? null)) {
      onReconcileSelectedId(reconciledSelectedId);
    }
  }, [selectedId, reconciledSelectedId, onReconcileSelectedId]);

  const stateKind: DataViewStateKind = resolveDataViewStateKind({
    isLoading,
    error,
    itemCount: items.length,
  });

  if (stateKind === 'error') {
    return (
      <div className="tc-state-banner tc-state-banner--error" data-testid="ui1641-view-error">
        <span>{errorMessage}</span>
        {onRetry ? (
          <button type="button" className="tc-btn tc-btn--secondary" onClick={onRetry}>
            重试
          </button>
        ) : null}
      </div>
    );
  }

  if (!isLoading && stateKind === 'empty') {
    return (
      <div className="tc-state-banner tc-state-banner--empty" data-testid="ui1641-view-empty">
        <span>{emptyMessage}</span>
        {onResetFilters ? (
          <button type="button" className="tc-btn tc-btn--ghost" onClick={onResetFilters}>
            重置筛选
          </button>
        ) : null}
      </div>
    );
  }

  return <>{children}</>;
}
