import { useState } from "react";
import { Button, Text } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import ConfirmDialog from "./ConfirmDialog";

export type ActionableReportEntity = "campaigns" | "offers" | "landings" | "sources";

export function actionableEntityForDim(dim: string | undefined): ActionableReportEntity | null {
  if (dim === "campaignId") return "campaigns";
  if (dim === "offerId") return "offers";
  if (dim === "landingId") return "landings";
  if (dim === "sourceId") return "sources";
  return null;
}

export interface ReportRowActionTarget {
  entity: ActionableReportEntity;
  id: string;
  label: string;
}

/** #935 报表「发现 → 动作」行内快捷暂停按钮：从亏损行 ≤2 次点击即停用目标实体（带 ConfirmDialog 二次确认）。 */
export function ReportRowPauseButton({
  target,
  onPaused,
}: {
  target: ReportRowActionTarget;
  onPaused?: (target: ReportRowActionTarget) => void;
}) {
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pause = useMutation<unknown, Error, void>({
    mutationFn: () =>
      apiFetch(`/api/admin/${target.entity}/bulk-state`, {
        method: "POST",
        body: JSON.stringify({ ids: [target.id], action: "disable" }),
      }),
    onSuccess: () => {
      setConfirmOpen(false);
      setDone(true);
      setError(null);
      void qc.invalidateQueries({ queryKey: ["entities", target.entity] });
      onPaused?.(target);
    },
    onError: (e) => {
      setConfirmOpen(false);
      setError(e.message);
    },
  });

  if (done) {
    return (
      <Text span size="xs" c="dimmed" fw={500} data-testid={`report-row-paused-${target.id}`}>
        Paused
      </Text>
    );
  }

  return (
    <>
      <Button
        size="compact-xs"
        variant="default"
        loading={pause.isPending}
        title={error ?? `Pause ${target.label}`}
        onClick={(e) => {
          e.stopPropagation();
          setConfirmOpen(true);
        }}
        data-testid={`report-row-pause-${target.id}`}
      >
        Pause
      </Button>
      {error && (
        <span className="ml-1 text-xs text-[var(--tc-neg)]" title={error}>
          !
        </span>
      )}
      <ConfirmDialog
        open={confirmOpen}
        title="Pause target"
        message={`Pause ${target.entity.slice(0, -1)} "${target.label}" immediately?`}
        confirmLabel="Pause"
        tone="danger"
        busy={pause.isPending}
        onConfirm={() => pause.mutate()}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}
