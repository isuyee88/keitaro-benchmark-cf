/**
 * @module web/src/components/entity-list/cellText
 * Shared plain-text cell formatting for entity list table rendering and CSV export.
 */
import type { EntityName, EntityRow } from "../../lib/entities";
import { metricText } from "../../lib/entity-metrics";
import type { ListColumn } from "../../lib/entity-ui";
import { flowCampaignIds } from "../../lib/flow-membership";
import i18n from "../../lib/i18n";
import { offerCapacityText } from "../../lib/offer-capacity";
import type { ReportRow } from "../../lib/report";

import { entityTr } from "./types";

const CF_STATUS_LABELS: Record<string, [string, string]> = {
  attached: ["entityList.cfAttached", "Attached"],
  detached: ["entityList.cfDetached", "Detached"],
  error: ["entityList.cfError", "Error"],
  external: ["entityList.cfExternal", "External"],
};

function formatCfStatus(status: unknown): string {
  if (status === "attaching" || status === "detaching") return "…";
  if (status == null || status === "") return entityTr("entityList.cfExternal", "External");
  const entry = CF_STATUS_LABELS[String(status)];
  return entry ? entityTr(entry[0], entry[1]) : String(status);
}

function formatSpecialColumn(key: string, row: EntityRow): string | null {
  if (key === "capacity") return offerCapacityText(row.capacity, entityTr);
  if (key === "features") {
    const features = [
      Number(row.crawlers) === 1 ? entityTr("entityList.featureCrawlers", "Crawlers") : null,
      Number(row.admin_dashboard) === 1 ? entityTr("entityList.featureAdmin", "Admin") : null,
      Number(row.https_only) === 1 ? entityTr("entityList.featureHttps", "HTTPS") : null,
    ].filter(Boolean);
    return features.length > 0 ? features.join(", ") : "—";
  }
  if (key === "index") return row.index_page == null ? "—" : String(row.index_page);
  if (key === "check_status") {
    if (row.check_status === "unverified")
      return entityTr("entityList.checkUnverified", "DNS resolved; HTTP/TLS unverified");
    if (row.check_status === "fail") return entityTr("entityList.checkFailed", "DNS check failed");
    return i18n.t("object.notProbed");
  }
  if (key === "cf_status") return formatCfStatus(row.cf_status);
  return null;
}

/**
 * Formats an entity table cell into plain text for display fallback or CSV export.
 */
function formatRegularCell(
  column: ListColumn,
  row: EntityRow,
  sourceNames: Map<string, string>,
  networkNames: Map<string, string>,
): string {
  if (column.key === "source") {
    return sourceNames.get(String(row.default_source_id ?? "")) ?? String(row.source ?? row.default_source_id ?? "—");
  }
  if (column.key === "group") return String(row.group_name ?? "—");
  if (column.key === "campaign_count") return String(flowCampaignIds(row).length);
  if (column.key === "network_id") {
    return networkNames.get(String(row.network_id ?? "")) ?? (row.network_id == null ? "—" : String(row.network_id));
  }
  return row[column.key] == null ? "—" : String(row[column.key]);
}

export function entityCellText({
  name,
  column,
  row,
  statsMap,
  statsReady,
  sourceNames,
  networkNames,
}: {
  name: EntityName;
  column: ListColumn;
  row: EntityRow;
  statsMap: Map<string, ReportRow>;
  statsReady: boolean;
  sourceNames: Map<string, string>;
  networkNames: Map<string, string>;
}): string {
  if (column.kind === "id") return String(row.id);
  const special = formatSpecialColumn(column.key, row);
  if (special !== null) return special;
  if (row[`${column.key}_status`] === "unavailable") return "—";
  if (column.kind === "name") return String(name === "domains" ? (row.hostname ?? "") : (row.name ?? row.id));
  if (column.kind === "count") {
    if (name !== "campaigns" || row.flow_count_status === "unavailable" || row.flow_count_status === "denied")
      return "—";
    return row.flow_count == null ? "—" : String(row.flow_count);
  }
  if (column.metric) return statsReady ? metricText(column.metric, statsMap.get(String(row.id))) : "—";
  return formatRegularCell(column, row, sourceNames, networkNames);
}
