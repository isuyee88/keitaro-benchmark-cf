/**
 * @module web/src/components/ReportRowActions
 * 报表行内与批量快捷操作组件（Block 维度值、暂停目标实体）。
 */
import { useState } from "react";
import { Button, Text } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import ConfirmDialog from "./ConfirmDialog";

/** 批量拉黑条目的维度与所属 Campaign 描述。 */
export interface BulkBlockItem {
  campaignId: string;
  ruleType: BlockableRuleType;
  value: string;
}

/** 报表多选「批量 Block」浮动条：按 Campaign 分组并发提交 POST /blacklist-rule。 */
export function ReportBulkBlockBar({
  items,
  onClear,
  onBlocked,
}: {
  items: BulkBlockItem[];
  onClear: () => void;
  onBlocked: () => void;
}) {
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bulk = useMutation<unknown, Error, void>({
    mutationFn: async () => {
      const byCamp = new Map<string, Array<{ type: string; value: string }>>();
      for (const item of items) {
        const list = byCamp.get(item.campaignId) ?? [];
        list.push({ type: item.ruleType, value: item.value });
        byCamp.set(item.campaignId, list);
      }
      await Promise.all(
        [...byCamp.entries()].map(([cid, rules]) =>
          apiFetch(`/api/admin/campaigns/${encodeURIComponent(cid)}/blacklist-rule`, {
            method: "POST",
            body: JSON.stringify({ rules }),
          }),
        ),
      );
    },
    onSuccess: () => {
      setConfirmOpen(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ["entity", "campaigns"] });
      onBlocked();
    },
    onError: (e) => {
      setConfirmOpen(false);
      setError(e.message);
    },
  });

  if (!items.length) return null;

  return (
    <div
      data-testid="report-bulk-block-bar"
      className="mb-2 flex flex-wrap items-center gap-3 rounded-md border border-[var(--tc-danger)] bg-[var(--tc-danger-bg)] px-3 py-2 text-sm"
    >
      <span className="font-medium text-[var(--tc-text-strong)]">已选 {items.length} 项维度值</span>
      <Button
        type="button"
        size="xs"
        variant="light"
        color="red"
        disabled={bulk.isPending}
        onClick={() => setConfirmOpen(true)}
      >
        {bulk.isPending ? "Blocking…" : `批量 Block (${items.length})`}
      </Button>
      <Button type="button" size="xs" variant="default" onClick={onClear}>
        取消选择
      </Button>
      {error && <span className="text-xs text-[var(--tc-neg)]">{error}</span>}
      <ConfirmDialog
        open={confirmOpen}
        title="Batch block selected values"
        message={`Add ${items.length} selected dimension rule(s) to Campaign blacklist(s) immediately?`}
        confirmLabel="Block All"
        tone="danger"
        busy={bulk.isPending}
        onConfirm={() => bulk.mutate()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}

/** 报表行支持快捷暂停的实体类型。 */
export type ActionableReportEntity = "campaigns" | "offers" | "landings" | "sources";

/** 将报表维度 key 映射为可操作实体类型。 */
export function actionableEntityForDim(dim: string | undefined): ActionableReportEntity | null {
  if (dim === "campaignId") return "campaigns";
  if (dim === "offerId") return "offers";
  if (dim === "landingId") return "landings";
  if (dim === "sourceId") return "sources";
  return null;
}

/** 报表行支持加入黑名单的规则类型。 */
export type BlockableRuleType = "sub_id_1" | "sub_id_2" | "sub_id_3" | "country";

/** 将报表维度 key 映射为黑名单规则类型。 */
export function blockRuleTypeForDim(dim: string | undefined): BlockableRuleType | null {
  if (dim === "subId1") return "sub_id_1";
  if (dim === "subId2") return "sub_id_2";
  if (dim === "subId3") return "sub_id_3";
  if (dim === "country") return "country";
  return null;
}

/** 报表行「一键 Block」：将 Zone ID (subId1)/subId2/subId3/Country 直接加入对应 Campaign 黑名单。 */
export function ReportRowBlockButton({
  campaignId,
  ruleType,
  value,
}: {
  campaignId: string;
  ruleType: BlockableRuleType;
  value: string;
}) {
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const block = useMutation<unknown, Error, void>({
    mutationFn: () =>
      apiFetch(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/blacklist-rule`, {
        method: "POST",
        body: JSON.stringify({ type: ruleType, value }),
      }),
    onSuccess: () => {
      setConfirmOpen(false);
      setDone(true);
      setError(null);
      void qc.invalidateQueries({ queryKey: ["entity", "campaigns", campaignId] });
    },
    onError: (e) => {
      setConfirmOpen(false);
      setError(e.message);
    },
  });

  if (done) {
    return (
      <Text span size="xs" c="red" fw={500} data-testid={`report-row-blocked-${value}`}>
        Blocked
      </Text>
    );
  }

  return (
    <>
      <Button
        size="compact-xs"
        variant="light"
        color="red"
        loading={block.isPending}
        title={error ?? `Block ${ruleType}=${value} on Campaign #${campaignId}`}
        onClick={(e) => {
          e.stopPropagation();
          setConfirmOpen(true);
        }}
        data-testid={`report-row-block-${value}`}
      >
        Block
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        title="Block dimension value"
        message={`Add ${ruleType} = "${value}" to Campaign #${campaignId} blacklist immediately?`}
        confirmLabel="Block"
        tone="danger"
        busy={block.isPending}
        onConfirm={() => block.mutate()}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

/** 报表行快捷暂停目标实体描述。 */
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
