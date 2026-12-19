/**
 * @module web/src/components/entity-list/EntityBulkActions
 * Bulk action bar and offer domain replacement controls for MantineEntityList.
 */
import { Button, Group, Text, TextInput } from "@mantine/core";

import StackedSelect from "../StackedSelect";
import type { EntityName, EntityRow } from "../../lib/entities";
import { groupOptionLabel, type GroupOccupancy } from "../../lib/groups-occupancy";
import { L } from "../../lib/ui-label";

import { BulkOutcomeAlerts } from "./EntityBulkAlerts";
import {
  EXPORT_MAX_ROWS,
  type BulkResultState,
  type ReplacePreviewState,
  type ReplaceProgressState,
  type ReplaceUnresolvedState,
  type UnresolvedBulkState,
} from "./types";

/** Props for `EntityBulkActions`. */
export interface EntityBulkActionsProps {
  name: EntityName;
  selectedCount: number;
  total: number;
  writable: boolean;
  supportsGroup: boolean;
  scopeActionable: boolean;
  bulkBusy: boolean;
  selectAllBusy: boolean;
  unknownUnresolved: boolean;
  bulkGroup: string;
  setBulkGroup: (value: string) => void;
  groupsData: EntityRow[] | undefined;
  bulkResult: BulkResultState | null;
  setBulkResult: (value: BulkResultState | null) => void;
  unresolved: UnresolvedBulkState | null;
  replaceDomain: string;
  setReplaceDomain: (value: string) => void;
  replacePreview: ReplacePreviewState | null;
  setReplacePreview: (value: ReplacePreviewState | null) => void;
  replaceProgress: ReplaceProgressState | null;
  replaceUnresolved: ReplaceUnresolvedState | null;
  onSelectAllMatching: () => Promise<void>;
  onInvertPage: () => void;
  onClearSelection: () => void;
  onBulkEnable: () => void;
  onBulkDisable: () => void;
  onBulkClone: () => void;
  onBulkDelete: () => void;
  onBulkReport: () => void;
  onBulkAssign: () => void;
  onReconcileUnknown: () => Promise<void>;
  onReplaceDomain: () => Promise<void>;
  onReconcileReplaceDomain: () => Promise<void>;
}

type BulkStateCloneDeleteProps = Pick<
  EntityBulkActionsProps,
  "name" | "writable" | "bulkBusy" | "onBulkEnable" | "onBulkDisable" | "onBulkClone" | "onBulkDelete" | "onBulkReport"
> & { actionDisabled: boolean; reportDisabled: boolean };

function BulkStateCloneDeleteButtons(props: BulkStateCloneDeleteProps) {
  const { name, writable, bulkBusy, actionDisabled, reportDisabled } = props;
  const supportsBulkState = name === "campaigns" || name === "offers" || name === "landings" || name === "sources";
  const supportsBulkDelete = supportsBulkState || name === "domains";

  return (
    <>
      {supportsBulkState && writable && (
        <>
          <Button
            size="xs"
            variant="default"
            data-testid={`${name}-bulk-enable`}
            loading={bulkBusy}
            disabled={actionDisabled}
            onClick={props.onBulkEnable}
          >
            {L("Enable")}
          </Button>
          <Button
            size="xs"
            variant="default"
            data-testid={`${name}-bulk-disable`}
            loading={bulkBusy}
            disabled={actionDisabled}
            onClick={props.onBulkDisable}
          >
            {L("Disable")}
          </Button>
          <Button
            size="xs"
            variant="default"
            data-testid={`${name}-bulk-clone`}
            loading={bulkBusy}
            disabled={actionDisabled}
            onClick={props.onBulkClone}
          >
            {L("Clone")}
          </Button>
        </>
      )}
      {supportsBulkDelete && writable && (
        <Button
          size="xs"
          variant="default"
          color="red"
          data-testid={`${name}-bulk-delete`}
          loading={bulkBusy}
          disabled={actionDisabled}
          onClick={props.onBulkDelete}
        >
          {L("Delete")}
        </Button>
      )}
      {name === "campaigns" && (
        <Button
          size="xs"
          variant="default"
          data-testid={`${name}-bulk-report`}
          disabled={reportDisabled}
          onClick={props.onBulkReport}
        >
          {L("Report")}
        </Button>
      )}
    </>
  );
}

type BulkReplaceAndAssignProps = Pick<
  EntityBulkActionsProps,
  | "name"
  | "writable"
  | "supportsGroup"
  | "scopeActionable"
  | "bulkBusy"
  | "unknownUnresolved"
  | "bulkGroup"
  | "setBulkGroup"
  | "groupsData"
  | "replaceDomain"
  | "setReplaceDomain"
  | "setReplacePreview"
  | "replaceUnresolved"
  | "onBulkAssign"
  | "onReplaceDomain"
