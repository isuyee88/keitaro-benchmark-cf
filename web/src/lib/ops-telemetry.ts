/**
 * ops-telemetry.ts —— #1036 运营效率本地埋点（点击次数 / 滚动距离 / 任务耗时，纯本地 localStorage，零服务端写放大）。
 * 供管理端高密度工作台度量「新建 Campaign / 查报表止损 / 同步 Offer」等任务预算，不上传任何用户隐私。
 */

export interface OpsTaskBudget {
  task: string;
  maxClicks: number;
  maxDurationMs: number;
}

export interface OpsTaskSample {
  task: string;
  clicks: number;
  scrollPx: number;
  durationMs: number;
  withinBudget: boolean;
  recordedAt: string;
}

export const OPS_TASK_BUDGETS: Record<string, OpsTaskBudget> = {
  create_campaign: { task: "create_campaign", maxClicks: 8, maxDurationMs: 60_000 },
  pause_from_report: { task: "pause_from_report", maxClicks: 2, maxDurationMs: 10_000 },
  sync_offers: { task: "sync_offers", maxClicks: 3, maxDurationMs: 15_000 },
  sync_costs: { task: "sync_costs", maxClicks: 3, maxDurationMs: 15_000 },
};

const STORAGE_KEY = "tc.ops.telemetry.v1";
const MAX_SAMPLES = 50;

export interface TelemetryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const defaultStorage = (): TelemetryStorage | null =>
  typeof window === "undefined" || !window.localStorage ? null : window.localStorage;

export function readOpsSamples(storage: TelemetryStorage | null = defaultStorage()): OpsTaskSample[] {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as OpsTaskSample[]) : [];
  } catch {
    return [];
  }
}

export function recordOpsTaskSample(
  input: { task: string; clicks: number; scrollPx: number; durationMs: number },
  storage: TelemetryStorage | null = defaultStorage(),
): OpsTaskSample {
  const budget = OPS_TASK_BUDGETS[input.task];
  const withinBudget = budget ? input.clicks <= budget.maxClicks && input.durationMs <= budget.maxDurationMs : true;
  const sample: OpsTaskSample = {
    task: input.task,
    clicks: Math.max(0, Math.round(input.clicks)),
    scrollPx: Math.max(0, Math.round(input.scrollPx)),
    durationMs: Math.max(0, Math.round(input.durationMs)),
    withinBudget,
    recordedAt: new Date().toISOString(),
  };
  if (storage) {
    try {
      const next = [...readOpsSamples(storage), sample].slice(-MAX_SAMPLES);
      storage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* 隐私模式静默 */
    }
  }
  return sample;
}
