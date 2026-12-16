import React from 'react';
import { DataViewGuard, LogToolbarHeader } from './LogViewShell';

export interface LogPageFrameProps<T extends { id: string | number }> {
  title: string;
  subtitle?: string;
  createLabel?: string;
  onCreate?: () => void;
  columnPickerSlot?: React.ReactNode;
  extraActionsSlot?: React.ReactNode;
  isLoading: boolean;
  error: unknown;
  items: ReadonlyArray<T>;
  selectedId?: string | number | null;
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
 * Issue #1641 组合容器：将 LogToolbarHeader 与 DataViewGuard 封装为 ClickLog / ConversionLog
 * 可直接复用的统一页面框架，避免在各个日志页重复拼装工具栏与视图守卫逻辑。
 */
export function LogPageFrame<T extends { id: string | number }>({
  title,
  subtitle,
  createLabel,
  onCreate,
  columnPickerSlot,
  extraActionsSlot,
  isLoading,
  error,
  items,
  selectedId,
  onReconcileSelectedId,
  filterSignature,
  onResetPage,
  errorMessage,
  emptyMessage,
  onRetry,
  onResetFilters,
  children,
}: LogPageFrameProps<T>) {
  return (
    <section className="tc-log-page-frame" data-testid="ui1641-log-page-frame">
      <LogToolbarHeader
        title={title}
        subtitle={subtitle}
        createLabel={createLabel}
        onCreate={onCreate}
        columnPickerSlot={columnPickerSlot}
        extraActionsSlot={extraActionsSlot}
      />
      <DataViewGuard
        isLoading={isLoading}
        error={error}
        items={items}
        selectedId={selectedId}
        onReconcileSelectedId={onReconcileSelectedId}
        filterSignature={filterSignature}
        onResetPage={onResetPage}
        errorMessage={errorMessage}
        emptyMessage={emptyMessage}
        onRetry={onRetry}
        onResetFilters={onResetFilters}
      >
        {children}
      </DataViewGuard>
    </section>
  );
}
