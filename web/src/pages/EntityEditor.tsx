// EntityEditor.tsx —— M6.3 对象编辑器。
// 全部对象实体均为整页编辑器（保留左侧导航）；campaigns 为整页分栏（左 tabs 表单 400px + 右 Flows 面板）。
// offers/landings/flows 各自走 editor==="fullpage" / "landing" 分支提前 return。
// 历史 800px 居中弹层（MantineModal + data-testid="entity-modal"）仅作回退路径保留（data-testid 契约），无实体再走该分支。
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { ActionIcon, Button, NativeSelect, SegmentedControl, TextInput, Textarea } from "@mantine/core";
import {
  countRoutingRules,
  detectInitialLandingContentMode,
  type LandingContentMode,
} from "../lib/puck-landing-adapter";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DialogDepth, useDialogLayer } from "../lib/dialog-layer";
import {
  anyLeaveDirty,
  inlineFlowDraftDirty,
  registerEditTreeGuard,
  shouldBlockNavigation,
  useUnsavedChangesGuard,
} from "../lib/entity-leave-guard";
import { editorSubmitBlocked } from "../lib/entity-editor-submit";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { apiFetch } from "../lib/api";

import CampaignLists from "../components/CampaignLists";
import CampaignClickApi from "../components/CampaignClickApi";
import CampaignFlowsTable from "../components/CampaignFlowsTable";
import TemplateCombobox from "../components/TemplateCombobox";
import RelationSelect from "../components/RelationSelect";
import SourcePostbackStatuses from "../components/SourcePostbackStatuses";
import SourceStatusMappingEditor from "../components/SourceStatusMappingEditor";
import ConfirmDialog from "../components/ConfirmDialog";
import EntityModal from "../components/EntityModal";
import NetworkPostbackKey from "../components/NetworkPostbackKey";
import NetworkConnectorPanel from "../components/NetworkConnectorPanel";
import SourceCostConnectorPanel from "../components/SourceCostConnectorPanel";
import TimezoneSelect from "../components/TimezoneSelect";
import { CURRENCIES, ianaTimeZoneIds } from "../../../shared/option-registry";
import CountryJsonField from "../components/CountryJsonField";
import OfferSettingsEditor from "../components/OfferSettingsEditor";
import OfferValuesEditor from "../components/OfferValuesEditor";
import RowsEditor from "../components/RowFieldEditor";
import FlowPoolEditor from "../components/FlowPoolEditor";
import FlowMonitoringPanel from "../components/FlowMonitoringPanel";
import FlowMonitoringDrafts, { type MonitoringDraft } from "../components/FlowMonitoringDrafts";
import FlowCreationRecovery from "../components/FlowCreationRecovery";
import { useFlowCreation } from "../lib/use-flow-creation";
import { monitoringTaskFormError, monitoringTaskPayload, taskToForm } from "../lib/monitoring-task-form";
import FlowFiltersEditor from "../components/FlowFiltersEditor";
import FlowBotUaEditor from "../components/FlowBotUaEditor";
import InboundParametersEditor from "../components/InboundParametersEditor";
import OutboundTrackingBuilder from "../components/OutboundTrackingBuilder";
import FlowProgressionSummary from "../components/FlowProgressionSummary";
import FlowFavouriteFilter from "../components/FlowFavouriteFilter";
import FlowFavouriteInsert from "../components/FlowFavouriteInsert";
import FlowAttachDialog from "../components/FlowAttachDialog";
import {
  detachFlowFromCampaign,
  updateFlowAssociation,
  type CampaignFlowAssociationPatch,
} from "../lib/flow-associations";
import OfferCapacityStatus from "../components/OfferCapacityStatus";
import { progressionRequestRange } from "../lib/progression";
import { trackingOutboundPreview } from "../lib/tracking-link-preview";
import { buildAutoCampaignName } from "../lib/campaign-auto-name";
import { campaignListsInvalid, parseRulesResult } from "../lib/lists";
import { Icon } from "../components/icons";
import {
  createEntity,
  createTrackingLink,
  deleteEntity,
  entityConfig,
  fieldValue,
  getEntity,
  getLandingZip,
  listAllEntities,
  rowToForm,
  updateEntity,
  uploadLandingZip,
  type EntityName,
  type FieldConfig,
} from "../lib/entities";
import { ApiError } from "../lib/api";
import { ENTITY_UI } from "../lib/entity-ui";
import { cloneFlow as duplicateFlow } from "../lib/flow-clone";
import { archiveFlowErrorText } from "../lib/entity-feedback";
import { useEntityEditor } from "../lib/useEntityEditor";
import {
  flowAllocationChange,
  flowSchemaModeChange,
  flowSchemaFormError,
  flowSchemaFormMode,
  flowSchemaPayload,
} from "../lib/flow-schema-form";
import { flowPoolPayload, parseFlowPool, type FlowPoolEntry } from "../lib/flow-pools";
import { exportFlowSchema, importFlowSchema } from "../lib/flow-schema-transfer";
import { FLOW_ACTION_TYPES, resolveFlowTarget, type FlowSchemaMode } from "../../../shared/flow-schema";
import { schemaActionLabel } from "../../../shared/flow-display-labels";
import {
  flowFilterCount,
  flowMonitoringCount,
  flowStatusLabel,
  flowTabCount,
  type FlowCountState,
  type FlowFilterDraftCount,
} from "../lib/flow-display";
import { useFlowMonitoringTasks } from "../lib/flow-monitoring";
import { readEntityDetail, refreshEntityCache } from "../lib/entity-cache";
import { canRead, canWrite, sessionIdentity, useMe } from "../lib/use-me";
import { queryKeys } from "../lib/query-keys";
import { readSourcePostbackScope } from "../../../shared/postback-statuses";
import S2sPostbacksEditor from "../components/S2sPostbacksEditor";
import { useHelp } from "../components/HelpPanel";
import HelpTip from "../components/HelpTip";
import CampaignTrackingLink from "../components/CampaignTrackingLink";
import LandingDomainUrlPreview from "../components/LandingDomainUrlPreview";
import LandingRoutingPanel from "../components/LandingRoutingPanel";
const ModularTemplateForm = lazy(() => import("../components/ModularTemplateForm"));
import LandingSimulatorDrawer from "../components/LandingSimulatorDrawer";
import CampaignMabDialog from "../components/CampaignMabDialog";
import i18n from "../lib/i18n";
import { fieldText } from "../lib/field-help";
import { entityHelpTopic } from "../lib/help";
import { fetchGroupedReport, sinceFromHours } from "../lib/report";
import { fetchSettings } from "../lib/settings";
import { settingsRetryOptions } from "../lib/settings-retry";
import { flowFiltersFormError, inboundAliasesFormError } from "../lib/flow-filter-form";
import { flowRoutingFormError, flowTypeForm } from "../lib/flow-type-form";
import { landingFormError, landingVariantPayload, externalLandingOfferExample } from "../lib/landing-delivery-form";
import {
  networkTemplateOptions,
  networkTemplateRows,
  sourceTemplateOptions,
  sourceTemplateRows,
} from "../lib/template-options";

/** 每个 tab 承载的字段。 */
const TAB_FIELDS: Record<EntityName, Record<string, string[]>> = {
  campaigns: {
    General: [
      "state",
      "domain_id",
      "alias",
      "group_name",
      "default_source_id",
      "flow_rotation",
      "cost_model",
      "cost",
      // 0029 对齐 epic（#135 存储面）：tracking cookies / {campaign} token / visitor 绑定。
      "cookies_ttl",
      "bind_visitors",
    ],
    Lists: [],
    Tracking: ["default_offer_id", "send_se_referrer", "use_title_as_keyword", "send_query_params"],
    Parameters: ["inbound_parameters", "parameters", "cost_auto"],
    "S2S postbacks": ["s2s_postbacks"],
    Notes: ["notes"],
  },
  offers: {
    // 0029 对齐 epic（#139/#143）：payout 结算口径 + capacity 进 Main；country note-only 进 Settings。
    Main: [
      "name",
      "url",
      "currency",
      "payout",
      "status",
      "payout_type",
      "payout_upsell",
      "payout_auto",
      "conversion_cap_enabled",
      "daily_cap",
      "total_cap",
      "conversion_timezone",
      "alternative_offer_id",
    ],
    Settings: ["group_name", "network_id", "offer_type", "redirect_type", "settings", "country"],
    Values: ["values_json"],
    Notes: ["notes"],
  },
  flows: {
    Main: ["name", "is_default", "state", "weight", "position", "campaign_id", "collect_clicks"],
    Schema: ["rotation_panel"],
    Filters: ["filters"],
    Monitoring: ["monitoring", "monitoring_panel"],
    Notes: ["notes"],
  },
  landings: {
    // 0029 对齐 epic（#144）：state 三态进表单（默认 active）。
    "": [
      "name",
      "campaign_id",
      "domain_id",
      "alias",
      "group_name",
      "type",
      "redirect_type",
      "url",
      "action_type",
      "action_payload",
      "state",
      "folder",
      "html",
    ],
  },
  sources: {
    "": [
      "name",
      "status",
      "group_name",
      "type",
      "template",
      "traffic_loss",
      "s2s_postback",
      "s2s_min_payout",
      "s2s_statuses",
      "inbound_parameters",
      "api_config",
    ],
  },
  networks: {
    "": ["name", "status", "group_name", "template", "postback_url", "postback_key", "offer_parameters", "notes"],
  },
  domains: {
    "": [
      "hostname",
      "campaign_id",
      "group_name",
      "status",
      "is_primary",
      "crawlers",
      "admin_dashboard",
      "https_only",
      "index_page",
      // 0029 对齐 epic（#147 面一）：404 兜底成对字段 + 索引卫生。
      "catch_not_found",
      "default_campaign_id",
      "allow_indexing",
    ],
  },
  groups: {
    "": ["name", "notes"],
  },
};

/** 常用点击态宏（点击时展开的占位符）：Offer 参数 / 源参数的值输入框下方一键追加。
 * 运行时替换见 src/lib/click-url.ts（{subid}/{click_id}）与 src/lib/network-offer-parameters.ts（token 载荷宏）。
 * 必须先于 ROW_FIELDS 声明：ROW_FIELDS 是顶层 const 初始化时就引用本常量（TDZ）。 */
const CLICK_MACROS = [
  "{click_id}",
  "{subid}",
  "{sub_id_1}",
  "{sub_id_2}",
  "{sub_id_3}",
  "{external_id}",
  "{source}",
  "{keyword}",
  "{cost}",
  "{currency}",
  "{creative_id}",
  "{ad_campaign_id}",
];

/** 结构化多行字段（[{name,value}] JSON）的标签；macros 提供行值输入框下方的常用宏快捷追加（网络 Offer parameters / 源 Parameters）。 */
const ROW_FIELDS: Partial<
  Record<EntityName, Record<string, { label: string; urlValues?: boolean; macros?: string[] }>>
> = {
  campaigns: {
    parameters: { label: "Parameter" },
    s2s_postbacks: { label: "S2S postback", urlValues: true },
  },
  offers: {
    // #293：Settings/Values 由 OfferSettingsEditor / OfferValuesEditor 专用结构化编辑器承载；
    // country 由 CountryJsonField 承载（上述分支在 formBody 内显式拦截）。
  },
  sources: {
    api_config: { label: "Parameter", macros: CLICK_MACROS },
  },
  networks: {
    offer_parameters: { label: "Offer parameter", macros: CLICK_MACROS },
  },
};

const MAX_ZIP_BYTES = 5 * 1024 * 1024;

// —— #104-S1 Flow 多行 rotation 行编辑器（Keitaro streams.html「Schema」）——

/** 一行 = 一个 landing/offer 组合 + 相对权重；landing/offer 可留空（点击侧回退 flow 顶层）。 */
interface FlowRowEntry {
  landing_id: string;
  offer_id: string;
  weight: number;
  position: number;
}

function parseFlowRows(value: unknown): FlowRowEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((r: Record<string, unknown>) => ({
    landing_id: String(r.landing_id ?? ""),
    offer_id: String(r.offer_id ?? ""),
    weight: Number(r.weight ?? 100),
    position: Number(r.position ?? 0),
  }));
}

/** 提交形：空串→null（D1 可空引用）；position 缺省按行序补齐。 */
function flowRowsToJson(rows: FlowRowEntry[]): Array<Record<string, unknown>> {
  return rows.map((r, i) => ({
    landing_id: r.landing_id.trim() || null,
    offer_id: r.offer_id.trim() || null,
    weight: Number.isFinite(r.weight) && r.weight >= 0 ? Math.floor(r.weight) : 100,
    position: Number.isFinite(r.position) && r.position >= 0 ? Math.floor(r.position) : i,
  }));
}

