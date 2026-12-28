/**
 * @module web/src/components/entity-list/EntityRowActions
 * Row-level action buttons, group filter links, and sort icon indicators for MantineEntityList.
 */
import { useState } from "react";
import { Link } from "react-router";
import { ActionIcon, Group, Tooltip } from "@mantine/core";
import { useClipboard } from "@mantine/hooks";

import { buildLandingAccessUrl } from "../../../../shared/entity-alias";
import { Icon } from "../../components/icons";
import { createTrackingLink, type EntityName, type EntityRow } from "../../lib/entities";
import i18n from "../../lib/i18n";
import type { Dim } from "../../lib/report";
import { L } from "../../lib/ui-label";

import { entityTr } from "./types";

/**
 * Renders inline quick-actions (copy tracking link, open report, duplicate) next to an entity's name cell.
 */
function CopyLinkButton({
  id,
  active,
  iconSize,
  directUrl,
}: {
  id: string;
  active: boolean;
  iconSize: "md" | "sm";
  directUrl?: string;
}) {
  const clipboard = useClipboard({ timeout: 1500 });
  const [copyError, setCopyError] = useState<string | null>(null);
  const copyLink = async () => {
    setCopyError(null);
    try {
      const targetUrl = directUrl || (await createTrackingLink(id)).url;
      await navigator.clipboard.writeText(targetUrl);
      clipboard.copy(targetUrl);
    } catch (error) {
      setCopyError((error as Error).message);
    }
  };
  const copied = clipboard.copied;
  return (
    <Tooltip
      withinPortal
      label={copyError ?? (active ? (copied ? L("Copied") : L("Copy link")) : L("Copy link disabled"))}
    >
      <ActionIcon
        size={iconSize}
        variant={copied ? "light" : "subtle"}
        color={copyError ? "red" : copied ? "green" : "gray"}
        aria-label={i18n.t("entity.copyLinkAria", { id, defaultValue: `Copy link ${id}` })}
        data-testid={`row-link-${id}`}
        data-copied={copied ? "true" : "false"}
        disabled={!active}
        onClick={() => void copyLink()}
      >
        <Icon name={copied ? "check" : "link"} width={15} height={15} />
      </ActionIcon>
    </Tooltip>
  );
}

function OpenLandingButton({ id, url, iconSize }: { id: string; url: string; iconSize: "md" | "sm" }) {
  return (
    <Tooltip withinPortal label={L("Open landing page")}>
      <ActionIcon
        size={iconSize}
        variant="subtle"
        color="gray"
        component="a"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={i18n.t("entity.openLandingAria", { id, defaultValue: `Open landing ${id}` })}
        data-testid={`row-open-landing-${id}`}
      >
        <Icon name="external" width={15} height={15} />
      </ActionIcon>
    </Tooltip>
  );
}

export function EntityNameActions({
  row,
  onDuplicate,
  duplicateBusy,
  entityLabel,
  reportDim,
  allowCopyLink,
  allowDuplicate,
  narrow,
}: {
  row: EntityRow;
  onDuplicate: (row: EntityRow) => void;
  duplicateBusy: boolean;
  allowDuplicate: boolean;
  entityLabel: string;
  reportDim?: Dim;
  allowCopyLink: boolean;
  narrow?: boolean;
}) {
  const id = String(row.id);
  const iconSize = narrow ? "md" : "sm";
  const landingAccessUrl =
    reportDim === "landingId"
      ? buildLandingAccessUrl({ origin: window.location.origin, landingId: id, alias: row.alias })
      : undefined;
  return (
    <Group gap={2} wrap="nowrap" className="tc-name-actions">
      {allowCopyLink && (
        <CopyLinkButton id={id} active={row.state === "active"} iconSize={iconSize} directUrl={landingAccessUrl} />
      )}
      {landingAccessUrl && row.state === "active" && (
        <OpenLandingButton id={id} url={landingAccessUrl} iconSize={iconSize} />
      )}
      {reportDim && (
        <Tooltip withinPortal label={L("View report")}>
          <ActionIcon
            size={iconSize}
            variant="subtle"
            color="gray"
            component={Link}
            to={`/reports/create?dim=${reportDim}&value=${encodeURIComponent(id)}`}
            aria-label={i18n.t("entity.reportAria", { id, defaultValue: `Report ${id}` })}
            data-testid={`row-report-${id}`}
          >
            <Icon name="reports" width={15} height={15} />
          </ActionIcon>
        </Tooltip>
      )}
      {allowDuplicate && (
        <Tooltip
          withinPortal
          label={
            duplicateBusy
              ? L("Duplicating…")
              : i18n.t("entity.duplicateTooltip", { label: entityLabel, defaultValue: `Duplicate ${entityLabel}` })
          }
        >
          <ActionIcon
            size={iconSize}
            variant="subtle"
            color="gray"
            aria-label={i18n.t("entity.duplicateAria", { id, defaultValue: `Duplicate ${id}` })}
            data-testid={`row-duplicate-${id}`}
            loading={duplicateBusy}
            onClick={() => onDuplicate(row)}
          >
            <Icon name="copy" width={15} height={15} />
          </ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}

/**
 * Renders a clickable group name that filters the current entity list by that group.
 */
export function GroupFilterLink({ basePath, group }: { basePath: string; group: string | null | undefined }) {
  if (!group || group === "—") return <span>—</span>;
  return (
    <Link className="tc-link" to={`${basePath}?group=${encodeURIComponent(group)}`}>
      {group}
    </Link>
  );
}

/**
 * Renders the directional sort indicator icon inside a sortable column header.
 */
export function EntitySortIcon({ state }: { state: "asc" | "desc" | "none" }) {
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-flex",
        flexShrink: 0,
        marginLeft: 4,
        transform: state === "desc" ? "rotate(180deg)" : undefined,
        opacity: state === "none" ? 0.45 : 1,
      }}
    >
      <svg
        data-sort-icon={state === "none" ? "unsorted" : "sorted"}
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {state === "none" ? <path d="M7 15l5 5 5-5M7 9l5-5 5 5" /> : <path d="M12 19V5M12 5l-6 6M12 5l6 6" />}
      </svg>
    </span>
  );
}

