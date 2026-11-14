import type { useFlowCreation } from "../lib/use-flow-creation";

export default function FlowCreationRecovery({ creation }: { creation: ReturnType<typeof useFlowCreation> }) {
  return (
    <div className="space-y-2 text-sm" data-testid="flow-creation-recovery">
      {creation.error && (
        <p role="alert" className="text-[var(--tc-danger)]">
          {creation.error}
        </p>
      )}
      {creation.recovery.payload && (
        <div role="status" className="space-y-2 rounded border border-[var(--tc-border)] p-3">
          <p>
            The result of creating “{creation.recovery.payload.name as string}” is not confirmed. Retry the original
            request to recover its result before starting another Flow.
          </p>
          <p className="text-xs text-[var(--tc-muted)]">
            Original Campaign: {creation.recovery.payload.campaign_id || "none"}. The submitted configuration is
            preserved.
          </p>
          <button type="button" className="tc-btn" disabled={creation.isPending} onClick={() => void creation.retry()}>
            {creation.isPending ? "Recovering…" : "Retry original creation"}
          </button>
        </div>
      )}
    </div>
  );
}
