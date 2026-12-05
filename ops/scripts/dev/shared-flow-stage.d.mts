export interface StageJournal {
  effect<T>(name: string, action: () => Promise<T>, subject?: Record<string, unknown>): Promise<T>;
  recordFailure(error: unknown, started: number): void;
  close(): void;
}
export function openJournal(
  root: string,
  identity: { base: string; runId: string; head?: string; tree?: string },
): StageJournal;
export function runSharedFlowStageCli(run?: () => Promise<void>): Promise<never>;