function FlowRowsEditor({
  rows,
  onChange,
  landingCampaignId,
  state,
}: {
  rows: FlowRowEntry[];
  onChange: (next: FlowRowEntry[]) => void;
  landingCampaignId?: string;
  state?: string;
}) {
  const commit = (next: FlowRowEntry[]) => onChange(next);
  return (
    // #1148 D：行布局按**可用宽度**换行（容器查询），不按视口断点——整页编辑器在 768px 仍展开 240px 侧栏，
    // 视口 ≥md 时 `basis-0 flex-1` 把两个关系选择器各压到 ~74px（#323 要求每个目标控件 ≥160px 可读）。
    // 容器 <42rem 时每个目标选择器独占一行（basis-full），足够宽才并排；阈值只与可读宽度有关，不放宽断言。
    // 行内 `items-start`：RelationSelect 在输入框下方还有 Open/New 快捷链接（高度因值而变），
    // 居中对齐会让同一行的输入框基线错开（桌面端实测 11.33px），按顶部对齐后各控件中心同高。
    <div className="@container space-y-2" data-testid="flow-rows-editor">
      {rows.map((row, idx) => (
        <div key={idx} className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 basis-full @2xl:basis-0 @2xl:flex-1">
            <RelationSelect
              label={`Row ${idx + 1} landing`}
              entity="landings"
              value={row.landing_id}
              campaignId={landingCampaignId}
              state={state}
              emptyLabel="— (inherit flow) —"
              onChange={(landing_id) => commit(rows.map((r, i) => (i === idx ? { ...r, landing_id } : r)))}
            />
          </div>
          <div className="min-w-0 basis-full @2xl:basis-0 @2xl:flex-1">
            <RelationSelect
              label={`Row ${idx + 1} offer`}
              entity="offers"
              state={state}
              value={row.offer_id}
              emptyLabel="— (inherit flow) —"
              onChange={(offer_id) => commit(rows.map((r, i) => (i === idx ? { ...r, offer_id } : r)))}
            />
          </div>
          <TextInput
            aria-label={`Row ${idx + 1} weight`}
            type="number"
            min={0}
            max={10000}
            className="w-20"
            value={row.weight}
            onChange={(e) =>
              commit(rows.map((r, i) => (i === idx ? { ...r, weight: Number(e.currentTarget.value) } : r)))
            }
          />
          <TextInput
            aria-label={`Row ${idx + 1} position`}
            type="number"
            min={0}
            max={10000}
            className="w-20"
            value={row.position}
            onChange={(e) =>
              commit(rows.map((r, i) => (i === idx ? { ...r, position: Number(e.currentTarget.value) } : r)))
            }
          />
          <Button
            type="button"
            variant="default"
            aria-label={`Remove row ${idx + 1}`}
            onClick={() => commit(rows.filter((_, i) => i !== idx))}
          >
            Remove
          </Button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="default"
          aria-label="Add rotation row"
          onClick={() => commit([...rows, { landing_id: "", offer_id: "", weight: 100, position: rows.length }])}
        >
          Add row
        </Button>
        {/* #138 Equalize：全部行权重均分（floor(100/n)，余数不回填——相对权重语义下无损）。 */}
        {rows.length > 1 && (
          <Button
            type="button"
            variant="default"
            aria-label="Equalize weights"
            data-testid="flow-rows-equalize"
            onClick={() => {
              const w = Math.floor(100 / rows.length);
              commit(rows.map((r, i) => ({ ...r, weight: w, position: i })));
            }}
          >
            Equalize
          </Button>
        )}
      </div>
      <p className="text-xs text-[var(--tc-muted)]">
        Weight is relative (rows need not sum to 100). All-zero weights fall back to the flow's top-level offer /
        landing.
      </p>
    </div>
  );
}

function LandingZipPanel({ id, html }: { id: string; html: string }) {
  const zipQ = useQuery({ queryKey: ["landing-zip", id], queryFn: () => getLandingZip(id), retry: false });
  const [clientError, setClientError] = useState("");
  const [preview, setPreview] = useState(false);
  const upload = useMutation({
    mutationFn: (file: File) => uploadLandingZip(id, file),
    onSuccess: () => void zipQ.refetch(),
  });

  const pick = (file: File | undefined) => {
    setClientError("");
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) return setClientError("Only .zip archives are accepted.");
    if (file.size === 0 || file.size > MAX_ZIP_BYTES) return setClientError("ZIP size must be 1 byte..5 MiB.");
    upload.mutate(file);
  };

  return (
    <section data-testid="landing-zip-panel" className="mt-5 space-y-2 border-t border-[var(--tc-border)] pt-4">
      <h2 className="text-sm font-medium">ZIP package</h2>
      <p className="text-xs text-[var(--tc-muted)]">
        Upload a .zip package (max 5 MiB). The archive is stored as-is and is not extracted.
      </p>
      <input
        type="file"
        accept=".zip,application/zip"
        aria-label="Landing ZIP"
        disabled={upload.isPending}
        onChange={(e) => pick(e.target.files?.[0])}
        className="text-sm"
      />
      {(clientError || upload.error) && (
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {clientError || (upload.error as Error).message}
        </p>
      )}
      {zipQ.data && (
        <p className="text-xs text-[var(--tc-muted)]" data-testid="landing-zip-meta">
          Uploaded: {zipQ.data.name} ({zipQ.data.size} bytes)
        </p>
      )}
      <div>
        <Button
          type="button"
          variant="default"
          disabled={!html.trim()}
          title={html.trim() ? undefined : "Add HTML content to preview"}
          onClick={() => setPreview((v) => !v)}
        >
          {preview ? "Hide preview" : "Preview"}
        </Button>
        {preview && html.trim() && (
          <iframe
            title="Landing preview"
            data-testid="landing-preview"
            sandbox=""
            srcDoc={html}
            className="mt-2 h-[320px] w-full rounded border border-[var(--tc-border)] bg-[var(--tc-surface)]"
          />
        )}
      </div>
    </section>
  );
}

/** Redirect 着陆页的外部 CTA endpoint 说明与复制按钮（fullpage 与 modal 两个分支共用）。 */
function ExternalLandingOfferLink() {
  const [copied, setCopied] = useState(false);
  return (
    <details className="mt-5 space-y-3 rounded border border-[var(--tc-border)] p-4" open>
      <summary className="cursor-pointer text-sm font-medium">External Landing Offer link</summary>
      <p className="text-xs text-[var(--tc-muted)]">
        Forward the single _cta capability to this fixed Tracker CTA endpoint. Do not provide an Offer URL or take the
        tracker origin from query parameters. Keep the no-referrer policy on the external page.
      </p>
      {/* 不再使用横向滚动容器（UX 门禁拦新增溢出）：whitespace-pre-wrap + break-words 已能换行。 */}
      <pre className="whitespace-pre-wrap break-words text-xs" data-testid="external-landing-offer-example">
        {externalLandingOfferExample(window.location.origin)}
      </pre>
      <Button
        type="button"
        variant="default"
        onClick={() => {
          void navigator.clipboard
            .writeText(externalLandingOfferExample(window.location.origin))
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? "Copied" : "Copy Offer link code"}
      </Button>
    </details>
  );
}

function FlowSchemaFields({
  form,
  mode,
  onModeChange,
  onChange,
  rows,
  onRowsChange,
  landingPool,
  offerPool,
  onLandingPoolChange,
  onOfferPoolChange,
  allowLegacyAfter,
  landingCampaignId,
}: {
  form: Record<string, string | number>;
  mode: FlowSchemaMode | null;
  onModeChange: (mode: FlowSchemaMode) => void;
  onChange: (patch: Record<string, string | number>) => void;
  rows: FlowRowEntry[];
  onRowsChange: (rows: FlowRowEntry[]) => void;
  landingPool: FlowPoolEntry[];
  offerPool: FlowPoolEntry[];
  onLandingPoolChange: (rows: FlowPoolEntry[]) => void;
  onOfferPoolChange: (rows: FlowPoolEntry[]) => void;
  allowLegacyAfter?: boolean;
  landingCampaignId?: string;
}) {
  const group = useId();
  const independent = form.landing_offer_mode === "independent";
  const error = flowSchemaFormError(mode, form, window.location.href, { landingPool, offerPool, allowLegacyAfter });
  const runtime = resolveFlowTarget(
    { directUrl: String(form.direct_url ?? ""), actionType: String(form.action_type ?? "") },
    window.location.href,
  );
  return (
    <div className="space-y-4">
      <fieldset className="space-y-2" aria-label="Schema mode">
        <legend className="text-sm font-medium">Schema</legend>
        {(
          [
            ["landings", "Landing pages & offers"],
            ["direct", "Direct URL"],
            ["action", "Action"],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={group}
              value={value}
              checked={mode === value}
              onChange={() => {
                const change = flowSchemaModeChange(form, value);
                onModeChange(value);
                onChange(change.fields);
                if (change.clearRows) onRowsChange([]);
                if (change.clearPools) {
                  onLandingPoolChange([]);
                  onOfferPoolChange([]);
                }
              }}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <p data-testid="flow-mode-help" className="text-xs text-[var(--tc-muted)]">
        Choose one target mode. Switching clears incompatible targets from this unsaved draft. Save or Apply commits the
        change; Cancel keeps the saved configuration.
      </p>
      {error && (
        <p role="alert" data-testid="flow-schema-error" className="text-sm text-[var(--tc-neg)]">
          {error}
          {mode === null &&
            ` Existing click behavior: ${runtime.mode === "direct" ? "Direct URL" : runtime.mode === "action" ? `Action (${schemaActionLabel(runtime.actionType ?? "")})` : "Landing pages & offers"}. Review the saved targets below, then choose one mode to edit. Choosing a mode clears incompatible targets from the draft before saving.`}
        </p>
      )}
      {mode === null && (
        <section
          aria-label="Conflicting target snapshot"
          data-testid="flow-conflict-targets"
          className="space-y-2 rounded border border-[var(--tc-border)] p-3 text-sm"
        >
          <h3 className="font-medium">Current target draft (read-only)</h3>
          <dl className="space-y-2 break-words">
            {form.direct_url && (
              <div>
                <dt className="text-xs text-[var(--tc-muted)]">Direct URL</dt>
                <dd>{String(form.direct_url)}</dd>
              </div>
            )}
            {form.action_type && (
              <div>
                <dt className="text-xs text-[var(--tc-muted)]">Action</dt>
                <dd>{schemaActionLabel(String(form.action_type))}</dd>
                {form.action_payload && <dd className="whitespace-pre-wrap">{String(form.action_payload)}</dd>}
              </div>
            )}
            {(form.offer_id || form.landing_id) && (
              <div>
                <dt className="text-xs text-[var(--tc-muted)]">Default paired targets</dt>
                <dd>
                  Landing: {String(form.landing_id || "none")} · Offer: {String(form.offer_id || "none")}
                </dd>
              </div>
            )}
            <div>
              <dt className="text-xs text-[var(--tc-muted)]">Allocation / Offer selection</dt>
              <dd>
                {independent ? "Independent pools" : "Paired rows"} · {String(form.offer_selection || "before_click")}
              </dd>
            </div>
          </dl>
          {rows.length > 0 && (
            <div>
              <p className="text-xs text-[var(--tc-muted)]">Paired rows</p>
              <ul className="list-inside list-disc">
                {rows.map((row, index) => (
                  <li key={index}>
                    Landing: {row.landing_id || "none"} · Offer: {row.offer_id || "none"} · Weight: {row.weight} ·
                    Position: {row.position}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(
            [
              ["Landing pool", landingPool],
              ["Offer pool", offerPool],
            ] as const
          ).map(([label, entries]) =>
            entries.length ? (
              <div key={label}>
                <p className="text-xs text-[var(--tc-muted)]">{label}</p>
                <ul className="list-inside list-disc">
                  {entries.map((row, index) => (
                    <li key={index}>
                      {row.target} · Weight: {row.weight} · Position: {row.position}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
        </section>
      )}
      {mode === "landings" && (
        <>
          <label className="block space-y-2 text-sm">
            <span>Landing and Offer allocation</span>
            <NativeSelect
              aria-label="Landing and Offer allocation"
              data={[
                { value: "paired", label: "Paired rows (existing behavior)" },
                { value: "independent", label: "Independent pools" },
              ]}
              value={independent ? "independent" : "paired"}
              onChange={(event) => {
                const next = event.currentTarget.value === "independent" ? "independent" : "paired";
                onChange(flowAllocationChange(next));
                onRowsChange([]);
                onLandingPoolChange([]);
                onOfferPoolChange([]);
              }}
            />
          </label>
          <p className="text-xs text-[var(--tc-muted)]">
            Changing allocation clears the previous target sets and starts an inactive draft. Configure its targets
            before activating it.
          </p>
          {independent ? (
            <>
              <p role="status" className="text-sm text-[var(--tc-muted)]">
                Landing pages require local HTML with an explicit {`<a href="{offer}">`} link. Leave the Landing pool
                empty to go directly to an Offer.
              </p>
              <FlowPoolEditor
                label="Landing"
                rows={landingPool}
                onChange={onLandingPoolChange}
                state={form.state === "active" ? "active" : undefined}
              />
              <FlowPoolEditor
                label="Offer"
                rows={offerPool}
                onChange={onOfferPoolChange}
                state={form.state === "active" ? "active" : undefined}
              />
            </>
          ) : (
            <>
              <fieldset
                className="space-y-3 rounded border border-[var(--tc-border)] p-3"
                aria-label="Default paired targets"
              >
                <legend className="px-1 text-sm font-medium">Default targets</legend>
                <label className="block space-y-2 text-sm">
                  <span>Offer</span>
                  <RelationSelect
                    label="Offer"
                    entity="offers"
                    testId="new-flow-offer-select"
                    value={String(form.offer_id ?? "")}
                    state={form.state === "active" ? "active" : undefined}
                    onChange={(offer_id) => onChange({ offer_id })}
                  />
                </label>
                <label className="block space-y-2 text-sm">
                  <span>Landing</span>
                  <RelationSelect
                    label="Landing"
                    entity="landings"
                    testId="new-flow-landing-select"
                    value={String(form.landing_id ?? "")}
                    campaignId={landingCampaignId}
                    state={form.state === "active" ? "active" : undefined}
                    onChange={(landing_id) => onChange({ landing_id })}
                  />
                </label>
                <p className="text-xs text-[var(--tc-muted)]">
                  Rotation rows use their own targets first, then these defaults. An empty Landing sends traffic
                  directly to the Offer. Active Flows require active targets.
                </p>
              </fieldset>
              <FlowRowsEditor
                rows={rows}
                onChange={onRowsChange}
                landingCampaignId={landingCampaignId}
                state={form.state === "active" ? "active" : undefined}
              />
            </>
          )}
          <label className="block space-y-2 text-sm">
            <span>Offer selection</span>
            <NativeSelect
              aria-label="Offer selection"
              data={[
                { value: "before_click", label: "Before Click" },
                {
                  value: "after_click",
                  label: `After Click${independent ? "" : " (requires independent pools)"}`,
                  disabled: !independent,
                },
              ]}
              value={String(form.offer_selection ?? "before_click")}
              onChange={(e) => onChange({ offer_selection: e.currentTarget.value })}
            />
          </label>
          {form.offer_selection === "after_click" && !independent && (
            <p className="text-xs text-[var(--tc-muted)]">
              This paired configuration selects the Offer before the landing page. Use independent pools for After Click
              selection.
            </p>
          )}
        </>
      )}
      {mode === "direct" && (
        <label className="block space-y-2 text-sm">
          <span>Direct URL</span>
          <TextInput
            aria-label="Direct URL"
            data-testid="flow-direct-url"
            placeholder="https://…"
            value={String(form.direct_url ?? "")}
            onChange={(e) => onChange({ direct_url: e.currentTarget.value })}
          />
        </label>
      )}
      {mode === "action" && (
        <>
          <label className="block space-y-2 text-sm">
            <span>Action type</span>
            <NativeSelect
              aria-label="Action type"
              data-testid="flow-action-type"
              data={[
                { value: "", label: "Choose an Action" },
                ...FLOW_ACTION_TYPES.map((value) => ({ value, label: schemaActionLabel(value) })),
              ]}
              value={String(form.action_type ?? "")}
              onChange={(e) => onChange({ action_type: e.currentTarget.value, action_payload: "" })}
            />
          </label>
          {form.action_type === "send_to_campaign" && (
            <div className="space-y-2 text-sm">
              <label className="block space-y-2">
                <span>Target Campaign</span>
                <RelationSelect
                  label="Target Campaign"
                  entity="campaigns"
                  testId="flow-target-campaign"
                  value={String(form.action_payload ?? "").trim()}
                  state="active"
                  excludeIds={[String(form.campaign_id ?? "")]}
                  emptyLabel="Choose a target Campaign"
                  onChange={(action_payload) => onChange({ action_payload })}
                />
              </label>
              <span className="block text-xs text-[var(--tc-muted)]">
                Continue in an active Campaign while retaining the original traffic parameters.
              </span>
            </div>
          )}
          {["show_text", "show_html"].includes(String(form.action_type)) && (
            <label className="block space-y-2 text-sm">
              <span>Action payload</span>
              <Textarea
                aria-label="Action payload"
                data-testid="flow-action-payload"
                rows={4}
                value={String(form.action_payload ?? "")}
                onChange={(e) => onChange({ action_payload: e.currentTarget.value })}
              />
            </label>
          )}
        </>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer" data-testid="advanced-legacy-delivery-toggle">
          Advanced legacy delivery
        </summary>
        <p className="my-2 text-xs text-[var(--tc-muted)]">
          Historical delivery metadata is preserved separately from the Schema mode.
        </p>
        <label className="block space-y-2">
          <span>Legacy delivery</span>
          <NativeSelect
            aria-label="Legacy delivery"
            data={["redirect", "preload", "action"].map((value) => ({ value, label: value }))}
            value={String(form.schema_type ?? "redirect")}
            onChange={(e) => onChange({ schema_type: e.currentTarget.value })}
          />
        </label>
      </details>
    </div>
  );
}

interface FlowForm {
  name: string;
  state: string;
  landing_offer_mode: string;
  is_default: number;
  offer_id: string;
  landing_id: string;
  position: number;
  collect_clicks: number;
  schema_type: string;
  offer_selection: string;
  direct_url: string;
  action_type: string;
  action_payload: string;
  filters: string;
  monitoring: number;
  notes: string;
}
const EMPTY_FLOW: FlowForm = {
  name: "",
  state: "active",
  landing_offer_mode: "paired",
  is_default: 0,
  offer_id: "",
  landing_id: "",
  position: 0,
  collect_clicks: 1,
  schema_type: "redirect",
  offer_selection: "before_click",
  direct_url: "",
  action_type: "",
  action_payload: "",
  filters: "",
  monitoring: 0,
  notes: "",
};

// #105：Flows 面板运营统计范围 → 小时数（since 走 report.ts 的 sinceFromHours，
// PERF1 5 分钟分桶，同一窗口共享后端 KV 缓存键，避免每次 refetch 打穿缓存）。
type FlowStatsRange = "24h" | "7d" | "30d";
const FLOW_STATS_HOURS: Record<FlowStatsRange, number> = { "24h": 24, "7d": 24 * 7, "30d": 24 * 30 };

function EditorTabButton({
  label,
  active,
  count,
  onClick,
}: {
  label: string;
  active: boolean;
  count?: FlowCountState;
  onClick: () => void;
}) {
  const descriptionId = useId();
  const display = count && (label === "Filters" || label === "Monitoring") ? flowTabCount(label, count) : undefined;
  return (
    <>
      <button
        type="button"
        aria-label={display ? label : undefined}
        aria-describedby={display ? descriptionId : undefined}
        aria-pressed={active}
        className={`-mb-px border-b-2 px-1 pb-2 text-sm ${
          active ? "border-[var(--tc-text)] text-[var(--tc-text)]" : "border-transparent text-[var(--tc-muted)]"
        }`}
        onClick={onClick}
      >
        {display?.text ?? label}
      </button>
      {display && (
        <span id={descriptionId} className="sr-only">
          {display.description}
        </span>
      )}
    </>
  );
}

// flows 归档 409：服务端带回 referencedBy（仍被这些 Campaign 关联）——提示先 detach，
// 而不是把用户丢在只有一句 "failed" 的死路。文案/归一已抽到 lib/entity-feedback.ts。

// react-hooks/purity 要求渲染期不直接调 Date.now()；包一层模块函数绕过编译器对调用点的静态判定。
const nowMs = () => Date.now();

/**
 * #612/C05：整棵编辑树唯一的路由离开守卫。仅由非内嵌（顶层）EntityEditor 实例渲染；
 * 内嵌 Flow 实例（embedded）不注册 useBlocker，避免 react-router「只询问最后注册的 blocker」
 * 让内层实例的 false 判定遮蔽父级脏状态。shouldBlock 使用组合谓词 shouldBlockNavigation(next)，
 * 仅当「某实例 dirty 且本次导航会离开其编辑树」才拦截（同页 ?flow 子编辑器切换不误问，
 * 干净子关闭/保存回父不误问）；确认弹窗也只在唯一组件内出现。
 */
function SingleLeaveBlocker() {
  const { t } = useTranslation();
  // #1540/F-UX-02：接入 #1546 共享 useUnsavedChangesGuard——SPA 路由拦截（编辑树组合谓词）
  // + beforeunload（刷新/关闭标签）双出口；编辑树任一实例 dirty 即触发，保存/删除成功后立即静默。
  const leaveGuard = useUnsavedChangesGuard({
    dirty: false,
    shouldBlock: (next) => shouldBlockNavigation(next),
    isDirty: anyLeaveDirty,
    title: t("editor.leave.title"),
    message: t("editor.leave.message"),
    confirmLabel: t("editor.leave.discard"),
    cancelLabel: t("editor.leave.cancel"),
  });
  return <ConfirmDialog {...leaveGuard.confirmProps} />;
}

/**
 * `recordId` / `returnTo` 只在「从 Campaign 页内打开共享 Flow 编辑器」（D1）时传入：
 * 同一个组件既渲染 `flows/:id` 深链，也渲染 Campaign 页里的 `?flow=<id>` 覆盖层。
 * 覆盖层归属的是 Campaign 路由，`useParams()` 拿到的是 campaign id，因此显式传 Flow id。
 */
interface EntityEditorProps {
  name: EntityName;
  recordId?: string;
  returnTo?: string;
  /** Campaign 页内嵌的 Flow 编辑器不单独注册离开守卫。 */
  embedded?: boolean;
}

const ENTITY_LOG_FILTER_FIELD: Partial<Record<EntityName, string>> = {
  campaigns: "campaignId",
  flows: "flowId",
  offers: "offerId",
  landings: "landingId",
  sources: "sourceId",
};

function entityClicksLogUrl(name: EntityName, id: string | undefined): string | null {
  const field = ENTITY_LOG_FILTER_FIELD[name];
  if (!field || !id) return null;
  const filters = JSON.stringify([{ field, operator: "EQUALS", values: [id] }]);
  return `/reports/clicks?filters=${encodeURIComponent(filters)}`;
}

/** #1148 页面布局统一化：这些对象实体在 /:name/new 与 /:name/:id 渲染整页编辑器（保留左侧导航），
 *  取代 800px 居中弹窗；campaigns（自带整页分栏）暂不并入。
 *  offers/landings/flows 各自通过 editor==="fullpage" / "landing" 分支提前 return、永不进入下方 modal 分支；
 *  本 Set（E3 布局单一真相）仅为实际生效的 sources/networks/domains/groups。 */
const PAGE_EDITOR_ENTITIES: ReadonlySet<string> = new Set(["networks", "sources", "groups", "domains"]);

export default function EntityEditor(props: EntityEditorProps) {
  // #1540/F-EDITOR-03：对象身份（实体名 + 记录 id + Offer 会话身份）作 key——同一路由实例内
  // `/offers/1 → /offers/2` 改变 id 时整棵编辑体重建，重置 seenQData/表单/dirty 基线/子编辑器状态，
  // 避免旧对象数据被保存到新对象；#614-C21 的 Offer 身份隔离继续叠加。
  const { id: routeId } = useParams();
  const offersIdentity = props.name === "offers" ? sessionIdentity() : "";
  const identityKey = `${props.name}:${props.recordId ?? routeId ?? "new"}:${offersIdentity}`;
  return <EntityEditorBody key={identityKey} {...props} />;
}

function EntityEditorBody({ name, recordId, returnTo, embedded }: EntityEditorProps) {
  const { t } = useTranslation();
  const help = useHelp();
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  // #881 Phase2：新建/编辑/删除/克隆等操作结果的统一 notifications 反馈（成功/失败三态，失败可重试可读）。
  const { feedback } = useEntityEditor(config.singular);
  const { id: routeId } = useParams();
  const id = recordId ?? routeId;
  const [searchParams, setSearchParams] = useSearchParams();
  // D1：Campaign 页用 ?flow=<id> 在页内打开共享 Flow 编辑器；退出时丢掉该参数回到 Campaign 本身。
  const flowOverlayId = name === "campaigns" ? searchParams.get("flow") : null;
  const openFlowEditor = (flowId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("flow", flowId);
    setSearchParams(next);
  };
  const isNew = !id || id === "new";
  // D1：Campaign 页可以叠一层 Flow 编辑器，两个 <form> 不能共用 id/`form=` 目标
  // （HTML 的 form 属性只认文档里第一个同 id 表单，会串到下层 Campaign 表单）。
  const formId = `entity-form-${useId()}`;
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const { me: sessionMe, loaded: meLoaded } = useMe();
  // #614-C21：Offer 直达编辑器（/offers/new、/offers/<id>）读写边界——详情/表单仅当前会话可读时渲染，
  // 身份键隔离实体缓存（同文档切换 A→B 不显示 A 快照，晚回执不窜）；写入口 offers:write、fail-closed；
  // 提交时另核当前身份，拒绝用旧授权结论配上新凭据。仅 offers，Campaign/Flow 行为不变。
  const offersReadable = name !== "offers" || (meLoaded && canRead(sessionMe, "offers"));
  const offersWritable = name !== "offers" || (meLoaded && canWrite(sessionMe, "offers"));
  const offersBlocked = name === "offers" && !offersWritable;
  const offersIdentity = name === "offers" ? sessionIdentity() : undefined;

  const q = useQuery({
    queryKey: queryKeys.entities.detail(name, id!, offersIdentity),
    queryFn: () => {
      if (name === "offers" && (!offersReadable || offersIdentity !== sessionIdentity()))
        throw new Error("offers read permission required");
      return getEntity(name, id!);
    },
    enabled: !isNew && offersReadable,
    retry: false,
  });

  const [form, setForm] = useState<Record<string, string | number>>(() => rowToForm(config));
  // #612/C05：未保存离开保护。formRef/cleanMirror 保存「初始/最近加载/成功保存」快照——
  // ref 只在事件处理器（保存/删除成功）或 effect 中读写；渲染期加载以 setPendingClean 过渡，
  // effect 内一次性落盘 mirror（不 setState 清理，避免级联渲染），保证导航瞬间 blocker 同步判定。
  const formRef = useRef<Record<string, string | number>>(form);
  const cleanMirror = useRef<string>(JSON.stringify(rowToForm(config)));
  const [pendingClean, setPendingClean] = useState<string | null>(null);
  const markCleanSnapshot = (value: string) => {
    cleanMirror.current = value;
  };
  // 成功基线绑定「提交瞬间的表单/Flow 载荷」而非响应时闭包（#612 预审：慢保存期间继续编辑，
  // 完成后新值应保持 dirty；服务端保存的是提交时的旧值）。payload 快照见 flowPayload 区域。
  const submittedFormSnapshot = useRef<string>("");
  useEffect(() => {
    if (pendingClean !== null) cleanMirror.current = pendingClean;
    // 一次性消费：pendingClean 随后不再变化（值保留但不再触发重新写）。
  }, [pendingClean]);
  useEffect(() => {
    formRef.current = form;
  }, [form]);
  // #1540/F-EDITOR-04：当前 Tab 进入 URL（?tab=），刷新/深链/浏览器后退可恢复；首 Tab 不写参数保持 URL 干净。
  const editorTabs = ui.tabs;
  const tabFromUrl = (raw: string | null) => (raw && editorTabs?.includes(raw) ? raw : (editorTabs?.[0] ?? ""));
  const [requestedTab, setTab] = useState(() => tabFromUrl(searchParams.get("tab")));
  const [seenTabParam, setSeenTabParam] = useState<string | null>(searchParams.get("tab"));
  const tabParam = searchParams.get("tab");
  if (seenTabParam !== tabParam) {
    setSeenTabParam(tabParam);
    setTab(tabFromUrl(tabParam));
  }
  const changeTab = (next: string) => {
    setTab(next);
    const params = new URLSearchParams(searchParams);
    if (next === (editorTabs?.[0] ?? "")) params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params);
  };
  const flowType = flowTypeForm(form.is_default, requestedTab);
  const tab = name === "flows" ? flowType.effectiveTab : requestedTab;
  const [copied, setCopied] = useState(false);
  // #71：tracking method 切换（链接签发期 UI 语义，不持久化）。
  const [trackingMethod, setTrackingMethod] = useState<"js" | "code">("js");
  const [landingRulesOpen, setLandingRulesOpen] = useState(false);
  const [landingMetaOpen, setLandingMetaOpen] = useState(true);
  const [landingModeOverride, setLandingModeOverride] = useState<LandingContentMode | null>(null);
  const [flowOpen, setFlowOpen] = useState(false);
  // Attach 选择器（共享 Flow 关联到当前 Campaign）与逐行关联编辑的进行中标记。
  const [attachOpen, setAttachOpen] = useState(false);
  // #1540/F-MODAL-02：MAB 弹窗打开态纳入 Campaign 的 Escape 排除，避免一次 Esc 既关弹窗又离开 Campaign。
  const [mabOpen, setMabOpen] = useState(false);
  const [associationBusy, setAssociationBusy] = useState<string | null>(null);
  const [editorConfirm, setEditorConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    tone?: "default" | "danger";
    onConfirm: () => void;
  } | null>(null);
  const [associationReset, setAssociationReset] = useState(0);
  const [favouriteFlowsOnly, setFavouriteFlowsOnly] = useState(false);
  const [flowForm, setFlowForm] = useState<FlowForm>(EMPTY_FLOW);
  const [filterDraftCount, setFilterDraftCount] = useState<FlowFilterDraftCount>();
  const [newFilterDraftCount, setNewFilterDraftCount] = useState<FlowFilterDraftCount>();
  const [requestedFlowTab, setFlowTab] = useState("Main");
  const newFlowType = flowTypeForm(flowForm.is_default, requestedFlowTab);
  const flowTab = newFlowType.effectiveTab;
  const [newFlowMode, setNewFlowMode] = useState<FlowSchemaMode>("landings");
  const [newFlowRows, setNewFlowRows] = useState<FlowRowEntry[]>([]);
  const [newLandingPool, setNewLandingPool] = useState<FlowPoolEntry[]>([]);
  const [newOfferPool, setNewOfferPool] = useState<FlowPoolEntry[]>([]);
  const [monitoringDrafts, setMonitoringDrafts] = useState<MonitoringDraft[]>([]);
  const [validateMonitoring, setValidateMonitoring] = useState(false);
  // #1540/F-MODAL-03：Create Flow 内联模态的业务草稿（form/rows/pools/monitoring/mode）计入编辑树 dirty，
  // 关闭（Esc/遮罩/X/Cancel）、浏览器后退、刷新/关闭标签均走受保护路径。
  const inlineFlowDirty =
    flowOpen &&
    inlineFlowDraftDirty({
      flowForm: flowForm as unknown as Record<string, unknown>,
      baselineForm: EMPTY_FLOW as unknown as Record<string, unknown>,
      newFlowRows,
      newLandingPool,
      newOfferPool,
      monitoringDrafts,
      newFlowMode,
    });
  // #105：Flows 面板运营统计时间范围（AE 按 flowId 聚合）。
  const [statsRange, setStatsRange] = useState<FlowStatsRange>("24h");
  const [progressionFlowId, setProgressionFlowId] = useState<string | null>(null);
  const [progressionMoment, setProgressionMoment] = useState(() => Date.now());
  // #105 评审：行级动作（Clone/Archive）失败须有反馈，否则超长名等 400 会静默失败。
  const [flowActionError, setFlowActionError] = useState("");
  // #104-S1：多行 rotation 行编辑态（仅 flows 编辑页使用；保存随 body.rows 提交）。
  const [schemaRows, setSchemaRows] = useState<FlowRowEntry[]>([]);
  const [schemaMode, setSchemaMode] = useState<FlowSchemaMode | null>("landings");
  const [landingPool, setLandingPool] = useState<FlowPoolEntry[]>([]);
  const [offerPool, setOfferPool] = useState<FlowPoolEntry[]>([]);
  const [schemaRevision, setSchemaRevision] = useState<string>();
  const [runtimeRevision, setRuntimeRevision] = useState<string>();
  const [schemaLoadError, setSchemaLoadError] = useState("");
  const [schemaTransferError, setSchemaTransferError] = useState("");
  const [monitoringFlowChanged, setMonitoringFlowChanged] = useState(false);

  // #612/C05：Flow 编辑树的 rows/pools/monitoring 草稿同样计入脏（不只 form 字段）。
  // payloadClean 与 cleanMirror 同机制：渲染期以 state 过渡，事件/effect 内写 ref。
  // #612：Flow 载荷脏签名只取业务值（rows/pools/monitoring 表单内容）——
  // monitoring 草稿的随机 UI key 不能参与成功/脏比较，否则恢复或重渲染会造成成功后误弹。
  const flowPayloadNow = JSON.stringify({
    schemaRows,
    schemaMode,
    landingPool,
    offerPool,
    monitoringDrafts: monitoringDrafts.map((draft) => draft.form),
  });
  const flowPayloadNowRef = useRef(flowPayloadNow);
  const flowPayloadCleanRef = useRef(flowPayloadNow);
  const [pendingPayloadClean, setPendingPayloadClean] = useState<string | null>(null);
  // 提交瞬间的 Flow 载荷快照：成功基线 = 提交时的 payload，而非响应时最新值（慢保存期间改行/池仍 dirty）。
  const submittedPayloadSnapshot = useRef<string>("");
  // 恢复派生基线（由 restoreCreationDraft 计算）：fresh 提交中 lib 写入 recovery → 恢复分支重建表单/rows/pools；
  // 成功回调必须用与「已提交载荷」一致的派生基线，否则提交快照与重建后的 form 键值差异会造成成功后误脏。
  const [pendingRecoveryBaseline, setPendingRecoveryBaseline] = useState<{ form: string; payload: string } | null>(
    null,
  );
  const recoveryBaselineRef = useRef<{ form: string; payload: string } | null>(null);
  useEffect(() => {
    if (pendingRecoveryBaseline !== null) recoveryBaselineRef.current = pendingRecoveryBaseline;
  }, [pendingRecoveryBaseline]);
  const markSubmitted = (value: Record<string, string | number>) => {
    submittedFormSnapshot.current = JSON.stringify(value);
    submittedPayloadSnapshot.current = flowPayloadNowRef.current;
  };
  useEffect(() => {
    flowPayloadNowRef.current = flowPayloadNow;
  }, [flowPayloadNow]);
  useEffect(() => {
    if (pendingPayloadClean !== null) flowPayloadCleanRef.current = pendingPayloadClean;
    // 一次性消费（同 pendingClean）。
  }, [pendingPayloadClean]);
  // #69：Domains 批量创建——"Add more" 追加 hostname 行；提交时前端循环逐条 POST。
  // 每行带稳定 id（React key 同 id）：删除/插入不改变其他行身份，提交快照按 id+原值匹配。
  const [moreHosts, setMoreHosts] = useState<Array<{ id: string; value: string }>>([]);
  // 批量提交进行中标记：防止 pending 期间重复提交（#612 慢保存保证）。
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchResult, setBatchResult] = useState<{
    created: string[];
    failed: Array<{ hostname: string; reason: string }>;
  } | null>(null);
  const landingRefsQ = useQuery({
    queryKey: ["landing", id, "references"],
    queryFn: () =>
      apiFetch<{
        ok: boolean;
        references: Array<{
          flow_id: number;
          flow_name: string;
          campaign_id: number | null;
          campaign_name: string | null;
        }>;
      }>(`/api/admin/landings/${encodeURIComponent(id!)}/references`),
    enabled: name === "landings" && !isNew && Boolean(id),
    staleTime: 30_000,
  });

  // Domains 批量「全部为空」：主域名与追加行均无有效值时前端拒绝提交（按钮 disabled + submit 防御）。
  const domainsBatchEmpty =
    name === "domains" &&
    isNew &&
    !String(form.hostname ?? "").trim() &&
    !moreHosts.some((row) => row.value.trim() !== "");
  // 组合守卫：顶层与内嵌实例都注册；SingleLeaveBlocker 按 nextLocation 评估——
  // 仅当「本实例 dirty 且导航离开其编辑树」才拦截（打开/切换同页 ?flow 子编辑器、干净子关闭回父不误问）。
  useEffect(() => {
    const currentSearch = new URLSearchParams(location.search);
    return registerEditTreeGuard({
      isDirty: () =>
        JSON.stringify(formRef.current) !== cleanMirror.current ||
        (name === "flows" && flowPayloadNowRef.current !== flowPayloadCleanRef.current) ||
        // 批量域名追加：仅「非空有效草稿」计入脏——空白追加 UI 行不误报。
        (name === "domains" && moreHosts.some((row) => row.value.trim() !== "")) ||
        // #1540/F-MODAL-03：Create Flow 内联模态草稿未应用同样算未保存（含浏览器后退/刷新/关标签）。
        (name === "campaigns" && inlineFlowDirty),
      stillEditing: (next) =>
        next.pathname === location.pathname &&
        (name !== "flows" || new URLSearchParams(next.search).get("flow") === currentSearch.get("flow")),
    });
  }, [name, location.pathname, location.search, moreHosts, inlineFlowDirty]);

  // #84：查询返回载入表单——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  // seenQData 初值 null=未捕获：从缓存已加载的列表页打开时首渲染 q.data 即 truthy，
  // 差异比较须以「捕获状态」为前提（初值捕获则条件恒不成立）。
  const [seenQData, setSeenQData] = useState<unknown>(null);
  if (q.isSuccess && !q.isFetching && q.data && seenQData === null) {
    setSeenQData(q.data);
    setForm(rowToForm(config, q.data));
    setPendingClean(JSON.stringify(rowToForm(config, q.data)));
    // #104-S1：flows 编辑回显多行 rotation 行（GET /:id 附带 schema_rows）。
    const rd = q.data as Record<string, unknown>;
    if (name === "flows") {
      setFilterDraftCount(undefined);
      setMonitoringFlowChanged(false);
      setSchemaLoadError("");
      setForm({ ...rowToForm(config, q.data), landing_offer_mode: String(rd.landing_offer_mode ?? "paired") });
      setPendingClean(
        JSON.stringify({ ...rowToForm(config, q.data), landing_offer_mode: String(rd.landing_offer_mode ?? "paired") }),
      );
      if (rd.landing_offer_mode != null && !["paired", "independent"].includes(String(rd.landing_offer_mode)))
        setSchemaLoadError("Unknown Landing and Offer allocation. Reload the Flow before saving.");
      setSchemaRevision(typeof rd.schema_revision === "string" ? rd.schema_revision : undefined);
      setRuntimeRevision(typeof rd.runtime_revision === "string" ? rd.runtime_revision : undefined);
      if (rd.landing_offer_mode === "independent" && (typeof rd.schema_revision !== "string" || !rd.schema_revision))
        setSchemaLoadError("The Flow schema revision is unavailable. Reopen the latest Flow before saving.");
      try {
        setLandingPool(
          parseFlowPool(rd.landing_pool ?? (rd.landing_offer_mode === "independent" ? undefined : []), "landing_id"),
        );
        setOfferPool(
          parseFlowPool(rd.offer_pool ?? (rd.landing_offer_mode === "independent" ? undefined : []), "offer_id"),
        );
      } catch (error) {
        setSchemaLoadError((error as Error).message);
      }
      const rows = Array.isArray(rd.schema_rows) ? parseFlowRows(rd.schema_rows) : [];
      setSchemaRows(rows);
      setSchemaMode(flowSchemaFormMode(rd, rows));
      // #612：加载完成即把当前 rows/pools/monitoring 视为干净基线（渲染期 setState，不碰 ref；
      // independent 缺池时以受控空数组兜底，不把解析异常变成渲染崩溃）。
      const safePool = (raw: unknown, key: "landing_id" | "offer_id"): FlowPoolEntry[] => {
        try {
          return parseFlowPool(raw, key);
        } catch {
          return [];
        }
      };
      setPendingPayloadClean(
        JSON.stringify({
          schemaRows: rows,
          schemaMode: flowSchemaFormMode(rd, rows),
          landingPool: rd.landing_offer_mode === "independent" ? safePool(rd.landing_pool, "landing_id") : [],
          offerPool: rd.landing_offer_mode === "independent" ? safePool(rd.offer_pool, "offer_id") : [],
          monitoringDrafts: [],
        }),
      );
    }
  }

  const monitoringTasks = useFlowMonitoringTasks(
    name === "flows" && !isNew ? id : undefined,
    name === "flows" && !isNew && seenQData !== null && !q.isError,
  );
  const savedFilterCount: FlowCountState =
    !isNew && seenQData === null
      ? { status: q.isError ? "error" : "loading" }
      : flowFilterCount(String(form.filters ?? ""), filterDraftCount);
  const savedMonitoringCount: FlowCountState = isNew
    ? { status: "known", count: monitoringDrafts.length }
    : q.isError
      ? { status: "error" }
      : flowMonitoringCount(monitoringTasks);
  const newFilterCount = flowFilterCount(flowForm.filters, newFilterDraftCount);

  const resetInlineFlow = () => {
    setFlowOpen(false);
    setFlowForm(EMPTY_FLOW);
    setNewFilterDraftCount(undefined);
    setNewFlowRows([]);
    setNewLandingPool([]);
    setNewOfferPool([]);
    setNewFlowMode("landings");
    setFlowTab("Main");
    setMonitoringDrafts([]);
    setValidateMonitoring(false);
  };
  const creation = useFlowCreation(
    name === "flows" && isNew ? "standalone" : name === "campaigns" && !isNew ? `inline:${id}` : null,
    () => {
      // #612：成功基线必须与「已提交载荷」一致——
      // ① fresh 提交中 lib 写入 recovery → 恢复分支重建表单/rows/pools：当前表单等于派生基线时按派生基线 clean。
      // ② 普通保存（未重建）：当前表单等于提交瞬间快照时按提交快照 clean。
      // ③ 两者都不匹配（慢保存期间用户又编辑/差异）：不标 clean，保留未保存保护与确认。
      // ④ Campaign 内嵌 Flow 新建成功：不清父 Campaign 脏态（name=campaigns 不进本分支）。
      if (name === "flows") {
        const currentForm = JSON.stringify(formRef.current);
        const derived = recoveryBaselineRef.current;
        if (derived !== null && derived.form === currentForm) {
          // 同一实际请求的派生载荷才是已保存基线：不能用响应时的 flowPayloadNowRef
          // （请求期间异步导入完成会把 77 当已保存，静默丢掉路由草稿）。
          markCleanSnapshot(derived.form);
          flowPayloadCleanRef.current = derived.payload;
        } else if (submittedFormSnapshot.current !== "" && submittedFormSnapshot.current === currentForm) {
          markCleanSnapshot(submittedFormSnapshot.current);
          flowPayloadCleanRef.current = submittedPayloadSnapshot.current;
        }
      }
      void refreshEntityCache(qc, "flows");
      if (name === "campaigns") resetInlineFlow();
      else navigate(config.path);
    },
  );
  // #1540/F-MODAL-03：Create Flow 的受保护关闭路径——Esc/遮罩/X/Cancel 全部走这里。
  // 创建/恢复请求进行中禁止关闭（避免请求结果与恢复入口被隐藏）；草稿 dirty 时弹确认，干净时直接关闭。
  const flowCloseBlocked = creation.isPending || creation.locked;
  const requestCloseInlineFlow = () => {
    if (flowCloseBlocked) return;
    if (!inlineFlowDirty) {
      resetInlineFlow();
      return;
    }
    setEditorConfirm({
      title: t("editor.createFlow.discardTitle"),
      message: t("editor.createFlow.discardMessage"),
      confirmLabel: t("editor.createFlow.discardConfirm"),
      tone: "danger",
      onConfirm: () => resetInlineFlow(),
    });
  };
  const restoreCreationDraft = (payload: NonNullable<typeof creation.recovery.payload>) => {
    // 防御不完整收据：monitoring/rows/pools 缺省时按空值恢复，不让恢复本身渲染崩溃。
    const tasks = Array.isArray(payload.monitoring_tasks) ? payload.monitoring_tasks : [];
    const drafts = tasks.map((task) => ({ key: crypto.randomUUID(), form: taskToForm(task) }));
    const safeRows = Array.isArray(payload.rows) ? parseFlowRows(payload.rows) : [];
    const safePool = (raw: unknown, key: "landing_id" | "offer_id"): FlowPoolEntry[] => {
      try {
        return parseFlowPool(raw, key);
      } catch {
        return [];
      }
    };
    setMonitoringDrafts(drafts);
    if (name === "campaigns") {
      setFlowForm({
        ...EMPTY_FLOW,
        ...rowToForm(entityConfig("flows"), payload),
        landing_offer_mode: String(payload.landing_offer_mode ?? EMPTY_FLOW.landing_offer_mode),
        is_default: Number(payload.is_default ?? EMPTY_FLOW.is_default),
        position: Number(payload.position ?? EMPTY_FLOW.position),
        collect_clicks: Number(payload.collect_clicks ?? EMPTY_FLOW.collect_clicks),
        monitoring: Number(payload.monitoring ?? EMPTY_FLOW.monitoring),
      } as FlowForm);
      setNewFlowRows(safeRows);
      setNewLandingPool(safePool(payload.landing_pool, "landing_id"));
      setNewOfferPool(safePool(payload.offer_pool, "offer_id"));
      setNewFlowMode(flowSchemaFormMode(payload, safeRows) ?? "landings");
    } else {
      const derivedForm = {
        ...rowToForm(config, payload),
        landing_offer_mode: String(payload.landing_offer_mode ?? "paired"),
      };
      const derivedLandingPool = safePool(payload.landing_pool, "landing_id");
      const derivedOfferPool = safePool(payload.offer_pool, "offer_id");
      const derivedMode = flowSchemaFormMode(payload, safeRows);
      setForm(derivedForm);
      setSchemaRows(safeRows);
      setLandingPool(derivedLandingPool);
      setOfferPool(derivedOfferPool);
      setSchemaMode(derivedMode);
      // 记录恢复派生的成功基线：fresh 提交中 lib 会写入 recovery 并触发本函数重建表单；
      // 成功后只有该派生值与当前表单一致时才算 clean（与已提交载荷对齐）。
      setPendingRecoveryBaseline({
        form: JSON.stringify(derivedForm),
        payload: JSON.stringify({
          schemaRows: safeRows,
          schemaMode: derivedMode,
          landingPool: derivedLandingPool,
          offerPool: derivedOfferPool,
          monitoringDrafts: drafts.map((draft) => draft.form),
        }),
      });
    }
  };
  const [seenRecovery, setSeenRecovery] = useState<unknown>(null);
  // 恢复触发用稳定业务签名（UUID + payload 内容）而非对象引用：payload 引用在重渲染间可能变化，
  // 按引用比较会反复 restore 并生成新随机 UI key（synthetic dirty，成功后误弹）。
  const recoverySignature = creation.recovery.payload
    ? `${String(creation.recovery.payload.create_request_id ?? "")}|${JSON.stringify(creation.recovery.payload)}`
    : null;
  if (creation.recovery.payload && seenRecovery !== recoverySignature) {
    setSeenRecovery(recoverySignature);
    restoreCreationDraft(creation.recovery.payload);
  }
  const validateTaskDrafts = () => {
    setValidateMonitoring(true);
    if (monitoringDrafts.some((draft) => monitoringTaskFormError(draft.form))) {
      if (name === "campaigns") setFlowTab("Monitoring");
      else changeTab("Monitoring");
      return false;
    }
    return true;
  };

  // D1：从 Campaign 页内打开的 Flow 编辑器回到那个 Campaign，而不是 /flows 列表。
  const leaveTo = returnTo ?? config.path;
  const close = () => navigate(leaveTo);
  const inlineFlowDialogRef = useRef<HTMLDivElement>(null);
  const entityModalDialogRef = useRef<HTMLDivElement>(null);
  const entityModalCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (ui.editor !== "campaign") return;
    const onKey = (e: KeyboardEvent) => {
      // 内嵌的 Flow 编辑器 / Create Flow / Attach Flow / MAB / 确认弹窗自己处理 Escape；外层 Campaign 不能抢先跳走。
      if (e.key === "Escape" && !flowOverlayId && !flowOpen && !attachOpen && !mabOpen && !editorConfirm)
        navigate(leaveTo);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ui.editor, navigate, leaveTo, flowOverlayId, flowOpen, attachOpen, mabOpen, editorConfirm]);

  const inlineFlowLayer = useDialogLayer(
    inlineFlowDialogRef,
    () => {
      if (flowOpen) requestCloseInlineFlow();
    },
    undefined,
    flowOpen,
  );
  // #1148 E1（修订）：Escape 语义统一——所有整页/普通编辑器按 Esc 即“关闭并离开”（经 SingleLeaveBlocker 草稿守卫确认）。
  // 内嵌子弹窗（Flow/Create/Attach/日期选择等）各自 useDialogLayer 叠加为更高层并独占 Escape（dialog-layer isTop 判定，
  // 且其 keydown 用 capture 先于本层），所以本层不会抢走嵌套弹窗的 Esc；campaigns 由上方自身 keydown 处理
  // （带 flowOverlayId/flowOpen/attachOpen 守卫）。这样 offers/flows/landings/sources/networks/domains/groups/campaigns
  // 行为一致（e2e entity-dirty-leave 编码的预期）：Esc → leaveTo → 脏时弹确认。
  const entityModalLayer = useDialogLayer(entityModalDialogRef, close, entityModalCloseRef, ui.editor !== "campaign");

  // #1540/F-FORM-03：Campaign Lists 损坏的历史 JSON 在这里显式修复（保留原文，不渲染会静默丢弃规则的表格）。
  // CampaignLists 组件由 #1539 并行修改（F-ENTITY-13 排序错行），本 issue 不触碰该文件以避免合并冲突。
  const blacklistSource = String(form.blacklist ?? "");
  const whitelistSource = String(form.whitelist ?? "");
  const blackListRepair = name === "campaigns" ? parseRulesResult(blacklistSource) : null;
  const whiteListRepair = name === "campaigns" ? parseRulesResult(whitelistSource) : null;
  const listsMalformed =
    blackListRepair !== null && whiteListRepair !== null && (!blackListRepair.ok || !whiteListRepair.ok);
  const listsInvalid =
    name === "campaigns" &&
    (listsMalformed || campaignListsInvalid(blacklistSource, whitelistSource, form.block_redirect ?? ""));

  const poolDraft = {
    landingPool,
    offerPool,
    revision: isNew ? undefined : schemaRevision,
    runtimeRevision: isNew ? undefined : runtimeRevision,
    allowLegacyAfter: q.data?.offer_selection === "after_click",
  };
  const inlinePoolDraft = { landingPool: newLandingPool, offerPool: newOfferPool };
  const schemaError =
    name === "flows" ? schemaLoadError || flowSchemaFormError(schemaMode, form, window.location.href, poolDraft) : "";

  const filterError = name === "flows" ? flowFiltersFormError(String(form.filters ?? ""), form.is_default) : "";
  const routingError = name === "flows" ? flowRoutingFormError(form) : "";
  const flowRulesError = filterError || routingError;
  const inboundError =
    name === "campaigns" || name === "sources" ? inboundAliasesFormError(String(form.inbound_parameters ?? "")) : "";
  const sourceScopeError =
    name === "sources" && !readSourcePostbackScope(form.s2s_statuses ?? "").ok ? "Invalid saved status scope" : "";
  const landingError = name === "landings" ? landingFormError(form, window.location.origin) : "";
  const editorValidationError = schemaError || flowRulesError || inboundError || sourceScopeError || landingError;
  const newFlowRulesError =
    flowFiltersFormError(flowForm.filters, flowForm.is_default) || flowRoutingFormError(flowForm);

  const body = () => {
    if (flowRulesError || inboundError || sourceScopeError || landingError)
      throw new Error(flowRulesError || inboundError || sourceScopeError || landingError);
    const out: Record<string, unknown> = {};
    for (const f of config.fields) {
      if (
        name === "flows" &&
        (["rotation_panel", "monitoring_panel"].includes(f.key) || (!isNew && f.key === "campaign_id"))
      )
        continue;
      out[f.key] = fieldValue(f, form[f.key] ?? "");
    }
    // #104-S1：flows 编辑页始终携带 rows 键（空数组 = 清空行）；其余实体不动。
    if (name === "flows") {
      if (schemaLoadError) throw new Error(schemaLoadError);
      return { ...out, ...flowSchemaPayload(form, flowRowsToJson(schemaRows), schemaMode, poolDraft) };
    }
    // Campaign 自动命名：若用户未手写名称，根据已选流量源、默认 Offer、Flow 或分组自动生成。
    if (name === "campaigns" && !String(out.name ?? "").trim()) {
      const srcId = String(form.default_source_id ?? "").trim();
      const offId = String(form.default_offer_id ?? "").trim();
      const srcRow = srcId ? readEntityDetail<Record<string, unknown>>(qc, "sources", srcId) : undefined;
      const offRow = offId
        ? readEntityDetail<Record<string, unknown>>(qc, "offers", offId, sessionIdentity())
        : undefined;
      const autoName = buildAutoCampaignName({
        sourceName: typeof srcRow?.name === "string" ? srcRow.name : undefined,
        offerName: typeof offRow?.name === "string" ? offRow.name : undefined,
        groupName: typeof form.group_name === "string" ? form.group_name : undefined,
        flowNames: campaignFlows.map((fl) => (typeof fl.name === "string" ? fl.name : "")),
      });
      if (autoName) {
        out.name = autoName;
        setForm((s) => (String(s.name ?? "").trim() ? s : { ...s, name: autoName }));
      }
    }
    return name === "landings" ? landingVariantPayload(form, out) : out;
  };

  // #1540/F-FORM-01：同步防重门——pending state 更新前同一 tick 的第二次 Enter/Click 也只会发出一次写请求；
  // onSettled 释放。Submit 入口统一走 requestSave()（见下方 saveDisabled 守卫）。
  const saveGate = useRef(false);
  const save = useMutation({
    mutationFn: () => {
      if (offersBlocked || (name === "offers" && offersIdentity !== sessionIdentity()))
        throw new Error("offers write permission required");
      markSubmitted(formRef.current);
      if (!isNew && (!q.isSuccess || seenQData === null)) throw new Error("Load the object before saving");
      return isNew ? createEntity(name, body()) : updateEntity(name, id!, body());
    },
    onSuccess: () => {
      if (name === "offers" && offersIdentity !== sessionIdentity()) return;
      // 成功基线 = 提交瞬间的表单/Flow 载荷（慢保存期间的新编辑保持 dirty）。
      markCleanSnapshot(submittedFormSnapshot.current);
      if (name === "flows") flowPayloadCleanRef.current = submittedPayloadSnapshot.current;
      void refreshEntityCache(qc, name, isNew ? [] : [id!]);
      if (name === "campaigns" && !isNew && id) {
        // 保存 Campaign（尤其是切换流量源/同步别名/换域名/启停）后：refreshEntityCache 已失效
        // ["campaign"] 前缀（含 Tracking Tab 的 tracking-link-base），此处只需回读被复用 Source 的详情。
        if (form.default_source_id) {
          void refreshEntityCache(qc, "sources", [String(form.default_source_id)]);
        }
        if (tracking.data) tracking.mutate();
      }
      feedback.saved(isNew);
      // #1148 E3：整页编辑器编辑保存后停留（与 offers/landings/campaigns 一致），仅新建返回列表。
      if (isNew) navigate(leaveTo);
    },
    onError: (err) => {
      feedback.fail(err, `Failed to save ${config.singular}`);
    },
    onSettled: () => {
      saveGate.current = false;
    },
  });

  const remove = useMutation({
    mutationFn: () => {
      if (offersBlocked || (name === "offers" && offersIdentity !== sessionIdentity()))
        throw new Error("offers write permission required");
      markSubmitted(formRef.current);
      return deleteEntity(name, id!);
    },
    onSuccess: () => {
      if (name === "offers" && offersIdentity !== sessionIdentity()) return;
      markCleanSnapshot(submittedFormSnapshot.current);
      void refreshEntityCache(qc, name, [id!]);
      feedback.archived();
      navigate(leaveTo);
    },
  });

  // #105：Flows 面板行级动作——Archive（复用 DELETE = 归档语义）/Clone（POST 复制本行）。
  const archiveFlow = useMutation({
    mutationFn: (flowId: string) => deleteEntity("flows", flowId),
    onSuccess: (_, flowId) => {
      void refreshEntityCache(qc, "flows", [flowId]);
      flowStatsQ.refetch();
      setFlowActionError("");
      feedback.flowOk("Flow archived");
    },
    // 共享 Flow 仍被 Campaign 引用时服务端 409 并带回 referencedBy——只报到「失败」会让人无从下手，
    // 必须列出引用方 ID 并提示先 detach（文案见 lib/entity-feedback.ts）。
    onError: (e: unknown) => setFlowActionError(feedback.fail(archiveFlowErrorText(e), "Failed to archive Flow")),
  });
  const cloneFlow = useMutation({
    mutationFn: (f: Record<string, unknown>) => duplicateFlow(String(f.id), String(id)),
    onSuccess: () => {
      void refreshEntityCache(qc, "flows");
      setFlowActionError("");
      feedback.flowOk("Flow cloned");
    },
    onError: (e: unknown) => setFlowActionError(feedback.fail(e, "Failed to clone Flow")),
  });
  // C2：本 Campaign 的路由字段属于 campaign_flows 关联行——改这里不影响其它 Campaign，
  // 但会重算本 Campaign 的 rotation，所以成功后必须回服务端重读而不是就地改缓存。
  const updateAssociation = useMutation({
    mutationFn: ({ flowId, patch }: { flowId: string; patch: CampaignFlowAssociationPatch }) =>
      updateFlowAssociation(flowId, String(id), patch),
    onSuccess: async () => {
      setFlowActionError("");
      // Invalidate both Favourite variants; the inactive one otherwise stays fresh for 60s.
      await refreshEntityCache(qc, "flows");
      flowStatsQ.refetch();
    },
    // 409 = 该 Campaign 已有别的 Default/Forced Flow；原地报错，绝不做乐观更新。
    onError: (e: unknown) => setFlowActionError(feedback.fail(e, "Failed to update the Flow association")),
    onSettled: () => {
      setAssociationBusy(null);
      setAssociationReset((value) => value + 1);
    },
  });
  const detachMutation = useMutation({
    mutationFn: (flowId: string) => detachFlowFromCampaign(flowId, String(id)),
    onSuccess: async (_, flowId) => {
      setFlowActionError("");
      await refreshEntityCache(qc, "flows", [flowId]);
      flowStatsQ.refetch();
      feedback.flowOk("Flow detached");
    },
    onError: (e: unknown) => setFlowActionError(feedback.fail(e, "Failed to detach the Flow")),
    onSettled: () => setAssociationBusy(null),
  });

  const tracking = useMutation({
    mutationFn: () => createTrackingLink(id!),
  });
  const trackingQuery = trackingOutboundPreview(form);

  // #69：批量提交——首行（主 hostname 或首个非空追加行）带全部字段，余下 hostname 行只带 hostname 循环 POST；
  // 单条失败不中断其他，结束后给 {created, failed} 明细。
  const batchSave = async () => {
    if (batchBusy) return; // 防重复提交（pending 期间双击/再次触发）
    setBatchBusy(true);
    try {
      setBatchResult(null);
      // 提交快照按稳定 id + 原值匹配（#612/评审：id 即 React key；删除/新插同行名不串身份）。
      const submittedRows = moreHosts.map((row) => ({ id: row.id, value: row.value.trim() }));
      const validRows = submittedRows.filter((row) => row.value !== "");
      const primary = String(formRef.current.hostname ?? "").trim();
      if (!primary && validRows.length === 0) return; // 全部为空：拒绝提交（主域名与追加行均无有效值）
      if (primary && validRows.length === 0) {
        // 主域名有效且无追加行：恢复普通单条保存路径（提交快照/离开保护/成功导航均按 save 语义）。
        saveGate.current = true;
        save.mutate();
        return;
      }
      const batchSubmitted = JSON.stringify(formRef.current);
      const payload = body();
      const created: string[] = [];
      const failed: Array<{ hostname: string; reason: string }> = [];
      const succeededIds = new Set<string>();
      const firstNonEmpty = validRows[0];
      // 消费一次：first = 主 hostname ?? 首个非空追加行；与 firstNonEmpty 同为一行时该行不再进 rest。
      const firstHostname = primary || firstNonEmpty.value;
      const restRows = primary === firstNonEmpty.value ? validRows.slice(1) : primary ? validRows : validRows.slice(1);
      const first = { ...payload, hostname: firstHostname };
      const firstSucceeded = await (async () => {
        try {
          await createEntity(name, first);
          created.push(firstHostname);
          if (primary === firstNonEmpty.value || !primary) succeededIds.add(firstNonEmpty.id);
          return true;
        } catch (e) {
          failed.push({ hostname: firstHostname, reason: (e as Error).message });
          return false;
        }
      })();
      for (const row of restRows) {
        try {
          await createEntity(name, { ...payload, hostname: row.value });
          created.push(row.value);
          succeededIds.add(row.id);
        } catch (e) {
          failed.push({ hostname: row.value, reason: (e as Error).message });
        }
      }
      void refreshEntityCache(qc, name);
      setMoreHosts((current) =>
        current
          .map((row) => {
            const submitted = submittedRows.find((candidate) => candidate.id === row.id);
            const stillSame = submitted !== undefined && submitted.value === row.value.trim();
            return stillSame && succeededIds.has(row.id) ? null : row;
          })
          .filter((row): row is { id: string; value: string } => row !== null),
      );
      setBatchResult({ created, failed });
      if (failed.length === 0 && JSON.stringify(formRef.current) === batchSubmitted) {
        const cleared = { ...(JSON.parse(batchSubmitted) as Record<string, string | number>), hostname: "" };
        setForm(cleared);
        markCleanSnapshot(JSON.stringify(cleared));
      } else if (firstSucceeded && String(formRef.current.hostname ?? "").trim() === primary) {
        // 主 hostname 所在请求成功且值未变才清输入；失败/响应期间新编辑保留，不标 clean。
        setForm((s) => ({ ...s, hostname: "" }));
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const flowsQ = useQuery({
    queryKey: ["entities", "flows", "campaign", id, { favourite: favouriteFlowsOnly }],
    queryFn: () =>
      listAllEntities("flows", {
        campaignId: id,
        favourite: favouriteFlowsOnly ? true : undefined,
        sort: "position",
        order: "asc",
      }),
    enabled: name === "campaigns" && !isNew,
    retry: false,
  });
  // 行内编辑只改本 Campaign 的关联行；写完回服务端重读（含关联覆盖值），不就地改缓存。
  const patchAssociation = (flowId: string, patch: CampaignFlowAssociationPatch) => {
    setAssociationBusy(flowId);
    updateAssociation.mutate({ flowId, patch });
  };
  // 服务端已按关联规则（flowVisibleForCampaignSql）过滤，镜像列只命名其中一个关联，
  // 再按 flows.campaign_id 二次过滤会把被其他 Campaign 共享的 Flow 错误剔除。
  const campaignFlows = flowsQ.data ?? [];
  const progressionFlow = campaignFlows.find((flow) => String(flow.id) === progressionFlowId);
  const progressionRange = useMemo(
    () => progressionRequestRange(statsRange, progressionMoment),
    [statsRange, progressionMoment],
  );

  // #105：Flows 面板运营列 Clicks/UC/Bots——AE 按 flowId 聚合本 campaign 的点击（沿用现有范围下拉）。
  const flowStatsQ = useQuery({
    queryKey: ["flow-stats", id, statsRange],
    queryFn: () =>
      fetchGroupedReport(["flowId"], sinceFromHours(FLOW_STATS_HOURS[statsRange]), {
        filters: { campaignId: String(id) },
        limit: 2000,
      }),
    enabled: name === "campaigns" && !isNew,
    retry: false,
  });
  // 不手写 useMemo：C2 的写后 refetch 会让手工依赖被判为「可能被修改」；交 React Compiler 自动记忆化。
  const flowStats = new Map<string, { clicks: number; uniques: number; bots: number }>();
  for (const r of flowStatsQ.data?.rows ?? []) {
    const key = String(r.values?.[0] ?? "");
    if (key) flowStats.set(key, { clicks: r.clicks, uniques: r.uniques, bots: r.bots });
  }

  // 模板字段的选项来自 settings → Templates 的模板库；与 Group 下拉一样，历史值保留可选。
  const templatesQ = useQuery({
    queryKey: ["settings"],
    queryFn: fetchSettings,
    enabled: config.fields.some((f) => f.type === "template"),
    ...settingsRetryOptions,
  });

  const hasTemplateField = config.fields.some((f) => f.type === "template");
  const selectorCatalogBlocked = hasTemplateField && (templatesQ.isLoading || templatesQ.isError);

  const createFlow = () => {
    if (newFlowRulesError || !validateTaskDrafts()) return;
    // #612 评审：Campaign 页内嵌 Flow 新建不写父 Campaign 的提交快照——子成功不清父脏；
    // 独立 flows 新建的快照由 submit()（name==="flows" && isNew）在 creation.submit 前记录。
    void creation.submit(() => ({
      campaign_id: id,
      name: flowForm.name,
      state: flowForm.state,
      is_default: flowForm.is_default,
      position: flowForm.position,
      collect_clicks: flowForm.collect_clicks,
      schema_type: flowForm.schema_type,
      filters: flowForm.filters || null,
      monitoring: flowForm.monitoring,
      notes: flowForm.notes || null,
      ...flowSchemaPayload(
        { ...flowForm, campaign_id: String(id) },
        flowRowsToJson(newFlowRows),
        newFlowMode,
        inlinePoolDraft,
      ),
      monitoring_tasks: monitoringDrafts.map((draft) => monitoringTaskPayload(draft.form)),
    }));
  };

  const err = q.error ?? save.error ?? remove.error;
  // #621/E08：服务端结构化校验错误按字段展示（已知路径各显示自己的错误）；
  // 未知/跨字段路径不匹配任何字段，仍留在总提示（err.message 含完整明细）。
  const fieldIssues = err instanceof ApiError ? err.fieldIssues : [];
  const fieldIssueFor = (key: string) => fieldIssues.find((issue) => issue.path === key)?.message;
  // #1540/F-CROSS-14：字段错误的稳定 id——错误文本与控件通过 aria-describedby 程序化关联。
  const fieldErrorId = (key: string) => `field-error-${name}-${key}`;
  const detailBlocked = !isNew && (!q.isSuccess || seenQData === null);
  // #1540/F-MODAL-04：page 对象（sources/networks/domains/groups）在普通页面流中渲染；
  // form 改为普通流式布局（不再 overflow-hidden），粘底 footer 才能相对视口固定（modal 回退分支保留原 flex 填充）。
  const pageLayout = PAGE_EDITOR_ENTITIES.has(name);
  const detailError = (
    <div className="px-6 py-5" role="alert">
      <p className="mb-3 text-sm text-[var(--tc-neg)]">{(q.error as Error | null)?.message}</p>
      <Button type="button" variant="default" onClick={() => void q.refetch()}>
        Retry
      </Button>
    </div>
  );

  const renderField = (f: FieldConfig, autoFocus = false) => {
    // #474：稳定 testid 与可见文案解耦——e2e 用它定位后，标签翻译不再打破断言。
    const testId = `field-${name}-${f.key}`;
    const errorAria = fieldIssueFor(f.key)
      ? { "aria-invalid": true as const, "aria-describedby": fieldErrorId(f.key) }
      : {};
    if (f.type === "textarea") {
      return (
        <Textarea
          aria-label={f.label}
          {...errorAria}
          data-testid={testId}
          rows={4}
          styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
          value={String(form[f.key] ?? "")}
          onChange={(e) => {
            const value = e.currentTarget.value;
            setForm((s) => ({ ...s, [f.key]: value }));
          }}
        />
      );
    }
    if (f.type === "select") {
      return (
        <NativeSelect
          aria-label={f.label}
          {...errorAria}
          data-testid={testId}
          data={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
          value={String(form[f.key] ?? "")}
          onChange={(e) => {
            const value = e.currentTarget.value;
            setForm((s) => ({ ...s, [f.key]: value }));
          }}
        />
      );
    }
    if (f.type === "group") {
      return (
        <RelationSelect
          label={f.label}
          entity="groups"
          valueKey="name"
          allowCreate
          value={String(form[f.key] ?? "")}
          onChange={(value) => setForm((s) => ({ ...s, [f.key]: value }))}
        />
      );
    }
    if (f.type === "template") {
      const current = String(form[f.key] ?? "");
      const lib = templatesQ.data?.settings?.templates;
      const isSource = name === "sources";
      const opts = isSource
        ? sourceTemplateOptions(lib?.sources, current)
        : networkTemplateOptions(lib?.networks, current);
      // 选模板即套用其参数行：模板库的价值在于“选一次就带出参数”，否则只是个标签。
      // 但已有参数行不覆盖 —— 管理员可能已按账号改过，静默清空是数据损失。
      const applyRows = (id: string) => {
        const rows = isSource
          ? sourceTemplateRows(lib?.sources?.find((t) => t.id === id))
          : networkTemplateRows(lib?.networks?.find((t) => t.id === id));
        const rowKey = isSource ? "api_config" : "offer_parameters";
        setForm((s) => {
          const next = { ...s, [f.key]: id };
          if (rows && !String(s[rowKey] ?? "").trim()) next[rowKey] = rows;
          return next;
        });
      };
      return (
        <>
          {templatesQ.isLoading && <p role="status">Loading templates…</p>}
          {templatesQ.isError && (
            <p role="alert" className="text-[var(--tc-danger)]">
              Templates unavailable: {(templatesQ.error as Error).message}{" "}
              <button type="button" className="tc-link" onClick={() => void templatesQ.refetch()}>
                Retry templates
              </button>
            </p>
          )}
          <TemplateCombobox
            label={f.label}
            value={current}
            options={opts}
            onChange={applyRows}
            testId={`template-combobox-${name}`}
          />
        </>
      );
    }
    if (f.type === "entityRef") {
      return (
        <RelationSelect
          label={f.label}
          entity={f.refEntity ?? "offers"}
          value={String(form[f.key] ?? "")}
          testId={testId}
          allowCreate={f.refEntity === "sources" || f.refEntity === "domains"}
          state={name === "campaigns" && f.key === "default_offer_id" && form.state === "active" ? "active" : undefined}
          onChange={(value) => setForm((s) => ({ ...s, [f.key]: value }))}
        />
      );
    }
    if (f.type === "checkbox") {
      return (
        <input
          type="checkbox"
          aria-label={f.label}
          {...errorAria}
          data-testid={testId}
          checked={Number(form[f.key]) === 1}
          onChange={(e) => {
            const value = e.target.checked;
            setForm((s) => ({ ...s, [f.key]: value ? 1 : 0 }));
          }}
        />
      );
    }
    if (name === "offers" && f.key === "currency") {
      const current = String(form.currency ?? "")
        .trim()
        .toUpperCase();
      const disabled = Number(form.payout_auto) === 1;
      return (
        <NativeSelect
          aria-label={f.label}
          {...errorAria}
          data-testid={testId}
          disabled={disabled}
          data={[
            { value: "", label: "Default (global currency)" },
            ...(current && !CURRENCIES.some((c) => c.code === current) ? [{ value: current, label: current }] : []),
            ...CURRENCIES.map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` })),
          ]}
          value={current}
          onChange={(e) => {
            const value = e.currentTarget.value;
            setForm((s) => ({ ...s, currency: value }));
          }}
        />
      );
    }
    if (name === "offers" && f.key === "conversion_timezone") {
      const current = String(form.conversion_timezone ?? "");
      return (
        <TimezoneSelect
          value={current}
          onChange={(zone) => setForm((s) => ({ ...s, conversion_timezone: zone }))}
          zones={ianaTimeZoneIds()}
          testId={testId}
          placeholder="UTC (search IANA timezone…)"
        />
      );
    }
    return (
      <TextInput
        aria-label={f.label}
        {...errorAria}
        data-testid={testId}
        autoFocus={autoFocus}
        type={f.type === "number" ? "number" : "text"}
        disabled={name === "offers" && (f.key === "payout" || f.key === "currency") && Number(form.payout_auto) === 1}
        required={
          f.required &&
          // Domains 批量：主域名为空但存在有效追加行时不算必填（HTML required 不得先拦批量提交）。
          !(name === "domains" && isNew && f.key === "hostname" && moreHosts.some((row) => row.value.trim() !== ""))
        }
        placeholder={f.placeholder}
        value={String(form[f.key] ?? "")}
        onChange={(e) => {
          const value = e.currentTarget.value;
          setForm((s) => ({ ...s, [f.key]: value }));
        }}
      />
    );
  };

  const fieldByKey = (key: string) => config.fields.find((f) => f.key === key);

  const tabKeys = TAB_FIELDS[name][tab] ?? [];

  const formBody = (keys: string[], className = "space-y-5") => (
    <div className={className}>
      {keys.map((key) => {
        const f = fieldByKey(key);
        if (name === "networks" && key === "postback_key") {
          if (isNew || !id) return null;
          return (
            <div key={key} className="space-y-4">
              <NetworkPostbackKey
                networkId={id}
                prefix={typeof q.data?.postback_key_prefix === "string" ? q.data.postback_key_prefix : null}
                // refreshEntityCache 刻意只退役 inactive 详情（见其注释）；当前网络编辑器仍挂载，
                // 退役后需显式回读已挂载详情，才能立即显示新的 postback key。
                onChanged={async () => {
                  await refreshEntityCache(qc, "networks", [id]);
                  await qc.refetchQueries({ queryKey: ["entity", "networks", id], exact: true, type: "active" });
                }}
              />
              <NetworkConnectorPanel networkId={id} />
            </div>
          );
        }
        if (!f) return null;
        if (name === "landings") {
          const redirect = form.type === "redirect";
          const preload = form.type === "preload";
          const action = form.type === "action";
          if (
            (redirect && ["html", "folder", "action_type", "action_payload"].includes(key)) ||
            (preload && ["html", "folder", "redirect_type", "action_type", "action_payload"].includes(key)) ||
            (action && ["url", "redirect_type", "html", "folder"].includes(key)) ||
            (!redirect &&
              !preload &&
              !action &&
              ["url", "redirect_type", "action_type", "action_payload"].includes(key))
          )
            return null;
        }
        if (
          name === "flows" &&
          ((key === "position" && !flowType.showPosition) || (key === "weight" && !flowType.showWeight))
        )
          return null;
        // #16：Redirect type 只对非 Local offer 有意义；类型切换时同步显示/隐藏。
        if (name === "offers" && key === "redirect_type" && String(form.offer_type ?? "local") === "local") {
          return null;
        }
        if ((name === "campaigns" || name === "sources") && key === "inbound_parameters") {
          return (
            <div key={key} className="space-y-4">
              <InboundParametersEditor
                value={String(form[key] ?? "")}
                onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
                subIdPreset={name === "campaigns"}
              />
              {name === "sources" && !isNew && id && <SourceCostConnectorPanel sourceId={id} />}
            </div>
          );
        }
        const rowField = ROW_FIELDS[name]?.[key];
        if (name === "offers" && key === "country") {
          return (
            <CountryJsonField
              key={key}
              value={String(form[key] ?? "")}
              onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
            />
          );
        }
        if (name === "offers" && key === "settings") {
          return (
            <OfferSettingsEditor
              key={key}
              fieldLabel={f.label}
              rowLabel="Setting"
              testId="offer-settings-editor"
              gridTestId="offer-settings-rows"
              helpText="Stored as JSON rows {name,value} (max 50); duplicate names are rejected on save, matching Keitaro. Existing stored JSON is read back and preserved."
              value={String(form[key] ?? "")}
              onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
            />
          );
        }
        if (name === "offers" && key === "values_json") {
          return (
            <OfferValuesEditor
              key={key}
              value={String(form[key] ?? "")}
              onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
            />
          );
        }
        if (name === "sources" && key === "s2s_statuses") {
          return (
            <SourcePostbackStatuses
              key={key}
              value={String(form[key] ?? "")}
              onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
            />
          );
        }
        if (name === "sources" && key === "s2s_status_mapping") {
          return (
            <div key={key} className="space-y-1">
              <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
              <SourceStatusMappingEditor
                value={String(form[key] ?? "")}
                onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
              />
            </div>
          );
        }
        if (name === "campaigns" && key === "s2s_postbacks") {
          return (
            <div key={key} className="space-y-2">
              <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
              <S2sPostbacksEditor
                label={rowField?.label ?? "S2S postback"}
                value={String(form[key] ?? "")}
                onChange={(next) => setForm((s) => ({ ...s, [key]: next }))}
              />
            </div>
          );
        }
        if (rowField) {
          return (
            <div key={key} className="space-y-2">
              <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
              <RowsEditor
                label={rowField.label}
                urlValues={rowField.urlValues}
                macros={rowField.macros}
                value={String(form[key] ?? "")}
                onChange={(next) => setForm((s) => ({ ...s, [key]: next }))}
              />
              {f.helpText && <p className="text-xs text-[var(--tc-muted)]">{f.helpText}</p>}
            </div>
          );
        }
        if (name === "landings" && key === "type") {
          return (
            <div key={key} className="space-y-2">
              <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
              <div className="tc-seg w-full" role="group" aria-label={f.label}>
                {(f.options ?? []).map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    aria-pressed={String(form.type) === o.value}
                    className="flex-1"
                    onClick={() => setForm((s) => ({ ...s, type: o.value }))}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
          );
        }
        // #294 L14：type=action 时渲染 Action 子选项/载荷，与 Flow 的 Action 选择同合同。
        if (name === "landings" && key === "alias") {
          return (
            <div key={key} className="space-y-2">
              {renderField(f)}
              <LandingDomainUrlPreview
                domainId={String(form.domain_id ?? "")}
                alias={String(form.alias ?? "")}
                landingId={isNew ? null : (id ?? null)}
              />
            </div>
          );
        }
        if (name === "landings" && key === "action_type" && form.type === "action") {
          return (
            <div key={key} className="space-y-2">
              <span className="block text-sm text-[var(--tc-text)]">Action type</span>
              <NativeSelect
                aria-label="Action type"
                data-testid="landing-action-type"
                data={[
                  { value: "", label: "Choose an Action" },
                  ...FLOW_ACTION_TYPES.map((value) => ({ value, label: schemaActionLabel(value) })),
                ]}
                value={String(form.action_type ?? "")}
                onChange={(e) => {
                  const value = e.currentTarget.value;
                  setForm((s) => ({ ...s, action_type: value, action_payload: "" }));
                }}
              />
              <p className="text-xs text-[var(--tc-muted)]">
                Action option list matches the shared Flow contract. Runtime delivery of the Action Landing is tracked
                by #104 S3; the current build routes it through HTML until then.
              </p>
            </div>
          );
        }
        if (name === "landings" && key === "action_payload" && form.type === "action") {
          const showPayload = ["show_text", "show_html"].includes(String(form.action_type ?? ""));
          return (
            <div key={key} className="space-y-2">
              <label className="block text-sm text-[var(--tc-text)]">
                {String(form.action_type ?? "") === "send_to_campaign" ? "Target Campaign" : "Action payload"}
              </label>
              {showPayload ? (
                <Textarea
                  aria-label="Action payload"
                  data-testid="landing-action-payload"
                  rows={4}
                  styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
                  value={String(form.action_payload ?? "")}
                  onChange={(e) => {
                    const value = e.currentTarget.value;
                    setForm((s) => ({ ...s, action_payload: value }));
                  }}
                />
              ) : (
                <TextInput
                  aria-label="Action payload"
                  data-testid="landing-action-payload"
                  value={String(form.action_payload ?? "")}
                  onChange={(e) => {
                    const value = e.currentTarget.value;
                    setForm((s) => ({ ...s, action_payload: value }));
                  }}
                />
              )}
            </div>
          );
        }
        if (name === "flows" && key === "is_default") {
          return (
            <fieldset key={key} className="space-y-2">
              <legend className="text-sm text-[var(--tc-text)]">Flow type</legend>
              <label className="mr-5 inline-flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="flow-type"
                  checked={Number(form.is_default) === 0}
                  onChange={() => setForm((s) => ({ ...s, is_default: 0 }))}
                />
                Regular
              </label>
              <label className="mr-5 inline-flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="flow-type"
                  checked={Number(form.is_default) === 1}
                  onChange={() => setForm((s) => ({ ...s, is_default: 1 }))}
                />
                Default
              </label>
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="flow-type"
                  data-testid="flow-type-forced"
                  checked={Number(form.is_default) === 2}
                  onChange={() => setForm((s) => ({ ...s, is_default: 2 }))}
                />
                Forced
              </label>
              <p className="text-xs text-[var(--tc-muted)]">
                {flowType.isDefault
                  ? "Default is the fallback when no other Flow applies. Filters, Position and Weight are kept but do not affect fallback selection."
                  : "Forced = 强制 rotation（Forced 组按 position 优先拦截点击，#101 已接线）。"}
              </p>
            </fieldset>
          );
        }
        if (name === "flows" && key === "rotation_panel") {
          return (
            <div
              key={key}
              data-testid="flow-rotation-panel"
              className="space-y-3 rounded border border-[var(--tc-border)] p-4"
            >
              {/* Transfer format v2 carries both pools. The edited object's CAS revision stays local. */}
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="default"
                  aria-label="Export flow JSON"
                  data-testid="flow-export-json"
                  onClick={() => {
                    let payload;
                    try {
                      payload = exportFlowSchema({
                        ...form,
                        schema_rows: flowRowsToJson(schemaRows),
                        landing_pool: flowPoolPayload(landingPool, "landing_id"),
                        offer_pool: flowPoolPayload(offerPool, "offer_id"),
                      });
                    } catch (error) {
                      setSchemaTransferError((error as Error).message);
                      return;
                    }
                    setSchemaTransferError("");
                    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
                    const a = document.createElement("a");
                    a.href = URL.createObjectURL(blob);
                    a.download = `flow-${String(form.id ?? "new")}.json`;
                    a.click();
                    URL.revokeObjectURL(a.href);
                  }}
                >
                  Export
                </Button>
                <Button component="label" variant="default" className="cursor-pointer">
                  Import
                  <input
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    aria-label="Import flow JSON"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (!f) return;
                      f.text()
                        .then((txt) => {
                          try {
                            const imported = importFlowSchema(JSON.parse(txt));
                            const next = { ...form, ...imported.form };
                            const nextRows = imported.rows ? parseFlowRows(imported.rows) : schemaRows;
                            setForm(next);
                            setSchemaRows(nextRows);
                            setLandingPool(imported.landingPool);
                            setOfferPool(imported.offerPool);
                            setSchemaMode(flowSchemaFormMode(next, nextRows));
                            setSchemaTransferError("");
                          } catch (error) {
                            setSchemaTransferError((error as Error).message);
                          }
                        })
                        .catch(() => setSchemaTransferError("Unable to read Flow JSON. Your draft has been kept."));
                    }}
                  />
                </Button>
              </div>
              {(schemaTransferError || schemaLoadError) && (
                <p role="alert" className="text-sm text-[var(--tc-neg)]">
                  {schemaTransferError || schemaLoadError}
                </p>
              )}
              {schemaLoadError && (
                <Button
                  type="button"
                  variant="default"
                  onClick={() => {
                    setSeenQData(null);
                    void q.refetch();
                  }}
                >
                  Reload Flow schema
                </Button>
              )}
              <FlowSchemaFields
                form={form}
                mode={schemaMode}
                onModeChange={setSchemaMode}
                onChange={(patch) => setForm((s) => ({ ...s, ...patch }))}
                rows={schemaRows}
                onRowsChange={setSchemaRows}
                landingPool={landingPool}
                offerPool={offerPool}
                onLandingPoolChange={setLandingPool}
                onOfferPoolChange={setOfferPool}
                allowLegacyAfter={poolDraft.allowLegacyAfter}
              />
            </div>
          );
        }
        if (name === "flows" && key === "monitoring_panel") {
          return null;
        }
        const first = keys[0] === key;
        const fallbackOffer = name === "campaigns" && key === "default_offer_id";
        const text = fieldText(name, key, f, i18n.language);
        const field =
          fallbackOffer && campaignFlows.some((flow) => flow.state === "active")
            ? { ...f, label: `${text.label} (fallback)` }
            : { ...f, label: text.label };
        const tip = text.help ? <HelpTip text={text.help} label={i18n.language === "zh-CN" ? "帮助" : "Help"} /> : null;
        if (f.type === "checkbox") {
          return (
            <div key={key} className="space-y-1 text-sm">
              <div className="flex items-center gap-1">
                <label className="inline-flex items-center gap-2 text-[var(--tc-text)]">
                  {renderField(field, first)}
                  <span>{field.label}</span>
                </label>
                {tip}
              </div>
              {fieldIssueFor(f.key) && (
                <p
                  id={fieldErrorId(f.key)}
                  role="alert"
                  data-testid={`field-error-${name}-${f.key}`}
                  className="text-sm text-[var(--tc-neg)]"
                >
                  {fieldIssueFor(f.key)}
                </p>
              )}
            </div>
          );
        }
        return (
          <div key={key} className="space-y-2 text-sm">
            <div className="flex items-center gap-1 text-[var(--tc-text)]">
              <span>{field.label}</span>
              {tip}
            </div>
            {renderField(field, first)}
            {fieldIssueFor(f.key) && (
              <p
                id={fieldErrorId(f.key)}
                role="alert"
                data-testid={`field-error-${name}-${f.key}`}
                className="text-sm text-[var(--tc-neg)]"
              >
                {fieldIssueFor(f.key)}
              </p>
            )}
            {text.hint && <span className="block text-xs text-[var(--tc-muted)]">{text.hint}</span>}
            {fallbackOffer && (
              <span data-testid="campaign-fallback-help" className="sr-only">
                {text.help}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );

  // #614-C21：当前会话不可读 Offer（含加载中/错误/晚回执后仍无读权）→ 不渲染旧数据/表单，只给拒绝态与退出。
  if (name === "offers" && !offersReadable) {
    return (
      <section data-testid="offers-read-denied">
        <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
          Offers are not readable for this account.
        </p>
        <Button type="button" variant="default" onClick={close}>
          Cancel
        </Button>
      </section>
    );
  }

  const footer = (label: string) => (
    // #1540/F-MODAL-04：操作栏粘底（page 对象编辑器在普通页面流里也可始终触达；modal 回退分支内为固定底栏）。
    <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-[var(--tc-border)] bg-[var(--tc-surface)] px-6 py-4">
      {!isNew && (
        <Button
          type="button"
          variant="light"
          color="red"
          className="mr-auto"
          disabled={remove.isPending || offersBlocked}
          title={offersBlocked ? "Offers are read-only for this account" : undefined}
          onClick={() =>
            setEditorConfirm({
              title: `Delete ${config.singular}`,
              message: `Delete this ${config.singular}?`,
              confirmLabel: "Delete",
              tone: "danger",
              onConfirm: () => remove.mutate(),
            })
          }
        >
          Delete
        </Button>
      )}
      <Button type="button" variant="default" onClick={close}>
        Cancel
      </Button>
      <Button variant="action-primary" type="submit" form={formId} disabled={saveDisabled}>
        {save.isPending ? "Saving…" : label}
      </Button>
    </div>
  );

  // —— Flows / Offers：整页全宽多 Tab 工作区（告别左侧半边弹窗） ——
  const flowPanels = (
    <>
      {name === "flows" && isNew && tab === "Monitoring" && (
        <div className="mt-4">
          <FlowMonitoringDrafts tasks={monitoringDrafts} onChange={setMonitoringDrafts} validate={validateMonitoring} />
        </div>
      )}
      {name === "flows" && (
        <div hidden={!flowType.showFilters || tab !== "Filters"} className="space-y-2">
          <span className="block text-sm text-[var(--tc-text)]">Filters</span>
          <FlowFiltersEditor
            value={String(form.filters ?? "")}
            active={flowType.showFilters && tab === "Filters"}
            onChange={(filters) => setForm((current) => ({ ...current, filters }))}
            onCountChange={setFilterDraftCount}
          />
        </div>
      )}
      {name === "flows" && (
        <div hidden={!flowType.showFilters || tab !== "Filters"} className="space-y-2 mt-6">
          <span className="block text-sm text-[var(--tc-text)]">Custom Bot UA Patterns</span>
          <FlowBotUaEditor
            value={String(form.custom_bot_ua_patterns ?? "")}
            active={flowType.showFilters && tab === "Filters"}
            onChange={(custom_bot_ua_patterns) =>
              setForm((current) => ({
                ...current,
                custom_bot_ua_patterns: custom_bot_ua_patterns ?? "",
              }))
            }
          />
        </div>
      )}
    </>
  );

  // Persisted tasks save independently and must not participate in Flow form validation.
  const savedFlowMonitoringPanel = name === "flows" && !isNew && !detailBlocked && (
    <div hidden={tab !== "Monitoring"} className="mt-4 max-w-[960px]">
      <FlowMonitoringPanel
        flowId={id!}
        active={tab === "Monitoring"}
        tasks={monitoringTasks}
        flowChanged={monitoringFlowChanged}
        onFlowChanged={() => {
          setMonitoringFlowChanged(true);
          setSchemaLoadError(
            "Monitoring changed this Flow. Your draft has been kept. Reload the latest Flow before saving.",
          );
          void refreshEntityCache(qc, "flows", [id!]).then(() =>
            qc.refetchQueries({ queryKey: ["entity", "flows", id], exact: true, type: "active" }),
          );
        }}
        onReloadFlow={async () => {
          const result = await q.refetch();
          if (result.error) throw result.error;
          setSeenQData(null);
        }}
      />
    </div>
  );

  // Flow is shared: every layout must confirm saves affecting multiple or unknown Campaigns.
  const flowImpactCount = q.data?.campaign_count;
  // #1540/F-FORM-01：Save 按钮 disabled 与表单 onSubmit（Enter）/提交入口共用同一纯函数门，
  // 之前 onSubmit 只查 selectorCatalogBlocked，pending/校验/详情未加载/名单无效等都被绕过。
  const saveDisabled = editorSubmitBlocked({
    savePending: save.isPending,
    batchBusy,
    domainsBatchEmpty,
    creationPending: name === "flows" && isNew && creation.isPending,
    creationLocked: name === "flows" && isNew && creation.locked,
    validationError: editorValidationError,
    detailBlocked,
    selectorCatalogBlocked,
    offersBlocked,
    listsInvalid,
    missingRequiredName: (name === "campaigns" || name === "landings") && !String(form.name ?? "").trim(),
  });
  const requestSave = () => {
    if (saveDisabled || saveGate.current) return;
    saveGate.current = true;
    save.mutate();
  };
  const submit = () => {
    if (saveDisabled) return;
    if (name === "flows" && isNew) {
      if (!creation.locked && validateTaskDrafts()) {
        markSubmitted(formRef.current);
        void creation.submit(() => ({
          ...body(),
          monitoring_tasks: monitoringDrafts.map((draft) => monitoringTaskPayload(draft.form)),
        }));
      }
    } else if (name === "domains" && isNew) {
      if (!domainsBatchEmpty) void batchSave(); // 全部为空：前端拒绝（按钮 disabled 的防御层）。
    } else if (name === "flows") {
      const prompt =
        typeof flowImpactCount !== "number" || !Number.isSafeInteger(flowImpactCount) || flowImpactCount < 0
          ? "Could not verify how many Campaigns use this Flow. Changes apply to all linked Campaigns. Continue?"
          : flowImpactCount > 1
            ? `This Flow is used by ${flowImpactCount} Campaigns; changes apply to all of them.`
            : null;
      if (prompt === null) requestSave();
      else
        setEditorConfirm({
          title: "Update shared Flow",
          message: prompt,
          confirmLabel: "Save",
          onConfirm: () => requestSave(),
        });
    } else requestSave();
  };
  const defaultFlowRepairHint =
    name === "flows" && flowType.isDefault && flowRulesError
      ? "Temporarily select Regular to edit Filters, Position or Weight, then switch back to Default."
      : undefined;

  if (ui.editor === "fullpage") {
    return (
      <>
        {!embedded && <SingleLeaveBlocker />}
        <section data-testid="fullpage-entity-editor" className="tc-page-enter space-y-4">
          <header className="sticky top-[44px] z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tc-border)] bg-[var(--tc-bg)] px-4 pb-3">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <Button type="button" variant="default" onClick={close}>
                ← Back
              </Button>
              <h1 className="text-lg font-medium text-[var(--tc-text-strong)]">
                {isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!isNew && entityClicksLogUrl(name, id) && (
                <Button
                  type="button"
                  variant="default"
                  onClick={() => {
                    const target = entityClicksLogUrl(name, id);
                    if (target) void navigate(target);
                  }}
                >
                  Log
                </Button>
              )}
              <a
                className="tc-link inline-flex items-center gap-1 text-sm"
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  help.open(entityHelpTopic(name));
                }}
              >
                <Icon name="external" width={14} height={14} />
                Documentation
              </a>
              {!isNew && (
                <Button
                  type="button"
                  variant="light"
                  color="red"
                  disabled={remove.isPending || offersBlocked}
                  title={offersBlocked ? "Offers are read-only for this account" : undefined}
                  onClick={() =>
                    setEditorConfirm({
                      title: `Delete ${config.singular}`,
                      message: `Delete this ${config.singular}?`,
                      confirmLabel: "Delete",
                      tone: "danger",
                      onConfirm: () => remove.mutate(),
                    })
                  }
                >
                  Delete
                </Button>
              )}
              <Button type="button" variant="default" onClick={close}>
                Cancel
              </Button>
              <Button variant="action-primary" type="submit" form={formId} disabled={saveDisabled}>
                {save.isPending ? "Saving…" : isNew ? ui.submitLabel : "Save"}
              </Button>
            </div>
          </header>

          {ui.tabs && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-[var(--tc-border)]">
              {ui.tabs
                .filter((t) => name !== "flows" || t !== "Filters" || flowType.showFilters)
                .map((t) => (
                  <EditorTabButton
                    key={t}
                    label={t}
                    active={tab === t}
                    count={
                      name === "flows"
                        ? t === "Filters"
                          ? savedFilterCount
                          : t === "Monitoring"
                            ? savedMonitoringCount
                            : undefined
                        : undefined
                    }
                    onClick={() => changeTab(t)}
                  />
                ))}
            </div>
          )}

          {!isNew && !q.isError && seenQData === null ? (
            <div className="space-y-3 py-6">
              <div className="tc-skeleton h-8 w-1/3 rounded" />
              <div className="tc-skeleton h-24 w-full rounded" />
            </div>
          ) : q.isError ? (
            detailError
          ) : (
            <form
              id={formId}
              data-testid="entity-form"
              className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-5 shadow-sm"
              noValidate={name === "flows" && isNew}
              onSubmit={(e) => {
                e.preventDefault();
                if (saveDisabled) return;
                submit();
              }}
            >
              {err && (
                <p role="alert" data-testid="entity-form-error" className="mb-3 text-sm text-[var(--tc-neg)]">
                  {(err as Error).message}
                </p>
              )}
              {editorValidationError && (
                <p role="alert" data-testid="entity-validation-error" className="mb-3 text-sm text-[var(--tc-neg)]">
                  {editorValidationError} {defaultFlowRepairHint}
                </p>
              )}
              {name === "flows" && isNew && <FlowCreationRecovery creation={creation} />}
              {name === "offers" && !isNew && tab === "Main" && (
                <OfferCapacityStatus
                  offerId={id!}
                  enabled={Number(q.data?.conversion_cap_enabled) === 1}
                  identity={offersIdentity!}
                />
              )}
              <fieldset
                disabled={offersBlocked || (name === "flows" && isNew && (creation.isPending || creation.locked))}
                className="min-w-0 border-0 p-0"
              >
                <div className={name === "flows" && tab === "Schema" ? "w-full" : "max-w-[960px]"}>
                  {formBody(name === "flows" ? tabKeys.filter((key) => key !== "filters") : tabKeys)}
                  {flowPanels}
                </div>
              </fieldset>
            </form>
          )}
          {savedFlowMonitoringPanel}
        </section>
        {editorConfirm && (
          <ConfirmDialog
            open
            title={editorConfirm.title}
            message={editorConfirm.message}
            confirmLabel={editorConfirm.confirmLabel}
            tone={editorConfirm.tone}
            onConfirm={() => {
              const action = editorConfirm.onConfirm;
              setEditorConfirm(null);
              action();
            }}
            onCancel={() => setEditorConfirm(null)}
          />
        )}
      </>
    );
  }

  // —— Landing Page：全宽模块化编辑器（顶部互斥三模式 + 右侧可收缩规则抽屉） ——
  if (ui.editor === "landing") {
    const effectiveLandingMode =
      landingModeOverride ??
      detectInitialLandingContentMode(String(form.modular_content_json ?? ""), String(form.html ?? ""));
    const routingRuleCount = countRoutingRules(String(form.routing_rules ?? ""));
    const metaTabKeys = tabKeys.filter((k) => k !== "html");

    return (
      <>
        {!embedded && <SingleLeaveBlocker />}
        <section data-testid="landing-page-editor" className="space-y-4">
          <header className="sticky top-[44px] z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tc-border)] bg-[var(--tc-bg)] px-4 pb-3">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <Button type="button" variant="default" onClick={close}>
                ← Back
              </Button>
              <h1 className="text-lg font-medium text-[var(--tc-text)]">
                {isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!isNew && id && <LandingSimulatorDrawer landingId={id} />}
              {!isNew && entityClicksLogUrl(name, id) && (
                <Button
                  type="button"
                  variant="default"
                  onClick={() => {
                    const target = entityClicksLogUrl(name, id);
                    if (target) void navigate(target);
                  }}
                >
                  Log
                </Button>
              )}
              <a
                className="tc-link inline-flex items-center gap-1 text-sm"
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  help.open(entityHelpTopic(name));
                }}
              >
                <Icon name="external" width={14} height={14} />
                Documentation
              </a>
              <Button type="button" variant="default" onClick={close}>
                Cancel
              </Button>
              <Button variant="action-primary" type="button" disabled={saveDisabled} onClick={() => requestSave()}>
                {save.isPending ? "Saving…" : isNew ? "Create" : "Save"}
              </Button>
            </div>
          </header>

          {err && !q.isError && (
            <p role="alert" data-testid="entity-form-error" className="text-sm text-[var(--tc-neg)]">
              {(err as Error).message}
            </p>
          )}
          {editorValidationError && (
            <p role="alert" data-testid="entity-validation-error" className="text-sm text-[var(--tc-neg)]">
              {editorValidationError}
            </p>
          )}

          {!isNew && !q.isError && seenQData === null ? (
            <p className="py-8 text-sm text-[var(--tc-muted)]">Loading…</p>
          ) : q.isError ? (
            detailError
          ) : (
            <div className="space-y-4">
              <div className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-medium text-[var(--tc-text)]">基础配置</h2>
                    {!landingMetaOpen && (
                      <span className="text-xs text-[var(--tc-muted)]">
                        {String(form.name ?? "未命名")} · {String(form.type ?? "local")} · {String(form.status ?? "active")}
                      </span>
                    )}
                    <Button
                      type="button"
                      size="compact-xs"
                      variant="subtle"
                      onClick={() => setLandingMetaOpen((v) => !v)}
                    >
                      {landingMetaOpen ? "收起" : "展开"}
                    </Button>
                  </div>
                  {form.type === "local" && (
                    <SegmentedControl
                      size="xs"
                      data-testid="landing-content-mode"
                      value={effectiveLandingMode}
                      onChange={(val) => setLandingModeOverride(val as LandingContentMode)}
                      data={[
                        { value: "rich", label: "富媒体积木 (Puck)" },
                        { value: "html", label: "HTML 源码" },
                        { value: "zip", label: "压缩包上传" },
                      ]}
                    />
                  )}
                </div>
                {landingMetaOpen && (
                  <div className="mt-3 border-t border-[var(--tc-border)] pt-3">
                    {formBody(metaTabKeys, "grid gap-3 md:grid-cols-2 lg:grid-cols-3")}
                    {!isNew && landingRefsQ.data && landingRefsQ.data.references.length > 0 && (
                      <div className="mt-4 border-t border-[var(--tc-border)] pt-3" data-testid="landing-linked-flows">
                        <div className="mb-1.5 text-xs font-medium text-[var(--tc-muted)]">
                          关联的 Campaigns / Flows ({landingRefsQ.data.references.length})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {landingRefsQ.data.references.map((ref) => (
                            <Link
                              key={`${ref.flow_id}-${ref.campaign_id ?? "none"}`}
                              to={ref.campaign_id ? `/campaigns/${ref.campaign_id}` : `/flows/${ref.flow_id}`}
                              className="rounded border border-[var(--tc-border)] bg-[var(--tc-bg)] px-2 py-0.5 text-xs text-[var(--tc-link)] hover:bg-[var(--tc-active)]"
                            >
                              {ref.campaign_id ? `Camp #${ref.campaign_id} ${ref.campaign_name ?? ""} → ` : ""}
                              Flow #{ref.flow_id} {ref.flow_name}
                            </Link>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                <div className="min-w-0 flex-1 space-y-4">
                  {form.type === "local" && effectiveLandingMode === "rich" && (
                    <Suspense fallback={<p className="text-xs text-[var(--tc-muted)]">Loading modular editor…</p>}>
                      <ModularTemplateForm
                        templateUrl={String(form.template_url ?? "")}
                        modularContentJson={String(form.modular_content_json ?? "")}
                        onChangeTemplateUrl={(next: string) => setForm((s) => ({ ...s, template_url: next }))}
                        onChangeModularContentJson={(next: string) =>
                          setForm((s) => ({ ...s, modular_content_json: next }))
                        }
                      />
                    </Suspense>
                  )}

                  {form.type === "local" && effectiveLandingMode === "html" && (
                    <div
                      data-testid="landing-html-mode-panel"
                      className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
                    >
                      {formBody(["html"])}
                    </div>
                  )}

                  {form.type === "local" && effectiveLandingMode === "zip" && (
                    <div
                      data-testid="landing-zip-mode-panel"
                      className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
                    >
                      {!isNew ? (
                        <LandingZipPanel id={id!} html={String(form.html ?? "")} />
                      ) : (
                        <p className="text-xs text-[var(--tc-muted)]">请先创建并保存着陆页，随后即可上传 .zip 压缩包。</p>
                      )}
                    </div>
                  )}

                  {form.type === "redirect" && <ExternalLandingOfferLink />}
                </div>

                {landingRulesOpen ? (
                  <aside
                    data-testid="landing-rules-drawer"
                    className="w-full shrink-0 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3 lg:w-[360px]"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--tc-border)] pb-2">
                      <span className="text-sm font-medium text-[var(--tc-text)]">
                        {routingRuleCount > 0 ? `规则与分流 (${routingRuleCount})` : "规则与分流"}
                      </span>
                      <Button
                        type="button"
                        size="compact-xs"
                        variant="subtle"
                        data-testid="landing-rules-drawer-btn"
                        onClick={() => setLandingRulesOpen(false)}
                      >
                        收起 ›
                      </Button>
                    </div>
                    <LandingRoutingPanel
                      value={String(form.routing_rules ?? "")}
                      onChange={(next) => setForm((s) => ({ ...s, routing_rules: next ?? "" }))}
                    />
                  </aside>
                ) : (
                  <aside className="shrink-0 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-1.5 lg:w-[44px]">
                    <button
                      type="button"
                      data-testid="landing-rules-drawer-btn"
                      title="展开规则与分流"
                      onClick={() => setLandingRulesOpen(true)}
                      className="flex w-full items-center justify-center gap-1 rounded px-2 py-2 text-xs font-medium text-[var(--tc-text)] hover:bg-[var(--tc-active)] lg:flex-col lg:py-4"
                    >
                      <span>‹</span>
                      <span className="lg:[writing-mode:vertical-rl]">
                        {routingRuleCount > 0 ? `规则 (${routingRuleCount})` : "规则与分流"}
                      </span>
                    </button>
                  </aside>
                )}
              </div>
            </div>
          )}
        </section>
      </>
    );
  }

  // —— Campaign：整页分栏编辑器 ——
  if (ui.editor === "campaign") {
    return (
      <>
        {!embedded && <SingleLeaveBlocker />}
        <section data-testid="campaign-editor">
          <h1 className="sr-only">{config.singular} 编辑器</h1>
          {err && !q.isError && (
            <p role="alert" data-testid="entity-form-error" className="mb-3 text-sm text-[var(--tc-neg)]">
              {(err as Error).message}
            </p>
          )}
          <div className="sticky top-[44px] z-10 -mx-4 flex flex-wrap items-center gap-2 border-b border-[var(--tc-border)] bg-[var(--tc-bg)] px-4 pb-3">
            <TextInput
              aria-label="Campaign name"
              style={{ width: 320, maxWidth: "100%" }}
              placeholder="Campaign name (auto-named if left blank)"
              value={String(form.name ?? "")}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setForm((s) => ({ ...s, name: value }));
              }}
            />
            {!String(form.name ?? "").trim() && (
              <Button
                type="button"
                variant="default"
                data-testid="campaign-auto-name"
                onClick={() => {
                  const srcId = String(form.default_source_id ?? "").trim();
                  const offId = String(form.default_offer_id ?? "").trim();
                  const srcRow = srcId ? readEntityDetail<Record<string, unknown>>(qc, "sources", srcId) : undefined;
                  const offRow = offId
                    ? readEntityDetail<Record<string, unknown>>(qc, "offers", offId, sessionIdentity())
                    : undefined;
                  const suggested = buildAutoCampaignName({
                    sourceName: typeof srcRow?.name === "string" ? srcRow.name : undefined,
                    offerName: typeof offRow?.name === "string" ? offRow.name : undefined,
                    groupName: typeof form.group_name === "string" ? form.group_name : undefined,
                    flowNames: campaignFlows.map((fl) => (typeof fl.name === "string" ? fl.name : "")),
                  });
                  if (suggested) setForm((s) => ({ ...s, name: suggested }));
                }}
              >
                Auto name
              </Button>
            )}
            <CampaignTrackingLink
              campaignId={isNew ? null : (id ?? null)}
              active={String(q.data?.state ?? "") === "active"}
              sourceId={String(form.default_source_id ?? "")}
              domainId={String(form.domain_id ?? "")}
              inboundParameters={form.inbound_parameters}
            />
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <CampaignMabDialog campaignId={isNew ? undefined : (id ?? undefined)} onOpenChange={setMabOpen} />
              <Button variant="action-primary" type="button" disabled={saveDisabled} onClick={() => requestSave()}>
                {save.isPending ? "Saving…" : isNew ? "Create" : "Save"}
              </Button>
              <Button
                type="button"
                variant="default"
                disabled={isNew || !id}
                title={isNew ? "Save first to view click logs" : "View raw click logs for this campaign"}
                onClick={() => {
                  const target = entityClicksLogUrl("campaigns", id);
                  if (target) void navigate(target);
                }}
              >
                Log
              </Button>
            </div>
          </div>

          <div className="flex min-h-[560px] flex-col lg:flex-row">
            <div className="w-full border-r border-[var(--tc-border)] px-4 py-4 lg:w-[400px]">
              {!isNew && !q.isError && seenQData === null ? (
                // Stacked (mobile) layout: reserve the form's height so the Flows panel below does not jump (CLS).
                <p className="min-h-[1400px] text-sm text-[var(--tc-muted)] lg:min-h-0">Loading…</p>
              ) : q.isError ? (
                detailError
              ) : (
                <form
                  id={formId}
                  data-testid="entity-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (saveDisabled) return;
                    submit();
                  }}
                >
                  <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-[var(--tc-border)]">
                    {(ui.tabs ?? []).map((t) => (
                      <button
                        key={t}
                        type="button"
                        aria-pressed={tab === t}
                        className={`-mb-px border-b-2 px-1 pb-2 text-sm ${
                          tab === t
                            ? "border-[var(--tc-text)] text-[var(--tc-text)]"
                            : "border-transparent text-[var(--tc-muted)]"
                        }`}
                        onClick={() => changeTab(t)}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                  <div className="py-5">
                    {inboundError && (
                      <p role="alert" className="text-sm text-[var(--tc-danger)]">
                        {inboundError} Open Parameters to review the mapping.
                      </p>
                    )}
                    {selectorCatalogBlocked && (
                      <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
                        A selector catalog is still loading or unavailable. Retry it before saving.
                      </p>
                    )}
                    {listsInvalid && tab !== "Lists" && (
                      <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
                        Fix the invalid entries in the{" "}
                        <button type="button" className="tc-link" onClick={() => changeTab("Lists")}>
                          Lists
                        </button>{" "}
                        tab before saving.
                      </p>
                    )}
                    {tab === "Lists" ? (
                      listsMalformed ? (
                        // #1540/F-FORM-03：损坏的名单 JSON 保留原文并显式修复；不在表格里静默丢弃规则。
                        <div data-testid="campaign-lists-repair" className="space-y-4">
                          <p id="campaign-lists-repair-error" role="alert" className="text-sm text-[var(--tc-danger)]">
                            Saved list JSON could not be read. Repair the original text below; it has not been cleared.
                            Structured editing returns once both lists parse.
                          </p>
                          {blackListRepair && !blackListRepair.ok && (
                            <Textarea
                              aria-label="Blacklist JSON (repair)"
                              aria-invalid
                              aria-describedby="campaign-lists-repair-error"
                              autosize
                              minRows={4}
                              styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
                              value={blacklistSource}
                              onChange={(e) => setForm((s) => ({ ...s, blacklist: e.currentTarget.value }))}
                            />
                          )}
                          {whiteListRepair && !whiteListRepair.ok && (
                            <Textarea
                              aria-label="Whitelist JSON (repair)"
                              aria-invalid
                              aria-describedby="campaign-lists-repair-error"
                              autosize
                              minRows={4}
                              styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
                              value={whitelistSource}
                              onChange={(e) => setForm((s) => ({ ...s, whitelist: e.currentTarget.value }))}
                            />
                          )}
                        </div>
                      ) : (
                        <CampaignLists
                          blacklist={blacklistSource}
                          whitelist={whitelistSource}
                          listMode={String(form.list_mode ?? "blacklist")}
                          blockRedirect={String(form.block_redirect ?? "")}
                          onChange={(key, value) => setForm((s) => ({ ...s, [key]: value }))}
                        />
                      )
                    ) : (
                      formBody(tabKeys)
                    )}
                    {name === "campaigns" && tab === "General" && (
                      <CampaignClickApi key={id ?? "new-campaign"} campaignId={isNew ? null : (id ?? null)} />
                    )}
                  </div>
                  {tab === "Tracking" && !isNew && (
                    <section
                      data-testid="tracking-link-panel"
                      className="space-y-2 border-t border-[var(--tc-border)] pt-4"
                    >
                      <h2 className="text-sm font-medium">Tracking link</h2>
                      {/* #615/D05：两个入口产出同一稳定 Campaign 投放地址——不再暗示不同产物。
                        标签与实际产物对齐；签发期语义不持久化，testid 保留以兼容既有 e2e。 */}
                      <div className="tc-seg w-full max-w-[400px]" role="group" aria-label="Choose tracking method">
                        <button
                          type="button"
                          aria-pressed={trackingMethod === "js"}
                          data-testid="tracking-method-js"
                          onClick={() => setTrackingMethod("js")}
                        >
                          Campaign tracking link
                        </button>
                        <button
                          type="button"
                          aria-pressed={trackingMethod === "code"}
                          data-testid="tracking-method-code"
                          onClick={() => setTrackingMethod("code")}
                        >
                          For landing pages
                        </button>
                      </div>
                      <p className="text-xs text-[var(--tc-muted)]">
                        {trackingMethod === "js"
                          ? "稳定投放地址可重复使用，目标按已保存的 Campaign / Flow 配置实时选择；此链接可直接复制用于广告投放。"
                          : "外部落地页可使用同一稳定投放地址，目标按已保存的 Campaign / Flow 配置选择；复制相同链接即可。"}
                      </p>
                      <p className="text-xs text-[var(--tc-muted)]">
                        subid 是系统为每次点击生成的点击 ID，无需手动填写；公开跟踪链接不需要附加 token。
                      </p>
                      <Button
                        variant="action-primary"
                        type="button"
                        data-testid="tracking-link-button"
                        disabled={tracking.isPending}
                        onClick={() => {
                          setCopied(false);
                          tracking.mutate();
                        }}
                      >
                        {tracking.isPending ? "生成中…" : "生成跟踪链接"}
                      </Button>
                      {tracking.error && (
                        <p role="alert" className="text-sm text-[var(--tc-neg)]">
                          {(tracking.error as Error).message}
                        </p>
                      )}
                      {tracking.data && (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <TextInput
                              readOnly
                              data-testid="tracking-link-url"
                              aria-label="跟踪链接"
                              value={tracking.data.url}
                              style={{ flex: 1, minWidth: 0 }}
                              styles={{ input: { fontFamily: "monospace", fontSize: 12 } }}
                              onFocus={(e) => e.currentTarget.select()}
                            />
                            <Button
                              type="button"
                              variant="default"
                              data-testid="tracking-copy-button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(tracking.data!.url);
                                  setCopied(true);
                                } catch {
                                  setCopied(false);
                                }
                              }}
                            >
                              {copied ? "已复制" : "Copy to clipboard"}
                            </Button>
                          </div>
                          {/* #71：URL query 只读展示——发给 Offer 的参数清单。 */}
                          <div data-testid="tracking-url-query" className="rounded-md bg-[var(--tc-surface)] px-3 py-2">
                            <span className="block text-xs text-[var(--tc-text-muted)]">
                              Offer 参数示意（保存配置后生效）
                            </span>
                            <code className="block break-all font-mono text-xs text-[var(--tc-text)]">
                              {trackingQuery}
                            </code>
                          </div>
                          {form.send_query_params === 1 && (
                            <p data-testid="tracking-query-forwarding" className="text-xs text-[var(--tc-muted)]">
                              启用 Send query params 后透传允许的实际入站参数；归因参数由系统自动管理。
                            </p>
                          )}
                        </div>
                      )}
                    </section>
                  )}
                  {/* #438: 出站 Tracking Link 宏构建器（仅 Tracking tab、非新建时展示）。 */}
                  {tab === "Tracking" && !isNew && name === "campaigns" && (
                    <OutboundTrackingBuilder
                      key={id ?? "new-campaign"}
                      campaignId={isNew ? null : (id ?? null)}
                      sourceId={String(form.default_source_id ?? "")}
                    />
                  )}
                  <div className="mt-5 flex items-center gap-2">
                    <Button
                      variant="action-primary"
                      type="submit"
                      data-testid="entity-form-submit"
                      disabled={saveDisabled}
                    >
                      {save.isPending ? "Saving…" : isNew ? "Create" : "Save"}
                    </Button>
                    <Button type="button" variant="default" onClick={close}>
                      Cancel
                    </Button>
                    {!isNew && (
                      <Button
                        type="button"
                        variant="light"
                        color="red"
                        className="ml-auto"
                        disabled={remove.isPending || offersBlocked}
                        onClick={() =>
                          setEditorConfirm({
                            title: `Delete ${config.singular}`,
                            message: `Delete this ${config.singular}?`,
                            confirmLabel: "Delete",
                            tone: "danger",
                            onConfirm: () => remove.mutate(),
                          })
                        }
                      >
                        Delete
                      </Button>
                    )}
                  </div>
                </form>
              )}
            </div>

            <div className="flex-1 px-6 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="action-primary"
                  type="button"
                  disabled={isNew}
                  title={isNew ? "Save the campaign first" : undefined}
                  onClick={() => {
                    setFlowForm(EMPTY_FLOW);
                    setNewFilterDraftCount(undefined);
                    setNewFlowRows([]);
                    setNewLandingPool([]);
                    setNewOfferPool([]);
                    setNewFlowMode("landings");
                    setFlowTab("Main");
                    setMonitoringDrafts([]);
                    setValidateMonitoring(false);
                    if (creation.recovery.payload) restoreCreationDraft(creation.recovery.payload);
                    setFlowOpen(true);
                  }}
                >
                  Create Flow
                </Button>
                <FlowFavouriteFilter value={favouriteFlowsOnly} onChange={setFavouriteFlowsOnly} />
                <Button
                  type="button"
                  variant="default"
                  data-testid="campaign-flow-attach"
                  disabled={isNew}
                  title={isNew ? "Save the campaign first" : "Attach an existing shared Flow to this Campaign"}
                  onClick={() => setAttachOpen(true)}
                >
                  Attach Flow
                </Button>
                <FlowFavouriteInsert
                  key={id ?? "new"}
                  campaignId={id ?? ""}
                  disabled={isNew}
                  onShowAllFlows={() => setFavouriteFlowsOnly(false)}
                />
                <div className="ml-auto flex items-center gap-2">
                  <NativeSelect
                    aria-label="Flows 时间范围"
                    style={{ width: 170 }}
                    data={[
                      { value: "24h", label: "Today" },
                      { value: "7d", label: "Last 7 days" },
                      { value: "30d", label: "Last 30 days" },
                    ]}
                    value={statsRange}
                    onChange={(e) => {
                      setStatsRange(e.currentTarget.value as FlowStatsRange);
                      setProgressionMoment(nowMs());
                    }}
                  />
                  <ActionIcon
                    variant="default"
                    size="input-sm"
                    aria-label="刷新 Flows"
                    onClick={() => {
                      flowsQ.refetch();
                      flowStatsQ.refetch();
                      setProgressionMoment(nowMs());
                    }}
                  >
                    <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
                  </ActionIcon>
                </div>
              </div>
              {flowActionError && (
                <p role="alert" data-testid="flow-action-error" className="mt-2 text-sm text-[var(--tc-danger)]">
                  {flowActionError}
                </p>
              )}
              {isNew ? (
                <p className="mt-16 text-center text-sm text-[var(--tc-muted)]">There are no flows yet.</p>
              ) : flowsQ.isLoading ? (
                <p role="status" className="mt-8 text-sm text-[var(--tc-muted)]">
                  Loading flows...
                </p>
              ) : flowsQ.isError ? (
                <div role="alert" className="mt-4 text-sm text-[var(--tc-danger)]">
                  <p>{flowsQ.error.message}</p>
                  <Button type="button" variant="default" className="mt-2" onClick={() => void flowsQ.refetch()}>
                    Retry flows
                  </Button>
                </div>
              ) : campaignFlows.length === 0 ? (
                <p className="mt-16 text-center text-sm text-[var(--tc-muted)]">
                  {favouriteFlowsOnly ? "No favourite flows in this Campaign." : "There are no flows yet."}
                </p>
              ) : (
                <CampaignFlowsTable
                  flows={campaignFlows}
                  flowStats={flowStats}
                  associationBusy={associationBusy}
                  associationReset={associationReset}
                  progressionFlowId={progressionFlowId}
                  clonePending={cloneFlow.isPending}
                  archivePending={archiveFlow.isPending}
                  onPatchAssociation={(flowId, patch) => patchAssociation(flowId, patch)}
                  onToggleProgression={(flowId) => {
                    setProgressionFlowId((current) => (current === flowId ? null : flowId));
                    setProgressionMoment(nowMs());
                  }}
                  onOpenEdit={(flowId) => openFlowEditor(flowId)}
                  onClone={(flow) => cloneFlow.mutate(flow)}
                  onDetach={(flowId, flowName) =>
                    setEditorConfirm({
                      title: "Detach flow",
                      message: `Detach flow "${flowName}" from this Campaign?`,
                      confirmLabel: "Detach",
                      tone: "danger",
                      onConfirm: () => {
                        setAssociationBusy(flowId);
                        detachMutation.mutate(flowId);
                      },
                    })
                  }
                  onArchive={(flowId, flowName) =>
                    setEditorConfirm({
                      title: "Archive flow",
                      message: `Archive flow "${flowName}"?`,
                      confirmLabel: "Archive",
                      tone: "danger",
                      onConfirm: () => archiveFlow.mutate(flowId),
                    })
                  }
                />
              )}
              {progressionFlow && (
                <FlowProgressionSummary
                  request={{ campaignId: String(id), flowId: String(progressionFlow.id), ...progressionRange }}
                  flowName={String(progressionFlow.name ?? progressionFlow.id)}
                  onRefresh={() => setProgressionMoment(nowMs())}
                />
              )}
            </div>
          </div>

          {flowOpen && (
            <EntityModal
              open
              onClose={requestCloseInlineFlow}
              size={800}
              centered={false}
              yOffset="0.5rem"
              xOffset="0.5rem"
              transitionProps={{ duration: 0 }}
              zIndex={inlineFlowLayer.zIndex}
              dialogDepth={inlineFlowLayer.depth}
              dialogRef={inlineFlowDialogRef}
              ariaLabel="Create Flow"
              overlayTestId="create-flow-overlay"
            >
              <header className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-4 sm:px-6 sm:pt-5">
                <h2 className="min-w-0 truncate text-[18px] font-medium">Create Flow</h2>
                <ActionIcon
                  variant="default"
                  size="input-sm"
                  aria-label="Close"
                  disabled={flowCloseBlocked}
                  className="shrink-0 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0"
                  onClick={requestCloseInlineFlow}
                >
                  <Icon name="close" width={18} height={18} />
                </ActionIcon>
              </header>
              <div className="flex shrink-0 flex-nowrap gap-x-4 overflow-x-auto border-b border-[var(--tc-border)] px-4 sm:flex-wrap sm:px-6">
                {["Main", "Schema", "Filters", "Monitoring", "Notes"]
                  .filter((tab) => tab !== "Filters" || newFlowType.showFilters)
                  .map((tab) => (
                    <EditorTabButton
                      key={tab}
                      label={tab}
                      active={flowTab === tab}
                      count={
                        tab === "Filters"
                          ? newFilterCount
                          : tab === "Monitoring"
                            ? { status: "known", count: monitoringDrafts.length }
                            : undefined
                      }
                      onClick={() => setFlowTab(tab)}
                    />
                  ))}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
                <FlowCreationRecovery creation={creation} />
                {newFlowRulesError && (
                  <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
                    {newFlowRulesError}{" "}
                    {newFlowType.isDefault &&
                      "Temporarily select Regular to edit Filters or Position, then switch back to Default."}
                  </p>
                )}
                <fieldset disabled={creation.isPending || creation.locked} className="min-w-0 space-y-5 border-0 p-0">
                  {flowTab === "Main" && (
                    <>
                      <label className="block space-y-2 text-sm">
                        <span>Flow name</span>
                        <TextInput
                          aria-label="Flow name"
                          autoFocus
                          value={flowForm.name}
                          onChange={(e) => {
                            const value = e.currentTarget.value;
                            setFlowForm((s) => ({ ...s, name: value }));
                          }}
                        />
                      </label>
                      <label className="block space-y-2 text-sm">
                        <span>Status</span>
                        <NativeSelect
                          aria-label="Status"
                          data={[
                            { value: "active", label: flowStatusLabel("active") },
                            { value: "inactive", label: flowStatusLabel("inactive") },
                          ]}
                          value={flowForm.state}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            setFlowForm((current) => ({ ...current, state: value }));
                          }}
                        />
                      </label>
                      <fieldset className="space-y-2 text-sm">
                        <legend>Flow type</legend>
                        <label className="mr-5 inline-flex items-center gap-2">
                          <input
                            type="radio"
                            name="new-flow-type"
                            checked={flowForm.is_default === 0}
                            onChange={() => setFlowForm((s) => ({ ...s, is_default: 0 }))}
                          />
                          Regular
                        </label>
                        <label className="mr-5 inline-flex items-center gap-2">
                          <input
                            type="radio"
                            name="new-flow-type"
                            checked={flowForm.is_default === 1}
                            onChange={() => setFlowForm((s) => ({ ...s, is_default: 1 }))}
                          />
                          Default
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            type="radio"
                            name="new-flow-type"
                            data-testid="new-flow-type-forced"
                            checked={flowForm.is_default === 2}
                            onChange={() => setFlowForm((s) => ({ ...s, is_default: 2 }))}
                          />
                          Forced
                        </label>
                        <p className="text-xs text-[var(--tc-muted)]">
                          {newFlowType.isDefault
                            ? "Default is the fallback when no other Flow applies. Filters, Position and Weight are kept but do not affect fallback selection."
                            : "Forced flows take priority by position before regular rotation."}
                        </p>
                      </fieldset>
                      {newFlowType.showPosition && (
                        <label className="block space-y-2 text-sm">
                          <span>Position</span>
                          <TextInput
                            aria-label="Position"
                            type="number"
                            min={0}
                            max={10000}
                            step={1}
                            value={flowForm.position}
                            onChange={(e) => {
                              const value = e.currentTarget.value;
                              setFlowForm((s) => ({ ...s, position: Number(value) }));
                            }}
                          />
                        </label>
                      )}
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          aria-label="Collect clicks"
                          checked={flowForm.collect_clicks === 1}
                          onChange={(e) => {
                            const value = e.target.checked;
                            setFlowForm((s) => ({ ...s, collect_clicks: value ? 1 : 0 }));
                          }}
                        />
                        Collect clicks
                      </label>
                    </>
                  )}
                  {flowTab === "Schema" && (
                    <FlowSchemaFields
                      form={{ ...flowForm, campaign_id: String(id) }}
                      mode={newFlowMode}
                      onModeChange={setNewFlowMode}
                      onChange={(patch) => setFlowForm((s) => ({ ...s, ...patch }))}
                      rows={newFlowRows}
                      onRowsChange={setNewFlowRows}
                      landingPool={newLandingPool}
                      offerPool={newOfferPool}
                      onLandingPoolChange={setNewLandingPool}
                      onOfferPoolChange={setNewOfferPool}
                      landingCampaignId={String(id)}
                    />
                  )}
                  <div hidden={!newFlowType.showFilters || flowTab !== "Filters"}>
                    <FlowFiltersEditor
                      value={flowForm.filters}
                      active={newFlowType.showFilters && flowTab === "Filters"}
                      onChange={(filters) => setFlowForm((s) => ({ ...s, filters }))}
                      onCountChange={setNewFilterDraftCount}
                    />
                  </div>
                  {flowTab === "Monitoring" && (
                    <div className="space-y-4">
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          aria-label="Monitoring"
                          checked={flowForm.monitoring === 1}
                          onChange={(e) => {
                            const value = e.target.checked;
                            setFlowForm((s) => ({ ...s, monitoring: value ? 1 : 0 }));
                          }}
                        />
                        Monitoring
                      </label>
                      <FlowMonitoringDrafts
                        tasks={monitoringDrafts}
                        onChange={setMonitoringDrafts}
                        validate={validateMonitoring}
                      />
                    </div>
                  )}
                  {flowTab === "Notes" && (
                    <label className="block space-y-2 text-sm">
                      <span>Notes</span>
                      <Textarea
                        aria-label="Notes"
                        rows={5}
                        value={flowForm.notes}
                        onChange={(e) => {
                          const value = e.currentTarget.value;
                          setFlowForm((s) => ({ ...s, notes: value }));
                        }}
                      />
                    </label>
                  )}
                </fieldset>
              </div>
              <footer className="flex justify-end gap-2 border-t border-[var(--tc-border)] px-6 py-4">
                <Button type="button" variant="default" disabled={flowCloseBlocked} onClick={requestCloseInlineFlow}>
                  Cancel
                </Button>
                <Button
                  variant="action-primary"
                  type="button"
                  disabled={
                    creation.isPending ||
                    creation.locked ||
                    Boolean(newFlowRulesError) ||
                    Boolean(
                      flowSchemaFormError(
                        newFlowMode,
                        { ...flowForm, campaign_id: String(id) },
                        window.location.href,
                        inlinePoolDraft,
                      ),
                    ) ||
                    !flowForm.name.trim()
                  }
                  onClick={() => {
                    if (!newFlowRulesError) createFlow();
                  }}
                >
                  {creation.isPending ? "Applying…" : "Apply"}
                </Button>
              </footer>
            </EntityModal>
          )}
          {attachOpen && (
            <FlowAttachDialog
              campaignId={String(id)}
              campaignName={String(form.name ?? "") || `Campaign #${String(id)}`}
              onClose={() => setAttachOpen(false)}
              // The server republishes this Campaign's routing on attach; the panel must read it back
              // from the server (association overrides + new membership), not patch the cached rows.
              onAttached={() => {
                void flowsQ.refetch();
                void flowStatsQ.refetch();
              }}
            />
          )}
          {/* D1：?flow=<id> 在 Campaign 页内渲染完整 Flow 编辑器（同一份实现，状态与路由都不分裂）。
            key 让切换 Flow 时重新挂载，避免沿用上一个 Flow 的表单状态。 */}
          {flowOverlayId && (
            <EntityEditor
              key={flowOverlayId}
              name="flows"
              recordId={flowOverlayId}
              returnTo={`/campaigns/${String(id)}`}
              embedded
            />
          )}
          {editorConfirm && (
            <ConfirmDialog
              open
              title={editorConfirm.title}
              message={editorConfirm.message}
              confirmLabel={editorConfirm.confirmLabel}
              tone={editorConfirm.tone}
              onConfirm={() => {
                const action = editorConfirm.onConfirm;
                setEditorConfirm(null);
                action();
              }}
              onCancel={() => setEditorConfirm(null)}
            />
          )}
        </section>
      </>
    );
  }

  // —— 普通对象：居中 800px 弹层 ——
  const editorBody = (
    <>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 pb-2 pt-4 sm:px-6 sm:pt-5">
        <h2 className="min-w-0 flex-1 truncate text-[18px] font-medium">
          {isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
        </h2>
        <div className="flex shrink-0 items-center gap-2 sm:gap-4">
          {!isNew && entityClicksLogUrl(name, id) && (
            <Button
              type="button"
              variant="default"
              title="View raw click logs for this item"
              onClick={() => {
                const target = entityClicksLogUrl(name, id);
                if (target) void navigate(target);
              }}
            >
              Log
            </Button>
          )}
          <a
            className="tc-link inline-flex items-center gap-1 text-sm"
            href="#"
            onClick={(e) => {
              e.preventDefault();
              help.open(entityHelpTopic(name));
            }}
          >
            <Icon name="external" width={14} height={14} />
            Documentation
          </a>
          <button
            ref={entityModalCloseRef}
            type="button"
            aria-label={t("common.close")}
            className="grid h-11 w-11 place-items-center rounded text-[var(--tc-muted)] hover:bg-[var(--tc-active)] hover:text-[var(--tc-text)] sm:h-8 sm:w-8"
            onClick={close}
          >
            <Icon name="close" width={18} height={18} />
          </button>
        </div>
      </header>

      {ui.tabs && (
        <div className="flex shrink-0 flex-nowrap gap-x-4 overflow-x-auto border-b border-[var(--tc-border)] px-4 sm:flex-wrap sm:px-6">
          {ui.tabs
            .filter((t) => name !== "flows" || t !== "Filters" || flowType.showFilters)
            .map((t) => (
              <EditorTabButton
                key={t}
                label={t}
                active={tab === t}
                count={
                  name === "flows"
                    ? t === "Filters"
                      ? savedFilterCount
                      : t === "Monitoring"
                        ? savedMonitoringCount
                        : undefined
                    : undefined
                }
                onClick={() => changeTab(t)}
              />
            ))}
        </div>
      )}

      {!isNew && !q.isError && seenQData === null ? (
        <p className="px-6 py-8 text-sm text-[var(--tc-muted)]">Loading…</p>
      ) : q.isError ? (
        <>
          {detailError}
          {footer("Save")}
        </>
      ) : (
        <form
          id={formId}
          data-testid="entity-form"
          className={pageLayout ? "flex flex-col" : "flex min-h-0 flex-1 flex-col overflow-hidden"}
          noValidate={name === "flows" && isNew}
          onSubmit={(e) => {
            e.preventDefault();
            if (saveDisabled) return;
            void submit();
          }}
        >
          <div className="min-h-0 overflow-y-auto px-6 py-5">
            {selectorCatalogBlocked && (
              <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
                A selector catalog is still loading or unavailable. Retry it before saving.
              </p>
            )}
            {err && (
              <p role="alert" data-testid="entity-form-error" className="mb-4 text-sm text-[var(--tc-neg)]">
                {(err as Error).message}
              </p>
            )}
            {(flowRulesError || inboundError || landingError) && (
              <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
                {flowRulesError || inboundError || landingError} {defaultFlowRepairHint}
              </p>
            )}
            {schemaError && tab !== "Schema" && (
              <p role="alert" className="mb-4 text-sm text-[var(--tc-neg)]">
                {schemaError} Open the Schema tab to review its targets.
              </p>
            )}
            {batchResult && name === "domains" && (
              <div className="mb-4 space-y-1" data-testid="domain-batch-result" role="status">
                {batchResult.created.length > 0 && (
                  <p className="text-sm text-[var(--tc-pos)]">Created: {batchResult.created.join(", ")}</p>
                )}
                {batchResult.failed.map((f) => (
                  <p key={f.hostname} role="alert" className="text-sm text-[var(--tc-neg)]">
                    Failed: {f.hostname} — {f.reason}
                  </p>
                ))}
              </div>
            )}
            {name === "offers" && !isNew && tab === "Main" && (
              <OfferCapacityStatus
                offerId={id!}
                enabled={Number(q.data?.conversion_cap_enabled) === 1}
                identity={offersIdentity!}
              />
            )}
            {name === "flows" && isNew && <FlowCreationRecovery creation={creation} />}
            <fieldset
              disabled={offersBlocked || (name === "flows" && isNew && (creation.isPending || creation.locked))}
              className="min-w-0 border-0 p-0"
            >
              {formBody(name === "flows" ? tabKeys.filter((key) => key !== "filters") : tabKeys)}
              {flowPanels}
              {name === "domains" && isNew && (
                <div className="mt-4 space-y-2" data-testid="domain-add-more">
                  {moreHosts.map((row, i) => (
                    <div key={row.id} className="flex items-center gap-2">
                      <TextInput
                        aria-label={`Add more domain ${i + 2}`}
                        style={{ flex: 1 }}
                        placeholder="domain.com"
                        value={row.value}
                        onChange={(e) => {
                          const value = e.currentTarget.value;
                          setMoreHosts((s) => s.map((x) => (x.id === row.id ? { ...x, value } : x)));
                        }}
                      />
                      <Button
                        type="button"
                        variant="default"
                        aria-label={`Remove more domain ${i + 2}`}
                        onClick={() => setMoreHosts((s) => s.filter((x) => x.id !== row.id))}
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    variant="default"
                    aria-label="Add more"
                    onClick={() => setMoreHosts((s) => [...s, { id: crypto.randomUUID(), value: "" }])}
                  >
                    Add more
                  </Button>
                </div>
              )}
            </fieldset>
            {name === "landings" && form.type === "local" && !isNew && (
              <LandingZipPanel id={id!} html={String(form.html ?? "")} />
            )}
            {name === "landings" && form.type === "redirect" && <ExternalLandingOfferLink />}
            {name === "domains" && (
              <p className="mt-4 text-xs text-[var(--tc-muted)]">
                DNS and SSL status are managed by Cloudflare; this build does not expose per-zone DNS/SSL state.
              </p>
            )}
          </div>
          {footer(isNew ? ui.submitLabel : "Save")}
        </form>
      )}
      {savedFlowMonitoringPanel}
    </>
  );

  return (
    <>
      {!embedded && <SingleLeaveBlocker />}
      <section>
        <h1 className="sr-only">{config.singular} 编辑器</h1>
        <DialogDepth value={entityModalLayer.depth}>
          {/* 布局单一真相：PAGE_EDITOR_ENTITIES 走整页；modal 回退分支保留 data-testid 契约（当前无实体到达）。 */}
          {PAGE_EDITOR_ENTITIES.has(name) ? (
            <section className="mx-auto w-full max-w-[920px] py-5" data-testid="object-editor">
              {editorBody}
            </section>
          ) : (
            <EntityModal
              open
              onClose={close}
              size={840}
              centered
              transitionProps={{ transition: "pop", duration: 180 }}
              zIndex={entityModalLayer.zIndex}
              dialogDepth={entityModalLayer.depth}
              dialogRef={entityModalDialogRef}
              overlayTestId="entity-modal-backdrop"
              contentTestId="entity-modal"
              ariaLabel={isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
            >
              {editorBody}
            </EntityModal>
          )}
        </DialogDepth>
        {editorConfirm && (
          <ConfirmDialog
            open
            title={editorConfirm.title}
            message={editorConfirm.message}
            confirmLabel={editorConfirm.confirmLabel}
            tone={editorConfirm.tone}
            onConfirm={() => {
              const action = editorConfirm.onConfirm;
              setEditorConfirm(null);
              action();
            }}
            onCancel={() => setEditorConfirm(null)}
          />
        )}
      </section>
    </>
  );
}
