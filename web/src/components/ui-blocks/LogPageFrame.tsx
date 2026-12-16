/**
 * @module web/src/components/ui-blocks/LogPageFrame
 * Issue #1641 Steps 3–5: composition of {@link LogToolbarHeader} and {@link DataViewGuard} for
 * ClickLog / ConversionLog. Keeps page wiring small while sharing the same view-state contract.
 */
import type { ReactNode } from "react";
import { DataViewGuard, LogToolbarHeader } from "./LogViewShell";

/** Props for {@link LogPageFrame}. */
export interface LogPageFrameProps<T extends { id: string | number }> {
  title: ReactNode;
  subtitle?: string;
  actions?: ReactNode;
  toolbarChildren?: ReactNode;
  toolbarClassName?: string;
  isLoading: boolean;
  error: unknown;
  items: ReadonlyArray<T>;
  selectedId?: string | number | null;
  onReconcileSelectedId?: (nextSelectedId: string | number | null) => void;
  filterSignature?: string;
  onResetPage?: () => void;
  errorTitle?: string;
  errorMessage?: string;
  retryLabel?: string;
  onRetry?: () => void;
  emptyTitle?: string;
  emptyMessage?: string;
  resetFiltersLabel?: string;
  onResetFilters?: () => void;
  errorTestId?: string;
  emptyTestId?: string;
  children: ReactNode;
}

/** Renders the shared log page header and view-state guard around page content. */
export function LogPageFrame<T extends { id: string | number }>({
  title,
  subtitle,
  actions,
  toolbarChildren,
  toolbarClassName,
  isLoading,
  error,
  items,
  selectedId,
  onReconcileSelectedId,
  filterSignature,
  onResetPage,
  errorTitle,
  errorMessage,
  retryLabel,
  onRetry,
  emptyTitle,
  emptyMessage,
  resetFiltersLabel,
  onResetFilters,
  errorTestId,
  emptyTestId,
  children,
}: LogPageFrameProps<T>) {
  return (
    <section className="min-w-0" data-testid="ui1641-log-page-frame">
      <LogToolbarHeader title={title} subtitle={subtitle} actions={actions} className={toolbarClassName}>
        {toolbarChildren}
      </LogToolbarHeader>
      <DataViewGuard
        isLoading={isLoading}
        error={error}
        items={items}
        selectedId={selectedId}
        onReconcileSelectedId={onReconcileSelectedId}
        filterSignature={filterSignature}
        onResetPage={onResetPage}
        errorTitle={errorTitle}
        errorMessage={errorMessage}
        retryLabel={retryLabel}
        onRetry={onRetry}
        emptyTitle={emptyTitle}
        emptyMessage={emptyMessage}
        resetFiltersLabel={resetFiltersLabel}
        onResetFilters={onResetFilters}
        errorTestId={errorTestId}
        emptyTestId={emptyTestId}
      >
        {children}
      </DataViewGuard>
    </section>
  );
}
