/**
 * @module web/src/pages/entity-editor/editorAutoName
 * Pure auto-naming helpers for Offer, Flow, and Campaign editor submissions.
 */
import type { Dispatch, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { buildFlowAutoName, buildOfferAutoName } from "../../../../shared/entity-naming";
import { parseFlowFilters } from "../../../../shared/flow-filters";
import { buildAutoCampaignName } from "../../lib/campaign-auto-name";
import type { EntityName } from "../../lib/entities";
import { readEntityDetail } from "../../lib/entity-cache";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import { sessionIdentity } from "../../lib/use-me";
import type { FlowRowEntry } from "./types";

function strField(row: Record<string, unknown> | undefined, key: string): string | undefined {
  const val = row?.[key];
  return typeof val === "string" ? val : undefined;
}

function extractInlineCountries(rawFilters: unknown): string[] {
  if (typeof rawFilters !== "string" || !rawFilters.trim()) return [];
  const parsed = parseFlowFilters(rawFilters);
  if (!parsed.ok) return [];
  const out: string[] = [];
  for (const row of parsed.config.rows) {
    if (row.type === "country" && row.mode === "IS") out.push(...row.values);
  }
  return out;
}

function firstFlowTargetId(direct: unknown, rowVal: unknown, poolVal: string | undefined): string {
  const directStr = String(direct ?? "").trim();
  if (directStr) return directStr;
  const rowStr = String(rowVal ?? "").trim();
  if (rowStr) return rowStr;
  return String(poolVal ?? "").trim();
}

export function resolveFlowAutoName(
  form: Record<string, string | number>,
  rows: FlowRowEntry[],
  offerPool: FlowPoolEntry[],
  landingPool: FlowPoolEntry[],
  qc: QueryClient,
): string {
  const offerId = firstFlowTargetId(form.offer_id, rows[0]?.offer_id, offerPool[0]?.target);
  const landingId = firstFlowTargetId(form.landing_id, rows[0]?.landing_id, landingPool[0]?.target);
  const offRow = offerId
    ? readEntityDetail<Record<string, unknown>>(qc, "offers", offerId, sessionIdentity())
    : undefined;
  const lpRow = landingId ? readEntityDetail<Record<string, unknown>>(qc, "landings", landingId) : undefined;
  return buildFlowAutoName({
    offerName: strField(offRow, "name"),
    landingName: strField(lpRow, "name"),
    flowCountries: extractInlineCountries(form.filters),
    offerCountries: strField(offRow, "country"),
    isDefault: Number(form.is_default) === 1,
  });
}

function resolveOfferAutoName(form: Record<string, string | number>, qc: QueryClient): string {
  const netId = String(form.network_id ?? "").trim();
  const netRow = netId ? readEntityDetail<Record<string, unknown>>(qc, "networks", netId) : undefined;
  return buildOfferAutoName({
    networkName: strField(netRow, "name"),
    url: typeof form.url === "string" ? form.url : undefined,
    countries: typeof form.country === "string" ? form.country : undefined,
  });
}

function resolveCampaignAutoName(
  form: Record<string, string | number>,
  campaignFlows: Array<Record<string, unknown>>,
  qc: QueryClient,
): string {
  const srcId = String(form.default_source_id ?? "").trim();
  const offId = String(form.default_offer_id ?? "").trim();
  const srcRow = srcId ? readEntityDetail<Record<string, unknown>>(qc, "sources", srcId) : undefined;
  const offRow = offId ? readEntityDetail<Record<string, unknown>>(qc, "offers", offId, sessionIdentity()) : undefined;
  return buildAutoCampaignName({
    sourceName: strField(srcRow, "name"),
    offerName: strField(offRow, "name"),
    countries: strField(offRow, "country"),
    groupName: typeof form.group_name === "string" ? form.group_name : undefined,
    flowNames: campaignFlows.map((fl) => strField(fl, "name") ?? ""),
  });
}

/** Fills `out.name` (and form state) using SSOT auto-naming rules when the operator leaves `name` blank. */
export function applySubmitAutoName(params: {
  name: EntityName;
  out: Record<string, unknown>;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  schemaRows: FlowRowEntry[];
  offerPool: FlowPoolEntry[];
  landingPool: FlowPoolEntry[];
  campaignFlows: Array<Record<string, unknown>>;
  qc: QueryClient;
}): void {
  if (String(params.out.name ?? "").trim()) return;
  let autoName = "";
  if (params.name === "offers") {
    autoName = resolveOfferAutoName(params.form, params.qc);
  } else if (params.name === "flows") {
    autoName = resolveFlowAutoName(params.form, params.schemaRows, params.offerPool, params.landingPool, params.qc);
  } else if (params.name === "campaigns") {
    autoName = resolveCampaignAutoName(params.form, params.campaignFlows, params.qc);
  }
  if (!autoName) return;
  params.out.name = autoName;
  params.setForm((s) => (String(s.name ?? "").trim() ? s : { ...s, name: autoName }));
}

/** Returns true when a Campaign form has enough selected references to auto-generate a name on save. */
export function isMissingRequiredEntityName(
  name: EntityName,
  form: Record<string, string | number>,
  campaignFlows: Array<Record<string, unknown>>,
): boolean {
  if (String(form.name ?? "").trim()) return false;
  if (name === "landings") return true;
  if (name !== "campaigns") return false;
  return !(
    String(form.default_offer_id ?? "").trim() ||
    String(form.default_source_id ?? "").trim() ||
    String(form.group_name ?? "").trim() ||
    campaignFlows.length > 0
  );
}
