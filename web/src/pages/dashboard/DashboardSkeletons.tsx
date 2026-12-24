/**
 * @module web/src/pages/dashboard/DashboardSkeletons
 * Layout-matched loading skeletons for Dashboard KPI cards and time-series chart
 * to prevent CLS and late LCP shifts while bootstrap data loads (#1872).
 */
import { Skeleton } from "@mantine/core";

/** Height-matched placeholder strip mirroring `KpiCards` compact layout. */
export function DashboardKpiSkeleton({ count, label }: { count: number; label: string }) {
  const slots = Math.max(1, Math.min(count, 7));
  return (
    <div role="status" aria-busy="true" data-testid="dashboard-kpis-skeleton">
      <span className="sr-only">{label}</span>
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: slots }, (_, idx) => (
          <div
            key={idx}
            className="min-w-[136px] flex-1 rounded-[var(--tc-radius)] border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3"
          >
            <Skeleton height={12} width="55%" radius="sm" />
            <Skeleton height={24} width="72%" mt={8} radius="sm" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Height-matched placeholder panel mirroring `DashboardChart` vertical footprint. */
export function DashboardChartSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" data-testid="dashboard-chart-skeleton" className="tc-panel p-4">
      <span className="sr-only">{label}</span>
      <div className="mb-3 flex justify-end">
        <Skeleton height={30} width={180} radius="sm" />
      </div>
      <Skeleton height={240} width="100%" radius="sm" />
    </div>
  );
}