>;

function BulkReplaceAndAssignControls(props: BulkReplaceAndAssignProps) {
  const { name, writable, supportsGroup, scopeActionable, bulkBusy, unknownUnresolved, bulkGroup } = props;
  const replaceDisabled = bulkBusy || unknownUnresolved || props.replaceUnresolved !== null;
  return (
    <>
      {name === "offers" && writable && (
        <>
          <TextInput
            size="xs"
            aria-label={L("Replace with domain")}
            className="w-full sm:w-[200px]"
            placeholder={L("new-domain.com")}
            data-testid={`${name}-bulk-replace-domain-input`}
            value={props.replaceDomain}
            disabled={replaceDisabled}
            onChange={(event) => {
              props.setReplaceDomain(event.currentTarget.value);
              props.setReplacePreview(null);
            }}
          />
          <Button
            size="xs"
            variant="default"
            data-testid={`${name}-bulk-replace-domain`}
            disabled={!props.replaceDomain.trim() || replaceDisabled}
            onClick={() => void props.onReplaceDomain()}
          >
            {L("Replace Domain")}
          </Button>
        </>
      )}
      {supportsGroup && writable && (
        <>
          <div data-testid={`${name}-bulk-assign-group`}>
            <StackedSelect
              placeholder={L("Assign to group...")}
              data={(props.groupsData ?? []).map((row) => ({
                value: String(row.name),
                label: groupOptionLabel(String(row.name), row["occupancy"] as GroupOccupancy | null, L),
              }))}
              value={bulkGroup}
              disabled={!scopeActionable || bulkBusy || unknownUnresolved}
              onChange={(value) => props.setBulkGroup(value ?? "")}
              w={200}
              size="xs"
            />
          </div>
          <Button
            size="xs"
            data-testid={`${name}-bulk-assign`}
            disabled={!bulkGroup || bulkBusy || !scopeActionable || unknownUnresolved}
            loading={bulkBusy}
            onClick={props.onBulkAssign}
          >
            {L("Assign")}
          </Button>
        </>
      )}
    </>
  );
}

function BulkSelectionBar(props: EntityBulkActionsProps) {
  const { name, selectedCount, total, scopeActionable, bulkBusy, selectAllBusy, unknownUnresolved } = props;
  const actionDisabled = !scopeActionable || bulkBusy || selectAllBusy || unknownUnresolved;
  const reportDisabled = !scopeActionable || bulkBusy || selectAllBusy;
  return (
    <Group gap="xs" wrap="wrap" data-testid={`${name}-bulk-bar`}>
      <Text size="sm" fw={600} data-testid={`${name}-bulk-count`}>
        {selectedCount} {L("selected")}
      </Text>
      {selectedCount < total && (
        <Button
          size="xs"
          variant="default"
          data-testid={`${name}-bulk-select-all`}
          loading={selectAllBusy}
          disabled={!scopeActionable}
          onClick={() => void props.onSelectAllMatching()}
        >
          {L("Select all")} {Math.min(total, EXPORT_MAX_ROWS)}
        </Button>
      )}
      <Button
        size="xs"
        variant="default"
        data-testid={`${name}-bulk-invert-page`}
        disabled={!scopeActionable}
        onClick={props.onInvertPage}
      >
        {L("Invert page")}
      </Button>
      <Button size="xs" variant="default" data-testid={`${name}-bulk-clear`} onClick={props.onClearSelection}>
        {L("Clear")}
      </Button>
      <BulkStateCloneDeleteButtons {...props} actionDisabled={actionDisabled} reportDisabled={reportDisabled} />
      <BulkReplaceAndAssignControls {...props} />
    </Group>
  );
}

/**
 * Renders the bulk action bar, result summaries, and reconciliation alerts.
 */
export function EntityBulkActions(props: EntityBulkActionsProps) {
  return (
    <>
      {props.selectedCount > 0 && <BulkSelectionBar {...props} />}
      <BulkOutcomeAlerts
        name={props.name}
        bulkBusy={props.bulkBusy}
        bulkResult={props.bulkResult}
        setBulkResult={props.setBulkResult}
        unresolved={props.unresolved}
        replacePreview={props.replacePreview}
        replaceProgress={props.replaceProgress}
        replaceUnresolved={props.replaceUnresolved}
        onReconcileUnknown={props.onReconcileUnknown}
        onReconcileReplaceDomain={props.onReconcileReplaceDomain}
      />
    </>
  );
}
