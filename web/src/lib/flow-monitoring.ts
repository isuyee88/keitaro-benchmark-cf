import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./api";

export interface MonitoringTask {
  id: number;
  target_type: string;
  target_value: string;
  condition_type: string;
  condition_value: string | null;
  action_type: string;
  action_value: string | null;
  alternative_urls?: string;
  scan_page?: number;
  interval_minutes: number;
  state: string;
  task_revision?: string;
  last_run_at: string | null;
  last_result: string | null;
}

/** One observer supplies both the tab count and the existing Monitoring panel. */
export function useFlowMonitoringTasks(flowId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["monitoring-tasks", flowId],
    enabled: enabled && !!flowId,
    queryFn: async ({ signal }) => {
      const data = await apiFetch<{ tasks: MonitoringTask[] }>(`/api/admin/flows/${flowId}/monitoring-tasks`, {
        signal,
      });
      if (
        !Array.isArray(data?.tasks) ||
        data.tasks.some((task) => !task || typeof task !== "object" || Array.isArray(task))
      )
        throw new Error("Invalid monitoring tasks response");
      return data;
    },
    retry: false,
  });
}

export type FlowMonitoringTasks = ReturnType<typeof useFlowMonitoringTasks>;
