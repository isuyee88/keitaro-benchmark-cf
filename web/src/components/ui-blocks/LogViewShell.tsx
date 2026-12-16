/**
 * @module web/src/components/ui-blocks/LogViewShell
 * Issue #1641 Steps 3–5: Mantine-based toolbar header and data-view guard for log/report pages.
 *
 * `LogToolbarHeader` keeps the page title contract (`h1.page-title`) and right-aligned actions;
 * `DataViewGuard` separates request/link errors from empty filter results, resets pagination on
 * filter-signature changes and reconciles an open detail record with the visible result set.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Text, Title } from "@mantine/core";
import { EmptyOrErrorState } from "./EmptyOrErrorState";
import { UI_1641_BASELINE_CONTRACT } from "./index";
import { reconcileSelectedRecordId, resolveDataViewStateKind, shouldResetPageOnFilterChange } from "./interactionSync";

/** Props for {@link LogToolbarHeader}. */
export interface LogToolbarHeaderProps {
  title: ReactNode;
  subtitle?: string;
  /** Right-aligned actions (refresh, column picker, exports). */
  actions?: ReactNode;
  /** Inline controls between title and actions (filters, search, quick filters). */
  children?: ReactNode;
  className?: string;
  testId?: string;
}

/**
 * Renders the shared header row. Actions align to the end of the row per
 * `UI_1641_BASELINE_CONTRACT.toolbarAlign`; the title stays an `h1.page-title` for e2e/a11y.
 */
export function LogToolbarHeader({ title, subtitle, actions, children, className, testId }: LogToolbarHeaderProps) {
  return (
    <header
      className={`tc-log-toolbar mb-3 flex flex-wrap items-center gap-2 ${className ?? ""}`.trim()}
      data-toolbar-align={UI_1641_BASELINE_CONTRACT.toolbarAlign}
      data-testid={testId ?? "ui1641-log-toolbar-header"}
    >
      <div className="min-w-0 shrink-0">
        <Title order={1} className="page-title !mb-0 mr-2 shrink-0">
          {title}
        </Title>
        {subtitle ? (
          <Text component="p" size="xs" className="mt-1 text-[var(--tc-muted)]">
            {subtitle}
          </Text>
        ) : null}
      </div>
      {children}
      {actions ? (
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2" data-testid="ui1641-toolbar-actions">
          {actions}
        </div>
      ) : null}
    </header>
  );
}

/** Props for {@link DataViewGuard}. */
export interface DataViewGuardProps<T extends { id: string | number }> {
  isLoading: boolean;
  error: unknown;
  items: ReadonlyArray<T>;
  selectedId?: string | number | null;
  onReconcileSelectedId?: (nextSelectedId: string | number | null) => void;
  /** Stable signature of the active filters/sort; changes trigger `onResetPage`. */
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

const DEFAULT_ERROR_TITLE = "Could not load data";
const DEFAULT_EMPTY_TITLE = "No matching records";

/**
 * Guards children with loading/error/empty semantics. Loading keeps rendering children so tables
 * can show skeletons; only a settled error or settled empty result replaces the content.
 */
export function DataViewGuard<T extends { id: string | number }>({
  isLoading,
  error,
  items,
  selectedId,
  onReconcileSelectedId,
  filterSignature,
  onResetPage,
  errorTitle = DEFAULT_ERROR_TITLE,
  errorMessage,
  retryLabel,
  onRetry,
  emptyTitle = DEFAULT_EMPTY_TITLE,
  emptyMessage,
  resetFiltersLabel,
  onResetFilters,
  errorTestId,
  emptyTestId,
  children,
}: DataViewGuardProps<T>) {
  const lastFilterSignature = useRef(filterSignature);

  useEffect(() => {
    if (filterSignature === undefined) return;
    if (lastFilterSignature.current === undefined) {
      lastFilterSignature.current = filterSignature;
      return;
    }
    if (shouldResetPageOnFilterChange(lastFilterSignature.current, filterSignature)) {
      lastFilterSignature.current = filterSignature;
      onResetPage?.();
    }
  }, [filterSignature, onResetPage]);

  useEffect(() => {
    if (!onReconcileSelectedId || isLoading || error) return;
    const next = reconcileSelectedRecordId(selectedId, items);
    if (next !== (selectedId ?? null)) onReconcileSelectedId(next);
  }, [error, isLoading, items, onReconcileSelectedId, selectedId]);

  const stateKind = resolveDataViewStateKind({ isLoading, error, itemCount: items.length });
  if (stateKind === "error") {
    return (
      <EmptyOrErrorState
        kind="error"
        title={errorTitle}
        description={errorMessage}
        actionLabel={onRetry ? (retryLabel ?? "Retry") : undefined}
        onAction={onRetry}
        testId={errorTestId}
      />
    );
  }
  if (stateKind === "empty") {
    return (
      <EmptyOrErrorState
        kind="empty"
        title={emptyTitle}
        description={emptyMessage}
        actionLabel={onResetFilters ? (resetFiltersLabel ?? "Reset filters") : undefined}
        onAction={onResetFilters}
        testId={emptyTestId}
      />
    );
  }
  return <>{children}</>;
}
