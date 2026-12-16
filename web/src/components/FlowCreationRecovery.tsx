/**
 * @module web/src/components/FlowCreationRecovery
 * Flow 创建请求未确认结果时的恢复提示与重试操作条。
 */
import { Button } from "@mantine/core";
import type { useFlowCreation } from "../lib/use-flow-creation";

/** 展示 Flow 创建失败/未确认恢复状态与重试按钮。 */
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
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={creation.isPending}
            onClick={() => void creation.retry()}
          >
            {creation.isPending ? "Recovering…" : "Retry original creation"}
          </Button>
        </div>
      )}
    </div>
  );
}