function DomainRowActions({
  row,
  narrow,
  cfBusyId,
  recheckBusyIds,
  onToggleCf,
  onRecheckDomain,
}: {
  row: EntityRow;
  narrow: boolean;
  cfBusyId: string | null;
  recheckBusyIds: string[];
  onToggleCf: (row: EntityRow) => void;
  onRecheckDomain: (row: EntityRow) => Promise<void>;
}) {
  const hostname = String(row.hostname ?? row.id);
  const iconSize = narrow ? "md" : "sm";
  const recheckBusy = recheckBusyIds.includes(String(row.id));
  const cfLabel =
    row.cf_status === "attached"
      ? i18n.t("domains.detachRow", { hostname, defaultValue: `Detach ${hostname} from Cloudflare` })
      : i18n.t("domains.attachRow", { hostname, defaultValue: `Attach ${hostname} to Cloudflare` });

  return (
    <>
      <ActionIcon
        size={iconSize}
        variant="subtle"
        color="gray"
        aria-label={cfLabel}
        data-testid={`row-cf-${row.id}`}
        loading={cfBusyId === String(row.id)}
        disabled={row.status === "archived"}
        onClick={() => onToggleCf(row)}
      >
        <Icon name={row.cf_status === "attached" ? "link" : "link-off"} width={15} height={15} />
      </ActionIcon>
      <ActionIcon
        size={iconSize}
        variant="subtle"
        color="gray"
        aria-label={`${L("Recheck")} ${row.id}`}
        data-testid={`row-recheck-${row.id}`}
        loading={recheckBusy}
        disabled={recheckBusy || row.status === "archived"}
        onClick={() => void onRecheckDomain(row)}
      >
        <Icon name="refresh" width={15} height={15} />
      </ActionIcon>
    </>
  );
}

/**
 * Renders the trailing `__actions` cell for an entity row (Cloudflare attach/detach, domain recheck, group delete, CSV export).
 */
export function EntityActionsCell({
  name,
  row,
  writable,
  narrow,
  cfBusyId,
  recheckBusyIds,
  groupDeleteBusyId,
  onToggleCf,
  onRecheckDomain,
  onConfirmDeleteGroup,
  onExportRow,
}: {
  name: EntityName;
  row: EntityRow;
  writable: boolean;
  narrow: boolean;
  cfBusyId: string | null;
  recheckBusyIds: string[];
  groupDeleteBusyId: string | null;
  onToggleCf: (row: EntityRow) => void;
  onRecheckDomain: (row: EntityRow) => Promise<void>;
  onConfirmDeleteGroup: (row: EntityRow) => void;
  onExportRow: (row: EntityRow) => Promise<void>;
}) {
  const iconSize = narrow ? "md" : "sm";
  return (
    <Group gap={narrow ? 4 : 2} wrap="nowrap">
      {name === "domains" && writable && (
        <DomainRowActions
          row={row}
          narrow={narrow}
          cfBusyId={cfBusyId}
          recheckBusyIds={recheckBusyIds}
          onToggleCf={onToggleCf}
          onRecheckDomain={onRecheckDomain}
        />
      )}
      {name === "groups" && writable && (
        <ActionIcon
          size={iconSize}
          variant="subtle"
          color="red"
          aria-label={entityTr("entityList.deleteAria", "Delete {{id}}", { id: row.id })}
          data-testid={`row-delete-${row.id}`}
          loading={groupDeleteBusyId === String(row.id)}
          disabled={groupDeleteBusyId !== null}
          onClick={() => onConfirmDeleteGroup(row)}
        >
          <Icon name="trash" width={15} height={15} />
        </ActionIcon>
      )}
      <ActionIcon
        size={iconSize}
        variant="subtle"
        color="gray"
        aria-label={entityTr("entityList.exportAria", "Export {{id}}", { id: row.id })}
        data-testid={`row-export-${row.id}`}
        onClick={() => void onExportRow(row)}
      >
        <Icon name="download" width={15} height={15} />
      </ActionIcon>
    </Group>
  );
}
