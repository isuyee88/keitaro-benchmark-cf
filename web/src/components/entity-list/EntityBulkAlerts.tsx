/**
 * @module web/src/components/entity-list/EntityBulkAlerts
 * Bulk action result, interruption/reconciliation, and domain replacement alerts for MantineEntityList.
 */
import { Alert, Button, Group, Text } from "@mantine/core";

import type { EntityName } from "../../lib/entities";
import i18n from "../../lib/i18n";
import { L } from "../../lib/ui-label";

import {
  entityTr,
  type BulkResultState,
  type ReplacePreviewState,
  type ReplaceProgressState,
  type ReplaceUnresolvedState,
  type UnresolvedBulkState,
} from "./types";

function BulkResultSummaryText({ bulkResult }: { bulkResult: BulkResultState }) {
  if (bulkResult.error) {
    return <>{i18n.t("bulk.stopped", { defaultValue: "Bulk action stopped: {{error}}", error: bulkResult.error })}</>;
  }
  const total = bulkResult.updated + bulkResult.failed.length;
  const keyMap = {
    state: ["bulk.stateDone", "State updated on {{updated}} of {{total}}"],
    clone: ["bulk.clonedDone", "Cloned {{updated}} of {{total}}"],
    delete: ["bulk.deletedDone", "Deleted {{updated}} of {{total}}"],
    assign: ["bulk.assigned", "Assigned {{updated}} of {{total}}"],
  } as const;
  const [key, fallback] = keyMap[bulkResult.action ?? "assign"];
  return <>{i18n.t(key, { defaultValue: fallback, updated: bulkResult.updated, total })}</>;
}

/**
 * Renders the summary alert for a completed or interrupted bulk action.
 */
export function BulkResultAlert({
  name,
  bulkResult,
  onClose,
}: {
  name: EntityName;
  bulkResult: BulkResultState;
  onClose: () => void;
}) {
  return (
    <Alert
      color={bulkResult.error || bulkResult.failed.length ? "yellow" : "green"}
      data-testid={`${name}-bulk-result`}
      withCloseButton
      onClose={onClose}
    >
      <BulkResultSummaryText bulkResult={bulkResult} />
      {bulkResult.failed.length > 0 && (
        <div data-testid={`${name}-bulk-failed-details`}>
          {L("Failed")}:{" "}
          {bulkResult.failed
            .map(
              (failure) =>
                `${failure.id} (${failure.reason}${
                  failure.references?.length
                    ? ` — used by ${failure.references.map((r) => `Flow #${r.flowId} in Campaign #${r.campaignId}`).join("; ")}`
                    : ""
                })`,
            )
            .join(", ")}
        </div>
      )}
      {(bulkResult.unknown?.length ?? 0) > 0 && (
        <div data-testid={`${name}-bulk-unknown`}>
          <Text span size="sm">
            {L("Interrupted")}: {bulkResult.unknown?.length ?? 0} {L("results unknown")},{" "}
            {bulkResult.untried?.length ?? 0} {L("not attempted")}.{" "}
            {L("No automatic resend; reconcile before retrying")}.
          </Text>
        </div>
      )}
      {bulkResult.reconciled && (
        <div data-testid={`${name}-bulk-reconciled`}>
          <Text span size="sm">
            {L("Reconciled")}: {bulkResult.reconciled.alreadyApplied.length}{" "}
            {bulkResult.action === "assign"
              ? L("already in group")
              : bulkResult.action === "state"
                ? L("already updated")
                : L("already archived")}
            , {bulkResult.reconciled.pending.length} {L("still pending")}, {bulkResult.reconciled.missing.length}{" "}
            {L("missing")}.
          </Text>
        </div>
      )}
      {bulkResult.acknowledged && (
        <div data-testid={`${name}-bulk-acknowledged`}>
          <Text span size="sm">
            {L(
              "Clone results cannot be verified automatically. The list was refreshed; review the copies before continuing.",
            )}
          </Text>
        </div>
      )}
    </Alert>
  );
}

/** Props for `BulkOutcomeAlerts`. */
export interface BulkOutcomeAlertsProps {
  name: EntityName;
  bulkBusy: boolean;
  bulkResult: BulkResultState | null;
  setBulkResult: (value: BulkResultState | null) => void;
  unresolved: UnresolvedBulkState | null;
  replacePreview: ReplacePreviewState | null;
  replaceProgress: ReplaceProgressState | null;
  replaceUnresolved: ReplaceUnresolvedState | null;
  onReconcileUnknown: () => Promise<void>;
  onReconcileReplaceDomain: () => Promise<void>;
}

/**
 * Renders reconciliation and progress alerts for interrupted bulk actions and offer domain replacements.
 */
export function BulkOutcomeAlerts({
  name,
  bulkBusy,
  bulkResult,
  setBulkResult,
  unresolved,
  replacePreview,
  replaceProgress,
  replaceUnresolved,
  onReconcileUnknown,
  onReconcileReplaceDomain,
}: BulkOutcomeAlertsProps) {
  return (
    <>
      {bulkResult && <BulkResultAlert name={name} bulkResult={bulkResult} onClose={() => setBulkResult(null)} />}
      {unresolved && (
        <Alert color="yellow" data-testid={`${name}-bulk-unknown-pending`}>
          <Group gap="sm" wrap="wrap">
            <Text span size="sm">
              {L("Interrupted")}: {unresolved.unknown.length} {L("results unknown")}
              {unresolved.untried.length > 0 ? `, ${unresolved.untried.length} ${L("not attempted")}` : ""}.{" "}
              {L("No automatic resend; reconcile before retrying")}.
            </Text>
            <Button
              size="xs"
              variant="default"
              data-testid={`${name}-bulk-reconcile`}
              disabled={bulkBusy}
              loading={bulkBusy}
              onClick={() => void onReconcileUnknown()}
            >
              {unresolved.action === "clone" ? L("Refresh & acknowledge") : L("Reconcile & retry")}
            </Button>
          </Group>
        </Alert>
      )}
      {replacePreview && (
        <Alert color={replacePreview.skipped.length ? "yellow" : "green"} data-testid={`${name}-replace-domain-result`}>
          {entityTr("entityList.replacedSkipped", "Replaced {{applied}}; skipped {{skipped}}", {
            applied: replacePreview.applied,
            skipped: replacePreview.skipped.length,
          })}
        </Alert>
      )}
      {replaceProgress && (
        <Text size="xs" data-testid={`${name}-replace-domain-progress`}>
          {L("Replacing")} {replaceProgress.done} / {replaceProgress.total}…
        </Text>
      )}
      {replaceUnresolved && (
        <Alert color="yellow" data-testid={`${name}-replace-domain-unresolved`}>
          <Group gap="sm" wrap="wrap">
            <Text span size="sm">
              {L("Interrupted")}: {replaceUnresolved.ids.length} {L("results unknown")}.{" "}
              {L("No automatic resend; reconcile before retrying")}.
            </Text>
            <Button
              size="xs"
              variant="default"
              data-testid={`${name}-replace-domain-reconcile`}
              disabled={bulkBusy}
              loading={bulkBusy}
              onClick={() => void onReconcileReplaceDomain()}
            >
              {L("Reconcile & retry")}
            </Button>
          </Group>
        </Alert>
      )}
    </>
  );
}
