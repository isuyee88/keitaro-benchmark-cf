// EntityEditor.tsx —— M6.3 对象编辑器。
// 普通对象：800px 居中弹层（参考 Create Offer/Source/Network/Domain/Landing/Flow）。
// Campaign：整页分栏（左 tabs 表单 400px + 右 Flows 面板），对齐参考 campaign 编辑器。
import { useEffect, useId, useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";

import CampaignLists from "../components/CampaignLists";
import TemplateCombobox from "../components/TemplateCombobox";
import FlowPoolEditor from "../components/FlowPoolEditor";
import FlowProgressionSummary from "../components/FlowProgressionSummary";
import FlowFavouriteButton from "../components/FlowFavouriteButton";
import FlowFavouriteFilter from "../components/FlowFavouriteFilter";
import { progressionRequestRange } from "../lib/progression";
import { campaignListsInvalid } from "../lib/lists";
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
import { ENTITY_UI } from "../lib/entity-ui";
import { cloneFlow as duplicateFlow } from "../lib/flow-clone";
import { flowSchemaFormError, flowSchemaFormMode, flowSchemaPayload } from "../lib/flow-schema-form";
import { flowPoolPayload, parseFlowPool, type FlowPoolEntry } from "../lib/flow-pools";
import { exportFlowSchema, importFlowSchema } from "../lib/flow-schema-transfer";
import { resolveFlowTarget, type FlowSchemaMode } from "../../../shared/flow-schema";
import { refreshEntityCache } from "../lib/entity-cache";
import { apiFetch } from "../lib/api";
import { fetchGroupedReport, sinceFromHours } from "../lib/report";
import { fetchSettings } from "../lib/settings";
import { fetchGeoProfiles, geoProfilesQueryKey } from "../lib/geo-profiles";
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
      // 0029 对齐 epic（#135 存储面）：tracking cookies / {campaign} token / visitor 绑定 / 自动成本。
      "cookies_ttl",
      "token",
      "bind_visitors",
      "cost_auto",
    ],
    Lists: [],
    Tracking: ["default_offer_id", "send_se_referrer", "use_title_as_keyword", "send_query_params"],
    Parameters: ["parameters"],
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
      "conversion_timezone",
      "alternative_offer_id",
    ],
    Settings: ["group_name", "network_id", "offer_type", "redirect_type", "settings", "country"],
    Values: ["values_json"],
    Notes: ["notes"],
  },
  flows: {
    Main: [
      "name",
      "is_default",
      "state",
      "weight",
      "position",
      "offer_id",
      "landing_id",
      "campaign_id",
      "collect_clicks",
    ],
    Schema: ["rotation_panel"],
    Filters: ["filters"],
    Monitoring: ["monitoring", "monitoring_panel"],
    Notes: ["notes"],
  },
  landings: {
    // 0029 对齐 epic（#144）：state 三态进表单（默认 active）。
    "": ["name", "campaign_id", "group_name", "folder", "type", "state", "html"],
  },
  sources: {
    "": ["name", "group_name", "type", "template", "traffic_loss", "s2s_postback", "api_config"],
  },
  networks: {
    "": ["name", "status", "group_name", "template", "postback_url", "offer_parameters", "notes"],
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

/** 结构化多行字段（[{name,value}] JSON）的标签。 */
const ROW_FIELDS: Partial<Record<EntityName, Record<string, { label: string; urlValues?: boolean }>>> = {
  campaigns: {
    parameters: { label: "Parameter" },
    s2s_postbacks: { label: "S2S postback", urlValues: true },
  },
  offers: {
    settings: { label: "Setting" },
    values_json: { label: "Value" },
  },
  sources: {
    api_config: { label: "Parameter" },
  },
  networks: {
    offer_parameters: { label: "Offer parameter" },
  },
};

const MAX_ZIP_BYTES = 5 * 1024 * 1024;

/** #72：Keitaro Statuses 枚举（7 项）——与 Settings → Conversion types 的 6 默认类型
 * （无 new）口径不同：Statuses 是回传过滤状态，含 new（未确认）；落库归一由服务端
 * normalizeConversionStatus 承担，此处只约束存值合法（与服务端 POSTBACK_STATUSES 对齐）。 */
const S2S_STATUSES = ["new", "sale", "lead", "rejected", "trash", "registration", "deposit"];
const S2S_PARAM_PRESETS = ["Keyword", "Cost", "Currency", "External ID", "Creative ID", "Ad Campaign ID", "Site"];

/** Keitaro Add a postback 行：URL + Method(GET/POST) + Statuses 多选 + 可展开参数矩阵。 */
interface S2sEntry {
  name: string;
  value: string;
  method: "GET" | "POST";
  statuses: string[];
  params: Array<{ name: string; value: string }>;
}

function parseS2sRows(raw: string): S2sEntry[] {
  if (!raw.trim()) return [];
  try {
    const o = JSON.parse(raw);
    if (!Array.isArray(o)) return [];
    return o
      .filter((r) => r && typeof r === "object")
      .map((r) => ({
        name: String(r.name ?? ""),
        value: String(r.value ?? ""),
        method: r.method === "POST" ? "POST" : "GET",
        statuses: Array.isArray(r.statuses) ? r.statuses.map(String) : [],
        params: Array.isArray(r.params)
          ? r.params
              .filter((p: unknown) => p && typeof p === "object")
              .map((p: { name?: unknown; value?: unknown }) => ({
                name: String(p.name ?? ""),
                value: String(p.value ?? ""),
              }))
          : [],
      }));
  } catch {
    return [];
  }
}

function s2sRowsToJson(rows: S2sEntry[]): string {
  const clean = rows.filter((r) => r.name.trim() !== "");
  if (clean.length === 0) return "";
  return JSON.stringify(
    clean.map((r) => {
      const out: Record<string, unknown> = { name: r.name.trim(), value: r.value };
      if (r.method !== "GET") out.method = r.method;
      if (r.statuses.length > 0) out.statuses = r.statuses;
      const params = r.params.filter((p) => p.name.trim() !== "");
      if (params.length > 0) out.params = params;
      return out;
    }),
  );
}

function S2sPostbacksEditor({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const [rows, setRows] = useState<S2sEntry[]>(() => parseS2sRows(value));
  const [expanded, setExpanded] = useState<number[]>([]);
  // #84：props 变化重置行——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    setRows(parseS2sRows(value));
  }
  const commit = (next: S2sEntry[]) => {
    setRows(next);
    onChange(s2sRowsToJson(next));
  };
  const toggleParam = (idx: number, preset: string) => {
    commit(
      rows.map((r, i) =>
        i !== idx
          ? r
          : {
              ...r,
              params: r.params.some((p) => p.name === preset)
                ? r.params.filter((p) => p.name !== preset)
                : [...r.params, { name: preset, value: "" }],
            },
      ),
    );
  };
  return (
    <div className="space-y-3" data-testid="rows-s2s-postback">
      {rows.map((row, idx) => {
        const isOpen = expanded.includes(idx);
        return (
          <div key={idx} className="rounded border border-[var(--tc-border)] p-3 space-y-2">
            <div className="flex items-center gap-2">
              <input
                aria-label={`${label} name ${idx + 1}`}
                className="tc-input w-[30%]"
                placeholder="name"
                value={row.name}
                onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))}
              />
              <input
                aria-label={`${label} URL ${idx + 1}`}
                className="tc-input min-w-0 flex-1"
                placeholder="https://…"
                value={row.value}
                onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))}
              />
              <select
                aria-label={`${label} Method ${idx + 1}`}
                className="tc-input w-[80px]"
                value={row.method}
                onChange={(e) =>
                  commit(
                    rows.map((r, i) =>
                      i === idx
                        ? { ...r, method: e.target.value === "POST" ? ("POST" as const) : ("GET" as const) }
                        : r,
                    ),
                  )
                }
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
              </select>
              <button
                type="button"
                className="tc-btn"
                aria-label={`Remove ${label} ${idx + 1}`}
                onClick={() => commit(rows.filter((_, i) => i !== idx))}
              >
                Remove
              </button>
            </div>
            <div className="space-y-1">
              <button
                type="button"
                className="tc-btn"
                aria-pressed={isOpen}
                aria-label={`Toggle ${label} ${idx + 1} params`}
                onClick={() => setExpanded((s) => (isOpen ? s.filter((i) => i !== idx) : [...s, idx]))}
              >
                {isOpen ? "Hide params" : "Show params"}
              </button>
              {isOpen && (
                <div className="space-y-2" aria-label={`${label} params ${idx + 1}`}>
                  <div className="flex flex-wrap gap-1">
                    {S2S_PARAM_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className="tc-btn"
                        aria-pressed={row.params.some((p) => p.name === preset)}
                        onClick={() => toggleParam(idx, preset)}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  {row.params.map((p, pIdx) => (
                    <div key={pIdx} className="flex items-center gap-2">
                      <input
                        aria-label={`${label} param name ${idx + 1}.${pIdx + 1}`}
                        className="tc-input w-[40%]"
                        placeholder="parameter"
                        value={p.name}
                        onChange={(e) =>
                          commit(
                            rows.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    params: r.params.map((q, j) => (j === pIdx ? { ...q, name: e.target.value } : q)),
                                  }
                                : r,
                            ),
                          )
                        }
                      />
                      <input
                        aria-label={`${label} param value ${idx + 1}.${pIdx + 1}`}
                        className="tc-input min-w-0 flex-1"
                        placeholder="placeholder or value"
                        value={p.value}
                        onChange={(e) =>
                          commit(
                            rows.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    params: r.params.map((q, j) => (j === pIdx ? { ...q, value: e.target.value } : q)),
                                  }
                                : r,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="tc-btn"
                        aria-label={`Remove ${label} param ${idx + 1}.${pIdx + 1}`}
                        onClick={() =>
                          commit(
                            rows.map((r, i) =>
                              i === idx ? { ...r, params: r.params.filter((_, j) => j !== pIdx) } : r,
                            ),
                          )
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-1" aria-label={`${label} ${idx + 1} statuses`}>
              <span className="block text-sm text-[var(--tc-text)]">Statuses</span>
              <div className="flex flex-wrap gap-1">
                {S2S_STATUSES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="tc-btn"
                    aria-pressed={row.statuses.includes(s)}
                    onClick={() =>
                      commit(
                        rows.map((r, i) =>
                          i === idx
                            ? {
                                ...r,
                                statuses: r.statuses.includes(s)
                                  ? r.statuses.filter((x) => x !== s)
                                  : [...r.statuses, s],
                              }
                            : r,
                        ),
                      )
                    }
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          </div>
        );
      })}
      <button
        type="button"
        className="tc-btn"
        aria-label={`Add ${label}`}
        onClick={() => {
          setRows([...rows, { name: "", value: "", method: "GET", statuses: [], params: [] }]);
          setExpanded((s) => [...s, rows.length]);
        }}
      >
        Add row
      </button>
    </div>
  );
}

interface RowEntry {
  name: string;
  value: string;
}

/** 兼容三种存量形态：null/空串、[{name,value}]、{name: value} 对象。 */
function parseRows(raw: string): RowEntry[] {
  if (!raw.trim()) return [];
  try {
    const o = JSON.parse(raw);
    if (Array.isArray(o)) {
      return o
        .filter((r) => r && typeof r === "object")
        .map((r) => ({ name: String(r.name ?? ""), value: String(r.value ?? "") }));
    }
    if (o && typeof o === "object") {
      return Object.entries(o).map(([k, v]) => ({ name: k, value: String(v ?? "") }));
    }
  } catch {
    /* 无效 JSON：保持空行，保存时由服务端校验兜底 */
  }
  return [];
}

function rowsToJson(rows: RowEntry[]): string {
  const clean = rows.filter((r) => r.name.trim() !== "");
  return clean.length === 0 ? "" : JSON.stringify(clean.map((r) => ({ name: r.name.trim(), value: r.value })));
}

// —— #73 Flow Filters 结构化编辑器 ——

/** 结构化 filter 行类型（对标 Keitaro Filters tab；63 类型枚举先落 3 代表 + 宽键兼容）。 */
interface FlowFilterRow {
  type: string;
  /** 值列表：Country 多选 / Keyword 逗号切分文本 / Uniqueness 布尔均存 string[]。 */
  values: string[];
  /** Uniqueness 等布尔型：checked 表达 IS NOT（negate）。 */
  negate?: boolean;
}

const FLOW_FILTER_TYPE_OPTIONS = [
  { value: "country", label: "Country" },
  { value: "keyword", label: "Keyword" },
  { value: "uniqueness", label: "Uniqueness" },
  // #138：对齐引擎现有 6 维 + Limit clicks（编辑器 3 → 7）。
  // value 用引擎/服务端同款小写键（sourceid/subid）——camelCase 过不了 flowFilters
  // zod 键白名单 /^[a-z_]{1,32}$/（保存即 400），引擎 case 本也是小写。
  { value: "device", label: "Device" },
  { value: "sourceid", label: "Traffic source" },
  { value: "subid", label: "Sub ID" },
  { value: "limit_clicks", label: "Limit clicks" },
];

/** 结构化类型白名单；其余小写宽键（device/sourceid/subid 等）直通行存取。 */
const STRUCTURED_TYPES = ["country", "keyword", "uniqueness"];

/** 存量 JSON 兼容读入：known 4 维 → 结构化行；其余小写宽键 → 直通行；__mode → AND·OR；
 * #138 __negate（string[]）→ per-row IS NOT（与存量 uniqueness ["false"] hack 统一收敛）。 */
function parseFlowFilters(value: string): { rows: FlowFilterRow[]; mode: "AND" | "OR" } {
  const rows: FlowFilterRow[] = [];
  let mode: "AND" | "OR" = "AND";
  let negates = new Set<string>();
  if (value.trim()) {
    try {
      const o = JSON.parse(value);
      if (o && typeof o === "object" && !Array.isArray(o)) {
        // #138：__negate 先预扫描（与引擎 parseFlowFilters 同法）——写侧把 __negate
        // 追加在 payload 末尾，单次迭代处理维度行时集合还是空的 → reject 回显丢失、
        // 再保存静默翻回 accept。
        const rawNegate = (o as Record<string, unknown>)["__negate"];
        if (Array.isArray(rawNegate)) negates = new Set(rawNegate.map((x) => String(x).toLowerCase()));
        for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
          if (k === "__mode" && (v === "AND" || v === "OR")) {
            mode = v;
            continue;
          }
          if (k === "__negate") continue; // 已预扫描
          const values = Array.isArray(v) ? v.map((x) => String(x)) : [];
          const lower = k.toLowerCase();
          const negate = negates.has(lower) || (lower === "uniqueness" && values.includes("false"));
          if (lower === "country") {
            rows.push({ type: "country", values, negate });
          } else if (lower === "keyword") {
            rows.push({ type: "keyword", values, negate });
          } else if (lower === "uniqueness") {
            rows.push({ type: "uniqueness", values: negate ? [] : values, negate });
          } else {
            rows.push({ type: k, values, negate });
          }
        }
      }
    } catch {
      /* 损坏 JSON：编辑器置空；保存走服务端校验兜底（fail-open 不过滤） */
    }
  }
  return { rows, mode };
}

function flowFiltersToJson(rows: FlowFilterRow[], mode: "AND" | "OR"): string {
  const out: Record<string, string[]> = {};
  const negated: string[] = [];
  for (const r of rows) {
    if (r.type === "uniqueness") {
      out[r.type] = r.negate ? ["false"] : ["true"]; // 存量 hack 形保持（引擎已兼容归一）
      continue;
    }
    // #73：空值行也写入（[] 守卫会让 onChange→useEffect 联动重置丢掉刚加的空行——
    // 用户切完 Filter type 行就消失；[] 过服务端 refine，round-trip parse 保留空行）。
    out[r.type] = r.values.map((v) => v.trim()).filter(Boolean);
    // #138：per-row IS NOT → __negate 平行键（小写键；引擎/parse 双向消费）。
    if (r.negate) negated.push(r.type.toLowerCase());
  }
  if (rows.length === 0) return "";
  const payload: Record<string, unknown> = { __mode: mode, ...out };
  if (negated.length > 0) payload.__negate = negated;
  return JSON.stringify(payload);
}

// —— #104-S1 Flow 多行 rotation 行编辑器（Keitaro streams.html「Schema」）——

/** 一行 = 一个 landing/offer 组合 + 相对权重；landing/offer 可留空（点击侧回退 flow 顶层）。 */
interface FlowRowEntry {
  landing_id: string;
  offer_id: string;
  weight: number;
  position: number;
}

type RefOption = { value: string; label: string };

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
  landingOptions,
  offerOptions,
}: {
  rows: FlowRowEntry[];
  onChange: (next: FlowRowEntry[]) => void;
  landingOptions: RefOption[];
  offerOptions: RefOption[];
}) {
  const commit = (next: FlowRowEntry[]) => onChange(next);
  const refSelect = (ariaLabel: string, value: string, opts: RefOption[], onSet: (v: string) => void) => (
    <select
      aria-label={ariaLabel}
      className="tc-select min-w-0 flex-1"
      value={value}
      onChange={(e) => onSet(e.target.value)}
    >
      <option value="">— (inherit flow) —</option>
      {opts.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
      {/* 历史值（已删除对象）保留可回显 */}
      {value && !opts.some((o) => o.value === value) && <option value={value}>{value}</option>}
    </select>
  );
  return (
    <div className="space-y-2" data-testid="flow-rows-editor">
      {rows.map((row, idx) => (
        <div key={idx} className="flex flex-wrap items-center gap-2">
          {refSelect(`Row ${idx + 1} landing`, row.landing_id, landingOptions, (v) =>
            commit(rows.map((r, i) => (i === idx ? { ...r, landing_id: v } : r))),
          )}
          {refSelect(`Row ${idx + 1} offer`, row.offer_id, offerOptions, (v) =>
            commit(rows.map((r, i) => (i === idx ? { ...r, offer_id: v } : r))),
          )}
          <input
            aria-label={`Row ${idx + 1} weight`}
            type="number"
            min={0}
            max={10000}
            className="tc-input w-20"
            value={row.weight}
            onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, weight: Number(e.target.value) } : r)))}
          />
          <input
            aria-label={`Row ${idx + 1} position`}
            type="number"
            min={0}
            max={10000}
            className="tc-input w-20"
            value={row.position}
            onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, position: Number(e.target.value) } : r)))}
          />
          <button
            type="button"
            aria-label={`Remove row ${idx + 1}`}
            className="tc-btn"
            onClick={() => commit(rows.filter((_, i) => i !== idx))}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="tc-btn"
          aria-label="Add rotation row"
          onClick={() => commit([...rows, { landing_id: "", offer_id: "", weight: 100, position: rows.length }])}
        >
          Add row
        </button>
        {/* #138 Equalize：全部行权重均分（floor(100/n)，余数不回填——相对权重语义下无损）。 */}
        {rows.length > 1 && (
          <button
            type="button"
            className="tc-btn"
            aria-label="Equalize weights"
            data-testid="flow-rows-equalize"
            onClick={() => {
              const w = Math.floor(100 / rows.length);
              commit(rows.map((r, i) => ({ ...r, weight: w, position: i })));
            }}
          >
            Equalize
          </button>
        )}
      </div>
      <p className="text-xs text-[var(--tc-muted)]">
        Weight is relative (rows need not sum to 100). All-zero weights fall back to the flow's top-level offer /
        landing.
      </p>
    </div>
  );
}

function FlowFiltersEditor({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const profilesQ = useQuery({
    queryKey: geoProfilesQueryKey,
    queryFn: ({ signal }) => fetchGeoProfiles(signal),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const geoProfiles = profilesQ.isError ? [] : (profilesQ.data ?? []);
  const [rows, setRows] = useState<FlowFilterRow[]>(() => parseFlowFilters(value).rows);
  const [mode, setMode] = useState<"AND" | "OR">(() => parseFlowFilters(value).mode);
  // #84：props 变化重置行——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    const parsed = parseFlowFilters(value);
    setRows(parsed.rows);
    setMode(parsed.mode);
  }
  const commit = (nextRows: FlowFilterRow[], nextMode: "AND" | "OR" = mode) => {
    setRows(nextRows);
    setMode(nextMode);
    onChange(flowFiltersToJson(nextRows, nextMode));
  };
  return (
    <div className="space-y-3" data-testid="flow-filters-editor">
      {profilesQ.isPending ? (
        <p role="status" className="text-sm text-[var(--tc-muted)]">
          Loading Geo profiles… Manual filters remain available.
        </p>
      ) : profilesQ.isError ? (
        <div role="alert" className="text-sm text-[var(--tc-neg)]">
          Geo profiles could not be loaded. Manual filters remain available.
          <button
            type="button"
            className="tc-btn ml-2"
            disabled={profilesQ.isFetching}
            onClick={() => void profilesQ.refetch()}
          >
            Reload Geo profiles
          </button>
        </div>
      ) : geoProfiles.length === 0 ? (
        <p role="status" className="text-sm text-[var(--tc-muted)]">
          No Geo profiles available. Enter countries manually.
        </p>
      ) : null}
      <div className="flex items-center gap-2 text-sm">
        <span className="text-[var(--tc-muted)]">Logical relation</span>
        <div className="tc-seg" role="group" aria-label="Logical relation">
          {(["AND", "OR"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              data-testid={`flow-filters-mode-${m.toLowerCase()}`}
              onClick={() => commit(rows, m)}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      {rows.map((row, idx) => (
        <div key={idx} className="flex items-center gap-2" data-testid={`flow-filter-row-${idx + 1}`}>
          <select
            aria-label={`Filter type ${idx + 1}`}
            className="tc-select w-[140px]"
            value={row.type}
            onChange={(e) => {
              const type = e.target.value;
              // 切类型重置该行（值/IS NOT 不跨类型携带）。
              commit(rows.map((r, i) => (i === idx ? { type, values: [], negate: false } : r)));
            }}
          >
            {FLOW_FILTER_TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {/* #138：per-row IS / IS NOT（全类型，Keitaro FilterStreamRequest mode accept|reject）。 */}
          <select
            aria-label={`Filter mode ${idx + 1}`}
            className="tc-select w-[110px]"
            value={row.negate ? "reject" : "accept"}
            onChange={(e) =>
              commit(rows.map((r, i) => (i === idx ? { ...r, negate: e.target.value === "reject" } : r)))
            }
          >
            <option value="accept">IS</option>
            <option value="reject">IS NOT</option>
          </select>
          {row.type === "limit_clicks" ? (
            <input
              aria-label={`Filter values ${idx + 1}`}
              type="number"
              min={1}
              className="tc-input w-32"
              placeholder="e.g. 1000"
              value={row.values[0] ?? ""}
              onChange={(e) =>
                commit(
                  rows.map((r, i) =>
                    i === idx
                      ? {
                          ...r,
                          values: e.target.value ? [String(Math.max(1, Math.floor(Number(e.target.value) || 1)))] : [],
                        }
                      : r,
                  ),
                )
              }
            />
          ) : row.type === "uniqueness" ? null : (
            <input
              aria-label={`Filter values ${idx + 1}`}
              className="tc-input min-w-0 flex-1"
              placeholder={row.type === "country" ? "US, DE, … (comma separated)" : "value1, value2, …"}
              value={row.values.join(", ")}
              onChange={(e) =>
                commit(
                  rows.map((r, i) =>
                    i === idx
                      ? {
                          ...r,
                          values: e.target.value
                            .split(",")
                            .map((x) => x.trim())
                            .filter(Boolean),
                        }
                      : r,
                  ),
                )
              }
            />
          )}
          {/* #142：Country 行 Insert from a list —— 展开所选 geo profile 的 ISO2 码集（并集去重）。 */}
          {row.type === "country" && geoProfiles.length > 0 && (
            <select
              aria-label={`Insert from a list ${idx + 1}`}
              className="tc-select"
              value=""
              onChange={(e) => {
                const p = geoProfiles.find((g) => g.id === e.target.value);
                if (!p) return;
                commit(
                  rows.map((r, i) => (i === idx ? { ...r, values: [...new Set([...r.values, ...p.countries])] } : r)),
                );
              }}
            >
              <option value="">Insert from a list…</option>
              {geoProfiles.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            aria-label={`Remove filter ${idx + 1}`}
            className="tc-btn"
            onClick={() => commit(rows.filter((_, i) => i !== idx))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="tc-btn"
        aria-label="Add filter"
        data-testid="flow-filters-add"
        onClick={() => setRows([...rows, { type: "country", values: [] }])}
      >
        Add filter
      </button>
      {rows.some((r) => !STRUCTURED_TYPES.includes(r.type)) && (
        <p className="text-xs text-[var(--tc-muted)]">
          Untyped rows are stored as-is; their click-time filtering semantics are pending.
        </p>
      )}
    </div>
  );
}

function RowsEditor({
  label,
  urlValues,
  value,
  onChange,
}: {
  label: string;
  urlValues?: boolean;
  value: string;
  onChange: (next: string) => void;
}) {
  // 本地保留空行，避免“点 Add 后尚未命名就被序列化过滤掉”。
  const [rows, setRows] = useState<RowEntry[]>(() => parseRows(value));
  // #84：props 变化重置行——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    setRows(parseRows(value));
  }
  const commit = (next: RowEntry[]) => {
    setRows(next);
    onChange(rowsToJson(next));
  };
  return (
    <div className="space-y-2" data-testid={`rows-${label.toLowerCase().replace(/\s+/g, "-")}`}>
      {rows.map((row, idx) => (
        <div key={idx} className="flex items-center gap-2">
          <input
            aria-label={`${label} name ${idx + 1}`}
            className="tc-input w-[40%]"
            placeholder="name"
            value={row.name}
            onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))}
          />
          <input
            aria-label={`${label} value ${idx + 1}`}
            className="tc-input min-w-0 flex-1"
            placeholder={urlValues ? "https://…" : "value"}
            value={row.value}
            onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))}
          />
          <button
            type="button"
            aria-label={`Remove ${label} ${idx + 1}`}
            className="tc-btn"
            onClick={() => commit(rows.filter((_, i) => i !== idx))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="tc-btn"
        aria-label={`Add ${label}`}
        onClick={() => setRows([...rows, { name: "", value: "" }])}
      >
        Add row
      </button>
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
        Stored in the LANDING_PAGE_CACHE KV namespace (max 5 MiB, .zip only). The archive is kept as-is; it is not
        extracted in this build.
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
        <button
          type="button"
          className="tc-btn"
          disabled={!html.trim()}
          title={html.trim() ? undefined : "Add HTML content to preview"}
          onClick={() => setPreview((v) => !v)}
        >
          {preview ? "Hide preview" : "Preview"}
        </button>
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
  landingOptions,
  offerOptions,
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
  landingOptions: Array<{ value: string; label: string }>;
  offerOptions: Array<{ value: string; label: string }>;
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
                onModeChange(value);
                if (value !== "landings") {
                  onChange({ landing_offer_mode: "paired" });
                  onLandingPoolChange([]);
                  onOfferPoolChange([]);
                } else if (independent) {
                  onChange({ offer_id: "", landing_id: "", direct_url: "", action_type: "", action_payload: "" });
                  onRowsChange([]);
                }
              }}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {error && (
        <p role="alert" data-testid="flow-schema-error" className="text-sm text-[var(--tc-neg)]">
          {error}
          {mode === null &&
            ` Existing click behavior: ${runtime.mode === "direct" ? "Direct URL" : runtime.mode === "action" ? `Action (${runtime.actionType})` : "Landing pages & offers"}. All configured targets are shown below; saving a selected mode removes its inactive targets.`}
        </p>
      )}
      {(mode === "landings" || mode === null) && (
        <>
          <label className="block space-y-2 text-sm">
            <span>Landing and Offer allocation</span>
            <select
              aria-label="Landing and Offer allocation"
              className="tc-select w-full"
              value={independent ? "independent" : "paired"}
              onChange={(event) => {
                const next = event.target.value;
                onChange({
                  landing_offer_mode: next,
                  ...(next === "independent"
                    ? {
                        state: "inactive",
                        offer_id: "",
                        landing_id: "",
                        direct_url: "",
                        action_type: "",
                        action_payload: "",
                      }
                    : {}),
                });
                if (next === "independent") onRowsChange([]);
                else {
                  onLandingPoolChange([]);
                  onOfferPoolChange([]);
                }
              }}
            >
              <option value="paired">Paired rows (existing behavior)</option>
              <option value="independent">Independent pools (inactive draft)</option>
            </select>
          </label>
          <p className="text-xs text-[var(--tc-muted)]">
            Changing allocation clears conflicting targets. Paired rows are never split into independent pools.
          </p>
          {independent ? (
            <>
              <p role="status" className="text-sm text-[var(--tc-muted)]">
                Independent pools are draft only. Traffic and landing-page CTA are not available.
              </p>
              <FlowPoolEditor
                label="Landing"
                rows={landingPool}
                onChange={onLandingPoolChange}
                options={landingOptions}
              />
              <FlowPoolEditor label="Offer" rows={offerPool} onChange={onOfferPoolChange} options={offerOptions} />
            </>
          ) : (
            <FlowRowsEditor
              rows={rows}
              onChange={onRowsChange}
              landingOptions={landingOptions}
              offerOptions={offerOptions}
            />
          )}
          <label className="block space-y-2 text-sm">
            <span>Offer selection</span>
            <select
              aria-label="Offer selection"
              className="tc-select w-full"
              value={String(form.offer_selection ?? "before_click")}
              onChange={(e) => onChange({ offer_selection: e.target.value })}
            >
              <option value="before_click">Before Click</option>
              <option value="after_click" disabled>
                After Click (legacy value; not implemented)
              </option>
            </select>
          </label>
          {form.offer_selection === "after_click" && !independent && (
            <p className="text-xs text-[var(--tc-muted)]">
              This legacy value is preserved. Offer selection currently happens before the landing page; After Click is
              not implemented.
            </p>
          )}
        </>
      )}
      {(mode === "direct" || mode === null) && (
        <label className="block space-y-2 text-sm">
          <span>Direct URL</span>
          <input
            aria-label="Direct URL"
            data-testid="flow-direct-url"
            className="tc-input w-full"
            placeholder="https://…"
            value={String(form.direct_url ?? "")}
            onChange={(e) => onChange({ direct_url: e.target.value })}
          />
        </label>
      )}
      {(mode === "action" || mode === null) && (
        <>
          <label className="block space-y-2 text-sm">
            <span>Action type</span>
            <select
              aria-label="Action type"
              data-testid="flow-action-type"
              className="tc-select w-full"
              value={String(form.action_type ?? "")}
              onChange={(e) => onChange({ action_type: e.target.value })}
            >
              <option value="">Choose an Action</option>
              {["show_text", "show_html", "show_404", "do_nothing"].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          {["show_text", "show_html"].includes(String(form.action_type)) && (
            <label className="block space-y-2 text-sm">
              <span>Action payload</span>
              <textarea
                aria-label="Action payload"
                data-testid="flow-action-payload"
                rows={4}
                className="tc-input h-auto w-full py-2 text-sm"
                value={String(form.action_payload ?? "")}
                onChange={(e) => onChange({ action_payload: e.target.value })}
              />
            </label>
          )}
        </>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer">Advanced legacy delivery</summary>
        <p className="my-2 text-xs text-[var(--tc-muted)]">
          Historical delivery metadata is preserved separately from the Schema mode.
        </p>
        <label className="block space-y-2">
          <span>Legacy delivery</span>
          <select
            aria-label="Legacy delivery"
            className="tc-select w-full"
            value={String(form.schema_type ?? "redirect")}
            onChange={(e) => onChange({ schema_type: e.target.value })}
          >
            {["redirect", "preload", "action"].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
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

/** #106-S1：Monitoring 任务（/api/admin/flows/:id/monitoring-tasks；S1=CRUD+手动 Run，只求值）。 */
interface MonitoringTask {
  id: number;
  flow_id: number;
  target_type: string;
  target_value: string;
  condition_type: string;
  condition_value: string | null;
  action_type: string;
  action_value: string | null;
  interval_minutes: number;
  state: string;
  last_run_at: string | null;
  last_result: string | null;
}
const EMPTY_TASK_FORM: Record<string, string> = {
  target_type: "url",
  target_value: "",
  condition_type: "url_is_down",
  condition_value: "",
  action_type: "disable_flow",
  action_value: "",
  interval_minutes: "15",
  state: "active",
};
const taskToForm = (t: MonitoringTask): Record<string, string> => ({
  target_type: t.target_type,
  target_value: t.target_value,
  condition_type: t.condition_type,
  condition_value: t.condition_value ?? "",
  action_type: t.action_type,
  action_value: t.action_value ?? "",
  interval_minutes: String(t.interval_minutes),
  state: t.state,
});

export default function EntityEditor({ name }: { name: EntityName }) {
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  const { id } = useParams();
  const isNew = !id || id === "new";
  const navigate = useNavigate();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ["entity", name, id],
    queryFn: () => getEntity(name, id!),
    enabled: !isNew,
    retry: false,
  });

  const [form, setForm] = useState<Record<string, string | number>>(() => rowToForm(config));
  const [tab, setTab] = useState(ui.tabs?.[0] ?? "");
  const [copied, setCopied] = useState(false);
  // #71：tracking method 切换（链接签发期 UI 语义，不持久化）。
  const [trackingMethod, setTrackingMethod] = useState<"js" | "code">("js");
  const [flowOpen, setFlowOpen] = useState(false);
  const [favouriteFlowsOnly, setFavouriteFlowsOnly] = useState(false);
  const [flowForm, setFlowForm] = useState<FlowForm>(EMPTY_FLOW);
  const [flowTab, setFlowTab] = useState("Main");
  const [newFlowMode, setNewFlowMode] = useState<FlowSchemaMode>("landings");
  const [newFlowRows, setNewFlowRows] = useState<FlowRowEntry[]>([]);
  const [newLandingPool, setNewLandingPool] = useState<FlowPoolEntry[]>([]);
  const [newOfferPool, setNewOfferPool] = useState<FlowPoolEntry[]>([]);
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
  // #106-S1：Monitoring 任务编辑态（即时 CRUD，不随表单 Save；null=表单关闭）。
  const [taskForm, setTaskForm] = useState<Record<string, string> | null>(null);
  const [taskEditingId, setTaskEditingId] = useState<string | null>(null);
  const [monitoringError, setMonitoringError] = useState("");
  // #69：Domains 批量创建——"Add more" 追加 hostname 行；提交时前端循环逐条 POST。
  const [moreHosts, setMoreHosts] = useState<string[]>([]);
  const [batchResult, setBatchResult] = useState<{
    created: string[];
    failed: Array<{ hostname: string; reason: string }>;
  } | null>(null);

  // #84：查询返回载入表单——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  // seenQData 初值 null=未捕获：从缓存已加载的列表页打开时首渲染 q.data 即 truthy，
  // 差异比较须以「捕获状态」为前提（初值捕获则条件恒不成立）。
  const [seenQData, setSeenQData] = useState<unknown>(null);
  if (q.isSuccess && !q.isFetching && q.data && seenQData === null) {
    setSeenQData(q.data);
    setForm(rowToForm(config, q.data));
    // #104-S1：flows 编辑回显多行 rotation 行（GET /:id 附带 schema_rows）。
    const rd = q.data as Record<string, unknown>;
    if (name === "flows") {
      setSchemaLoadError("");
      setForm({ ...rowToForm(config, q.data), landing_offer_mode: String(rd.landing_offer_mode ?? "paired") });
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
    }
  }

  const close = () => navigate(config.path);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") navigate(config.path);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, config.path]);

  const listsInvalid =
    name === "campaigns" && campaignListsInvalid(form.blacklist ?? "", form.whitelist ?? "", form.block_redirect ?? "");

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

  const body = () => {
    const out: Record<string, unknown> = {};
    for (const f of config.fields) out[f.key] = fieldValue(f, form[f.key] ?? "");
    // #104-S1：flows 编辑页始终携带 rows 键（空数组 = 清空行）；其余实体不动。
    if (name === "flows") {
      if (schemaLoadError) throw new Error(schemaLoadError);
      return { ...out, ...flowSchemaPayload(form, flowRowsToJson(schemaRows), schemaMode, poolDraft) };
    }
    return out;
  };

  const save = useMutation({
    mutationFn: () => {
      if (!isNew && (!q.isSuccess || seenQData === null)) throw new Error("Load the object before saving");
      return isNew ? createEntity(name, body()) : updateEntity(name, id!, body());
    },
    onSuccess: () => {
      void refreshEntityCache(qc, name, isNew ? [] : [id!]);
      if (isNew || ui.editor === "modal") navigate(config.path);
    },
  });

  const remove = useMutation({
    mutationFn: () => deleteEntity(name, id!),
    onSuccess: () => {
      void refreshEntityCache(qc, name, [id!]);
      navigate(config.path);
    },
  });

  // #105：Flows 面板行级动作——Archive（复用 DELETE = 归档语义）/Clone（POST 复制本行）。
  const archiveFlow = useMutation({
    mutationFn: (flowId: string) => deleteEntity("flows", flowId),
    onSuccess: (_, flowId) => {
      void refreshEntityCache(qc, "flows", [flowId]);
      flowStatsQ.refetch();
      setFlowActionError("");
    },
    onError: (e: unknown) => setFlowActionError(e instanceof Error ? e.message : String(e)),
  });
  const cloneFlow = useMutation({
    mutationFn: (f: Record<string, unknown>) => duplicateFlow(String(f.id)),
    onSuccess: () => {
      void refreshEntityCache(qc, "flows");
      setFlowActionError("");
    },
    onError: (e: unknown) => setFlowActionError(e instanceof Error ? e.message : String(e)),
  });

  const tracking = useMutation({
    mutationFn: () => createTrackingLink(id!, String(form.default_offer_id ?? "") || undefined),
  });
  // #71：URL query 只读展示——点击侧把参数拼到 Offer URL 后（与 ct3 token 参数一一对应）。
  // 开关关闭的参数不出现（Keitaro 语义：只列启用项），se_referrer 空值不渲染。
  const trackingQuery = useMemo(() => {
    if (!tracking.data) return "";
    const u = new URL(tracking.data.url);
    const token = u.pathname.split("/").pop() ?? "";
    const params = new URLSearchParams({ subid: "{clickId}" });
    if (form.send_se_referrer === 1) params.set("se_referrer", "{referrer}");
    if (form.use_title_as_keyword === 1) params.set("keyword", "{title}");
    if (form.send_query_params === 1) params.set("q_params", "1");
    params.set("token", token);
    return params.toString();
  }, [tracking.data, form.send_se_referrer, form.use_title_as_keyword, form.send_query_params]);

  // #69：批量提交——首行走 save（带全部字段），余下 hostname 行只带 hostname 循环 POST；
  // 单条失败不中断其他，结束后给 {created, failed} 明细。
  const batchSave = async () => {
    setBatchResult(null);
    const hosts = moreHosts.map((h) => h.trim()).filter(Boolean);
    if (hosts.length === 0) {
      save.mutate();
      return;
    }
    const payload = body();
    const created: string[] = [];
    const failed: Array<{ hostname: string; reason: string }> = [];
    const first = { ...payload, hostname: String(form.hostname ?? "").trim() || hosts[0] };
    const rest = first.hostname === hosts[0] && hosts.length > 1 ? hosts.slice(1) : hosts;
    try {
      await createEntity(name, first);
      created.push(String(first.hostname));
    } catch (e) {
      failed.push({ hostname: String(first.hostname), reason: (e as Error).message });
    }
    for (const hostname of rest) {
      try {
        await createEntity(name, { ...payload, hostname });
        created.push(hostname);
      } catch (e) {
        failed.push({ hostname, reason: (e as Error).message });
      }
    }
    void refreshEntityCache(qc, name);
    setMoreHosts([]);
    setBatchResult({ created, failed });
    if (failed.length === 0) setForm((s) => ({ ...s, hostname: "" }));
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
  const campaignFlows = useMemo(
    () => (flowsQ.data ?? []).filter((f) => String(f.campaign_id ?? "") === String(id)),
    [flowsQ.data, id],
  );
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
  const flowStats = useMemo(() => {
    const out = new Map<string, { clicks: number; uniques: number; bots: number }>();
    for (const r of flowStatsQ.data?.rows ?? []) {
      const key = String(r.values?.[0] ?? "");
      if (key) out.set(key, { clicks: r.clicks, uniques: r.uniques, bots: r.bots });
    }
    return out;
  }, [flowStatsQ.data]);

  // #106-S1：Monitoring 任务 CRUD + 手动 Run（flows 编辑页 Monitoring tab）。
  const tasksQ = useQuery({
    queryKey: ["monitoring-tasks", id],
    queryFn: () => apiFetch<{ ok: boolean; tasks: MonitoringTask[] }>(`/api/admin/flows/${id}/monitoring-tasks`),
    enabled: name === "flows" && !isNew,
    retry: false,
  });
  const invalidateTasks = () => qc.invalidateQueries({ queryKey: ["monitoring-tasks", id] });
  const saveTask = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      apiFetch(
        taskEditingId
          ? `/api/admin/flows/${id}/monitoring-tasks/${taskEditingId}`
          : `/api/admin/flows/${id}/monitoring-tasks`,
        {
          method: taskEditingId ? "PUT" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      ),
    onSuccess: () => {
      invalidateTasks();
      setTaskForm(null);
      setTaskEditingId(null);
      setMonitoringError("");
    },
    onError: (e: unknown) => setMonitoringError(e instanceof Error ? e.message : String(e)),
  });
  const runTask = useMutation({
    mutationFn: (taskId: string) =>
      apiFetch(`/api/admin/flows/${id}/monitoring-tasks/${taskId}/run`, { method: "POST" }),
    onSuccess: invalidateTasks,
    onError: (e: unknown) => setMonitoringError(e instanceof Error ? e.message : String(e)),
  });
  const deleteTask = useMutation({
    mutationFn: (taskId: string) => apiFetch(`/api/admin/flows/${id}/monitoring-tasks/${taskId}`, { method: "DELETE" }),
    onSuccess: invalidateTasks,
    onError: (e: unknown) => setMonitoringError(e instanceof Error ? e.message : String(e)),
  });

  // #73：Create Flow 弹层的 Offer/Landing 选择器——选项来自本 campaign 归属的对象（campaign_id 过滤）。
  const offersQ = useQuery({
    queryKey: ["entities", "offers"],
    queryFn: () => listAllEntities("offers"),
    enabled: name === "campaigns" && !isNew,
    retry: false,
  });
  const landingsQ = useQuery({
    queryKey: ["entities", "landings"],
    queryFn: () => listAllEntities("landings"),
    enabled: name === "campaigns" && !isNew,
    retry: false,
  });
  const campaignOffers = offersQ.data ?? [];
  const campaignLandings = useMemo(
    () => (landingsQ.data ?? []).filter((l) => String(l.campaign_id ?? "") === String(id)),
    [landingsQ.data, id],
  );

  // #22：Group 字段的下拉选项来自 Groups 对象；历史值不在列表时仍保留为可选项。
  const groupsQ = useQuery({
    queryKey: ["entities", "groups"],
    queryFn: () => listAllEntities("groups"),
    enabled: config.fields.some((f) => f.type === "group"),
    retry: false,
  });

  // 模板字段的选项来自 settings → Templates 的模板库；与 Group 下拉一样，历史值保留可选。
  const templatesQ = useQuery({
    queryKey: ["settings"],
    queryFn: fetchSettings,
    enabled: config.fields.some((f) => f.type === "template"),
    retry: false,
  });

  // #73：entityRef 字段（flows 的 campaign_id/offer_id/landing_id）——选项来自对应对象全量列表，
  // 历史值（手填 ID 或已删除对象）不在列表时保留为可选项。
  const entityRefEntities = useMemo(() => {
    const ents = new Set<EntityName>();
    for (const f of config.fields) if (f.type === "entityRef" && f.refEntity) ents.add(f.refEntity);
    return [...ents];
  }, [config.fields]);
  const refQs = useQueries({
    queries: entityRefEntities.map((ent) => ({
      queryKey: ["entities", ent],
      queryFn: () => listAllEntities(ent),
      retry: false,
      enabled: entityRefEntities.length > 0,
    })),
  });
  const refOptions = useMemo(() => {
    const out: Partial<Record<EntityName, Array<{ value: string; label: string }>>> = {};
    entityRefEntities.forEach((ent, i) => {
      out[ent] = (refQs[i]?.data ?? []).map((r) => ({
        value: String(r.id ?? ""),
        label: String(r.name ?? r.id ?? ""),
      }));
    });
    return out;
  }, [entityRefEntities, refQs]);

  const hasGroupField = config.fields.some((f) => f.type === "group");
  const hasTemplateField = config.fields.some((f) => f.type === "template");
  const selectorCatalogLoading =
    (hasGroupField && groupsQ.isLoading) ||
    (hasTemplateField && templatesQ.isLoading) ||
    refQs.some((query) => query.isLoading);
  const selectorCatalogError =
    (hasGroupField && groupsQ.isError) ||
    (hasTemplateField && templatesQ.isError) ||
    refQs.some((query) => query.isError);
  const selectorCatalogBlocked = selectorCatalogLoading || selectorCatalogError;
  const flowDestinationCatalogLoading = offersQ.isLoading || landingsQ.isLoading;
  const flowDestinationCatalogError = offersQ.isError || landingsQ.isError;

  const createFlow = useMutation({
    mutationFn: () =>
      createEntity("flows", {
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
        ...flowSchemaPayload({ ...flowForm }, flowRowsToJson(newFlowRows), newFlowMode, inlinePoolDraft),
      }),
    onSuccess: () => {
      void refreshEntityCache(qc, "flows");
      setFlowOpen(false);
      setFlowForm(EMPTY_FLOW);
      setNewFlowRows([]);
      setNewLandingPool([]);
      setNewOfferPool([]);
      setNewFlowMode("landings");
      setFlowTab("Main");
    },
  });

  const err = q.error ?? save.error ?? remove.error;
  const detailBlocked = !isNew && (!q.isSuccess || seenQData === null);
  const detailError = (
    <div className="px-6 py-5" role="alert">
      <p className="mb-3 text-sm text-[var(--tc-neg)]">{(q.error as Error | null)?.message}</p>
      <button type="button" className="tc-btn" onClick={() => void q.refetch()}>
        Retry
      </button>
    </div>
  );

  const renderField = (f: FieldConfig, autoFocus = false) => {
    const common = {
      "aria-label": f.label,
      className: "tc-input w-full",
    };
    if (f.type === "textarea") {
      return (
        <textarea
          aria-label={f.label}
          rows={4}
          className="tc-input h-auto w-full py-2 font-mono text-xs"
          value={String(form[f.key] ?? "")}
          onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
        />
      );
    }
    if (f.type === "select") {
      return (
        <select
          aria-label={f.label}
          className="tc-select w-full"
          value={String(form[f.key] ?? "")}
          onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
        >
          {(f.options ?? []).map((o) => (
            <option
              key={o.value}
              value={o.value}
              disabled={
                name === "flows" &&
                f.key === "state" &&
                schemaMode === "landings" &&
                form.landing_offer_mode === "independent" &&
                o.value === "active"
              }
            >
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    if (f.type === "group") {
      const current = String(form[f.key] ?? "");
      const names = (groupsQ.data ?? []).map((g) => String(g.name ?? "")).filter(Boolean);
      if (current && !names.includes(current)) names.push(current);
      return (
        <>
          {groupsQ.isLoading && <p role="status">Loading groups…</p>}
          {groupsQ.isError && (
            <p role="alert" className="text-[var(--tc-danger)]">
              Groups unavailable: {(groupsQ.error as Error).message}{" "}
              <button type="button" className="tc-link" onClick={() => void groupsQ.refetch()}>
                Retry groups
              </button>
            </p>
          )}
          <select
            aria-label={f.label}
            className="tc-select w-full"
            value={current}
            disabled={groupsQ.isLoading || groupsQ.isError}
            onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
          >
            <option value="">—</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </>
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
      const current = String(form[f.key] ?? "");
      const opts = [...(refOptions[f.refEntity ?? "offers"] ?? [])];
      if (current && !opts.some((o) => o.value === current)) opts.push({ value: current, label: current });
      const query = refQs[entityRefEntities.indexOf(f.refEntity ?? "offers")];
      return (
        <>
          {query?.isLoading && <p role="status">Loading {f.refEntity}…</p>}
          {query?.isError && (
            <p role="alert" className="text-[var(--tc-danger)]">
              {f.refEntity} unavailable: {(query.error as Error).message}{" "}
              <button type="button" className="tc-link" onClick={() => void query.refetch()}>
                Retry {f.refEntity}
              </button>
            </p>
          )}
          <select
            aria-label={f.label}
            className="tc-select w-full"
            value={current}
            disabled={
              query?.isLoading ||
              query?.isError ||
              (name === "flows" &&
                schemaMode === "landings" &&
                form.landing_offer_mode === "independent" &&
                ["offer_id", "landing_id"].includes(f.key))
            }
            onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
          >
            <option value="">—</option>
            {opts.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </>
      );
    }
    if (f.type === "checkbox") {
      return (
        <input
          type="checkbox"
          aria-label={f.label}
          checked={Number(form[f.key]) === 1}
          onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.checked ? 1 : 0 }))}
        />
      );
    }
    return (
      <input
        {...common}
        autoFocus={autoFocus}
        type={f.type === "number" ? "number" : "text"}
        required={f.required}
        placeholder={f.placeholder}
        value={String(form[f.key] ?? "")}
        onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
      />
    );
  };

  const fieldByKey = (key: string) => config.fields.find((f) => f.key === key);

  const tabKeys = TAB_FIELDS[name][tab] ?? [];

  const formBody = (keys: string[]) => (
    <div className="space-y-5">
      {keys.map((key) => {
        const f = fieldByKey(key);
        if (!f) return null;
        // #16：Redirect type 只对非 Local offer 有意义；类型切换时同步显示/隐藏。
        if (name === "offers" && key === "redirect_type" && String(form.offer_type ?? "local") === "local") {
          return null;
        }
        const rowField = ROW_FIELDS[name]?.[key];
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
                value={String(form[key] ?? "")}
                onChange={(next) => setForm((s) => ({ ...s, [key]: next }))}
              />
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
                Forced = 强制 rotation（Forced 组按 position 优先拦截点击，#101 已接线）。
              </p>
            </fieldset>
          );
        }
        if (name === "flows" && key === "filters") {
          return (
            <div key={key} className="space-y-2">
              <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
              <FlowFiltersEditor
                value={String(form.filters ?? "")}
                onChange={(next) => setForm((s) => ({ ...s, filters: next }))}
              />
            </div>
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
                <button
                  type="button"
                  className="tc-btn"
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
                </button>
                <label className="tc-btn cursor-pointer">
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
                </label>
              </div>
              {(schemaTransferError || schemaLoadError) && (
                <p role="alert" className="text-sm text-[var(--tc-neg)]">
                  {schemaTransferError || schemaLoadError}
                </p>
              )}
              {schemaLoadError && (
                <button
                  type="button"
                  className="tc-btn"
                  onClick={() => {
                    setSeenQData(null);
                    void q.refetch();
                  }}
                >
                  Reload Flow schema
                </button>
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
                landingOptions={refOptions.landings ?? []}
                offerOptions={refOptions.offers ?? []}
              />
            </div>
          );
        }
        if (name === "flows" && key === "monitoring_panel") {
          const tasks = tasksQ.data?.tasks ?? [];
          const needsConditionValue =
            taskForm?.condition_type === "contains" || taskForm?.condition_type === "not_contains";
          return (
            <div key={key} data-testid="flow-monitoring-panel" className="space-y-3">
              {monitoringError && (
                <p role="alert" data-testid="monitoring-error" className="text-sm text-[var(--tc-danger)]">
                  {monitoringError}
                </p>
              )}
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-[var(--tc-text)]">Tasks</span>
                <button
                  type="button"
                  className="tc-btn"
                  data-testid="monitoring-add"
                  onClick={() => {
                    setTaskForm({ ...EMPTY_TASK_FORM });
                    setTaskEditingId(null);
                    setMonitoringError("");
                  }}
                >
                  Add task
                </button>
              </div>
              {tasks.length === 0 && !taskForm && (
                <p className="text-sm text-[var(--tc-muted)]" data-testid="flow-monitoring-empty">
                  There are no tasks for monitoring yet.
                </p>
              )}
              <div className="space-y-2">
                {tasks.map((t) => (
                  <div
                    key={t.id}
                    data-testid={`monitoring-task-${t.id}`}
                    className="flex flex-wrap items-center gap-2 rounded border border-[var(--tc-border)] px-3 py-2 text-sm"
                  >
                    <span className="min-w-0 max-w-[16rem] truncate" data-testid={`monitoring-target-${t.id}`}>
                      {t.target_type === "url" ? t.target_value : `Offer #${t.target_value}`}
                    </span>
                    <span className="text-[var(--tc-muted)]">
                      {t.condition_type === "contains" || t.condition_type === "not_contains"
                        ? `${t.condition_type} "${t.condition_value ?? ""}"`
                        : t.condition_type}
                    </span>
                    <span className="text-[var(--tc-muted)]">→ {t.action_type}</span>
                    <span className="text-[var(--tc-muted)]">every {t.interval_minutes}m</span>
                    {t.state === "paused" && (
                      <span className="rounded bg-[var(--tc-border)] px-1.5 py-0.5 text-xs">Paused</span>
                    )}
                    <span className="ml-auto text-[var(--tc-muted)]" data-testid={`monitoring-result-${t.id}`}>
                      {t.last_run_at
                        ? `${t.last_result ?? ""} · ${t.last_run_at.slice(0, 16).replace("T", " ")}`
                        : "never run"}
                    </span>
                    <button
                      type="button"
                      className="tc-btn"
                      data-testid={`monitoring-run-${t.id}`}
                      disabled={runTask.isPending}
                      onClick={() => runTask.mutate(String(t.id))}
                    >
                      Run now
                    </button>
                    <button
                      type="button"
                      className="tc-btn"
                      data-testid={`monitoring-edit-${t.id}`}
                      onClick={() => {
                        setTaskForm(taskToForm(t));
                        setTaskEditingId(String(t.id));
                        setMonitoringError("");
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="tc-btn text-[var(--tc-danger)]"
                      data-testid={`monitoring-delete-${t.id}`}
                      onClick={() => deleteTask.mutate(String(t.id))}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
              {taskForm && (
                // 嵌套在外层 entity-form 内——禁用 <form>/submit（非法嵌套会吞提交事件，trace 实证 0 请求），
                // 改 div + type="button" 直挂 mutate（LandingZipPanel 同款先例）。
                <div data-testid="monitoring-form" className="space-y-3 rounded border border-[var(--tc-border)] p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block space-y-1 text-sm">
                      <span>Target type</span>
                      <select
                        aria-label="Target type"
                        className="tc-select w-full"
                        value={taskForm.target_type}
                        onChange={(e) => setTaskForm((s) => ({ ...s!, target_type: e.target.value }))}
                      >
                        <option value="url">URL</option>
                        <option value="offer">Offer</option>
                      </select>
                    </label>
                    <label className="block space-y-1 text-sm">
                      <span>Target</span>
                      <input
                        aria-label="Target"
                        className="tc-input w-full"
                        value={taskForm.target_value}
                        placeholder={taskForm.target_type === "url" ? "https://example.com/lp" : "Offer ID"}
                        onChange={(e) => setTaskForm((s) => ({ ...s!, target_value: e.target.value }))}
                      />
                    </label>
                    <label className="block space-y-1 text-sm">
                      <span>Condition</span>
                      <select
                        aria-label="Condition"
                        className="tc-select w-full"
                        value={taskForm.condition_type}
                        onChange={(e) => setTaskForm((s) => ({ ...s!, condition_type: e.target.value }))}
                      >
                        <option value="url_is_down">URL is down</option>
                        <option value="contains">Contains</option>
                        <option value="not_contains">Not contains</option>
                        <option value="always">Always</option>
                      </select>
                    </label>
                    {needsConditionValue && (
                      <label className="block space-y-1 text-sm">
                        <span>Condition value</span>
                        <input
                          aria-label="Condition value"
                          className="tc-input w-full"
                          value={taskForm.condition_value}
                          onChange={(e) => setTaskForm((s) => ({ ...s!, condition_value: e.target.value }))}
                        />
                      </label>
                    )}
                    <label className="block space-y-1 text-sm">
                      <span>Action</span>
                      <select
                        aria-label="Action"
                        className="tc-select w-full"
                        value={taskForm.action_type}
                        onChange={(e) => setTaskForm((s) => ({ ...s!, action_type: e.target.value }))}
                      >
                        <option value="disable_flow">Disable flow</option>
                        <option value="replace_direct_url">Replace to</option>
                        <option value="webhook">Webhook</option>
                      </select>
                    </label>
                    {taskForm.action_type !== "disable_flow" && (
                      <label className="block space-y-1 text-sm">
                        <span>Action value</span>
                        <input
                          aria-label="Action value"
                          className="tc-input w-full"
                          value={taskForm.action_value}
                          placeholder={
                            taskForm.action_type === "replace_direct_url"
                              ? "https://backup.example/lp"
                              : "https://hook.example/n"
                          }
                          onChange={(e) => setTaskForm((s) => ({ ...s!, action_value: e.target.value }))}
                        />
                      </label>
                    )}
                    <label className="block space-y-1 text-sm">
                      <span>Interval (minutes)</span>
                      <input
                        aria-label="Interval minutes"
                        type="number"
                        min={1}
                        max={1440}
                        className="tc-input w-full"
                        value={taskForm.interval_minutes}
                        onChange={(e) => setTaskForm((s) => ({ ...s!, interval_minutes: e.target.value }))}
                      />
                    </label>
                    <label className="block space-y-1 text-sm">
                      <span>State</span>
                      <select
                        aria-label="Task state"
                        className="tc-select w-full"
                        value={taskForm.state}
                        onChange={(e) => setTaskForm((s) => ({ ...s!, state: e.target.value }))}
                      >
                        <option value="active">Active</option>
                        <option value="paused">Paused</option>
                      </select>
                    </label>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      className="tc-btn"
                      onClick={() => {
                        setTaskForm(null);
                        setTaskEditingId(null);
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="tc-btn"
                      data-testid="monitoring-save"
                      onClick={() =>
                        saveTask.mutate({
                          target_type: taskForm.target_type,
                          target_value: taskForm.target_value,
                          condition_type: taskForm.condition_type,
                          condition_value: taskForm.condition_value ? taskForm.condition_value : null,
                          action_type: taskForm.action_type,
                          action_value: taskForm.action_value ? taskForm.action_value : null,
                          interval_minutes: Number(taskForm.interval_minutes) || 15,
                          state: taskForm.state,
                        })
                      }
                    >
                      {taskEditingId ? "Save task" : "Create task"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        }
        const first = keys[0] === key;
        return (
          <label key={key} className="block space-y-2 text-sm">
            <span className="block text-[var(--tc-text)]">{f.label}</span>
            {renderField(f, first)}
            {f.helpText && <span className="block text-xs text-[var(--tc-muted)]">{f.helpText}</span>}
          </label>
        );
      })}
    </div>
  );

  const footer = (label: string) => (
    <div className="flex items-center gap-2 border-t border-[var(--tc-border)] px-6 py-4">
      {!isNew && (
        <button
          type="button"
          className="mr-auto text-sm text-[var(--tc-danger)]"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(`Delete this ${config.singular}?`)) remove.mutate();
          }}
        >
          Delete
        </button>
      )}
      <button type="button" className="tc-btn" onClick={close}>
        Cancel
      </button>
      <button
        type="submit"
        className="tc-btn tc-btn-primary"
        disabled={save.isPending || Boolean(schemaError) || detailBlocked || selectorCatalogBlocked}
        form="entity-form"
      >
        {save.isPending ? "Saving…" : label}
      </button>
    </div>
  );

  // —— Campaign：整页分栏编辑器 ——
  if (ui.editor === "campaign") {
    return (
      <section data-testid="campaign-editor">
        <h1 className="sr-only">{config.singular} 编辑器</h1>
        {err && !q.isError && (
          <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
            {(err as Error).message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--tc-border)] pb-3">
          <input
            aria-label="Campaign name"
            className="tc-input w-[485px] max-w-full"
            placeholder="Campaign name"
            value={String(form.name ?? "")}
            onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))}
          />
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              className="tc-btn tc-btn-primary"
              disabled={
                save.isPending ||
                detailBlocked ||
                listsInvalid ||
                selectorCatalogBlocked ||
                !String(form.name ?? "").trim()
              }
              onClick={() => {
                if (!selectorCatalogBlocked) save.mutate();
              }}
            >
              {save.isPending ? "Saving…" : isNew ? "Create" : "Save"}
            </button>
            <button type="button" className="tc-btn tc-icon-btn" disabled title="Short link (F7)">
              <Icon name="external" width={16} height={16} />
            </button>
            <button type="button" className="tc-btn" disabled title="Log (F7)">
              Log
            </button>
          </div>
        </div>

        <div className="flex min-h-[560px] flex-col lg:flex-row">
          <div className="w-full border-r border-[var(--tc-border)] px-4 py-4 lg:w-[400px]">
            {!isNew && !q.isError && seenQData === null ? (
              <p className="text-sm text-[var(--tc-muted)]">Loading…</p>
            ) : q.isError ? (
              detailError
            ) : (
              <form
                id="entity-form"
                data-testid="entity-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!selectorCatalogBlocked) save.mutate();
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
                      onClick={() => setTab(t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <div className="py-5">
                  {selectorCatalogBlocked && (
                    <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
                      A selector catalog is still loading or unavailable. Retry it before saving.
                    </p>
                  )}
                  {listsInvalid && tab !== "Lists" && (
                    <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
                      Fix the invalid entries in the{" "}
                      <button type="button" className="tc-link" onClick={() => setTab("Lists")}>
                        Lists
                      </button>{" "}
                      tab before saving.
                    </p>
                  )}
                  {tab === "Lists" ? (
                    <CampaignLists
                      blacklist={String(form.blacklist ?? "")}
                      whitelist={String(form.whitelist ?? "")}
                      listMode={String(form.list_mode ?? "blacklist")}
                      blockRedirect={String(form.block_redirect ?? "")}
                      onChange={(key, value) => setForm((s) => ({ ...s, [key]: value }))}
                    />
                  ) : (
                    formBody(tabKeys)
                  )}
                </div>
                {tab === "Tracking" && !isNew && (
                  <section
                    data-testid="tracking-link-panel"
                    className="space-y-2 border-t border-[var(--tc-border)] pt-4"
                  >
                    <h2 className="text-sm font-medium">Tracking link</h2>
                    {/* #71：method 切换——JS-generated link（跟踪链接）/ Code for landing pages（落地页代码）。
                        链接签发期语义，不持久化；切换只改本面板的展示形态。 */}
                    <div className="tc-seg w-full max-w-[400px]" role="group" aria-label="Choose tracking method">
                      <button
                        type="button"
                        aria-pressed={trackingMethod === "js"}
                        data-testid="tracking-method-js"
                        onClick={() => setTrackingMethod("js")}
                      >
                        JS-generated link
                      </button>
                      <button
                        type="button"
                        aria-pressed={trackingMethod === "code"}
                        data-testid="tracking-method-code"
                        onClick={() => setTrackingMethod("code")}
                      >
                        Code for landing pages
                      </button>
                    </div>
                    <p className="text-xs text-[var(--tc-muted)]">
                      {trackingMethod === "js"
                        ? "链接可复用：每次点击都会生成新的 clickId，并作为 <code>subid</code> 传给 Offer。"
                        : "把这段代码放到外部落地页，它会生成带参数的链接。"}
                    </p>
                    <button
                      type="button"
                      data-testid="tracking-link-button"
                      disabled={tracking.isPending}
                      onClick={() => {
                        setCopied(false);
                        tracking.mutate();
                      }}
                      className="tc-btn tc-btn-primary"
                    >
                      {tracking.isPending ? "生成中…" : "生成跟踪链接"}
                    </button>
                    {tracking.error && (
                      <p role="alert" className="text-sm text-[var(--tc-neg)]">
                        {(tracking.error as Error).message}
                      </p>
                    )}
                    {tracking.data && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <input
                            readOnly
                            data-testid="tracking-link-url"
                            aria-label="跟踪链接"
                            value={tracking.data.url}
                            className="tc-input min-w-0 flex-1 font-mono text-xs"
                            onFocus={(e) => e.currentTarget.select()}
                          />
                          <button
                            type="button"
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
                          </button>
                        </div>
                        {/* #71：URL query 只读展示——发给 Offer 的参数清单。 */}
                        <div data-testid="tracking-url-query" className="rounded-md bg-[var(--tc-surface)] px-3 py-2">
                          <span className="block text-xs text-[var(--tc-text-muted)]">URL query</span>
                          <code className="block break-all font-mono text-xs text-[var(--tc-text)]">
                            {trackingQuery}
                          </code>
                        </div>
                      </div>
                    )}
                  </section>
                )}
                <div className="mt-5 flex items-center gap-2">
                  <button
                    type="submit"
                    className="tc-btn tc-btn-primary"
                    data-testid="entity-form-submit"
                    disabled={save.isPending || listsInvalid}
                  >
                    {save.isPending ? "Saving…" : isNew ? "Create" : "Save"}
                  </button>
                  <button type="button" className="tc-btn" onClick={close}>
                    Cancel
                  </button>
                  {!isNew && (
                    <button
                      type="button"
                      className="ml-auto text-sm text-[var(--tc-danger)]"
                      disabled={remove.isPending}
                      onClick={() => {
                        if (window.confirm(`Delete this ${config.singular}?`)) remove.mutate();
                      }}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>

          <div className="flex-1 px-6 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                disabled={isNew}
                title={isNew ? "Save the campaign first" : undefined}
                onClick={() => {
                  setFlowForm(EMPTY_FLOW);
                  setNewFlowRows([]);
                  setNewLandingPool([]);
                  setNewOfferPool([]);
                  setNewFlowMode("landings");
                  setFlowTab("Main");
                  setFlowOpen(true);
                }}
              >
                Create Flow
              </button>
              <FlowFavouriteFilter value={favouriteFlowsOnly} onChange={setFavouriteFlowsOnly} />
              <div className="ml-auto flex items-center gap-2">
                <button type="button" className="tc-btn tc-icon-btn" aria-label="收起" disabled>
                  <Icon name="chevron" width={14} height={14} className="-rotate-90" />
                </button>
                <select
                  aria-label="Flows 时间范围"
                  className="tc-select w-[170px]"
                  value={statsRange}
                  onChange={(e) => {
                    setStatsRange(e.target.value as FlowStatsRange);
                    setProgressionMoment(Date.now());
                  }}
                >
                  <option value="24h">Today</option>
                  <option value="7d">Last 7 days</option>
                  <option value="30d">Last 30 days</option>
                </select>
                <button
                  type="button"
                  aria-label="刷新 Flows"
                  className="tc-btn tc-icon-btn"
                  onClick={() => {
                    flowsQ.refetch();
                    flowStatsQ.refetch();
                    setProgressionMoment(Date.now());
                  }}
                >
                  <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
                </button>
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
                <button type="button" className="tc-btn mt-2" onClick={() => void flowsQ.refetch()}>
                  Retry flows
                </button>
              </div>
            ) : campaignFlows.length === 0 ? (
              <p className="mt-16 text-center text-sm text-[var(--tc-muted)]">There are no flows yet.</p>
            ) : (
              <table className="tc-table mt-4" data-testid="campaign-flows">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Offer</th>
                    <th>Landing page</th>
                    <th>Type</th>
                    <th>Weight</th>
                    <th>Position</th>
                    <th>Status</th>
                    <th>Clicks</th>
                    <th>UC</th>
                    <th>Bots</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {campaignFlows.map((f) => {
                    const stats = flowStats.get(String(f.id));
                    const inactive = String(f.state ?? "active") !== "active";
                    return (
                      <tr key={f.id} data-testid={`campaign-flow-row-${f.id}`} className={inactive ? "opacity-50" : ""}>
                        <td>
                          <FlowFavouriteButton
                            flowId={String(f.id)}
                            flowName={String(f.name ?? f.id)}
                            isFavourite={Number(f.is_favourite) === 1}
                          />
                          {String(f.name ?? "—")}
                        </td>
                        <td>{String(f.offer_id ?? "—")}</td>
                        <td>{String(f.landing_id ?? "—")}</td>
                        <td>
                          {Number(f.is_default) === 1 ? "Default" : Number(f.is_default) === 2 ? "Forced" : "Regular"}
                        </td>
                        <td>{String(f.weight ?? "—")}</td>
                        <td>{String(f.position ?? "—")}</td>
                        <td data-testid={`campaign-flow-status-${f.id}`}>
                          {inactive ? <span className="tc-badge">Inactive</span> : "Active"}
                        </td>
                        <td data-testid={`campaign-flow-clicks-${f.id}`}>{stats ? stats.clicks : "—"}</td>
                        <td data-testid={`campaign-flow-uniques-${f.id}`}>{stats ? stats.uniques : "—"}</td>
                        <td data-testid={`campaign-flow-bots-${f.id}`}>{stats ? stats.bots : "—"}</td>
                        <td>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              className="tc-link text-xs"
                              aria-label={`Progression for ${String(f.name ?? f.id)}`}
                              aria-expanded={progressionFlowId === String(f.id)}
                              data-testid={`campaign-flow-progression-${f.id}`}
                              onClick={() => {
                                setProgressionFlowId((current) => (current === String(f.id) ? null : String(f.id)));
                                setProgressionMoment(Date.now());
                              }}
                            >
                              LP/Offer
                            </button>
                            <button
                              type="button"
                              className="tc-link text-xs"
                              data-testid={`campaign-flow-edit-${f.id}`}
                              onClick={() => navigate(`/flows/${f.id}`)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="tc-link text-xs"
                              data-testid={`campaign-flow-clone-${f.id}`}
                              disabled={cloneFlow.isPending}
                              onClick={() => cloneFlow.mutate(f as Record<string, unknown>)}
                            >
                              Clone
                            </button>
                            <button
                              type="button"
                              className="text-xs text-[var(--tc-danger)]"
                              data-testid={`campaign-flow-archive-${f.id}`}
                              disabled={archiveFlow.isPending}
                              onClick={() => {
                                if (window.confirm(`Archive flow "${String(f.name ?? f.id)}"?`)) {
                                  archiveFlow.mutate(String(f.id));
                                }
                              }}
                            >
                              Archive
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {progressionFlow && (
              <FlowProgressionSummary
                request={{ campaignId: String(id), flowId: String(progressionFlow.id), ...progressionRange }}
                flowName={String(progressionFlow.name ?? progressionFlow.id)}
                onRefresh={() => setProgressionMoment(Date.now())}
              />
            )}
          </div>
        </div>

        {flowOpen && (
          <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[80px]">
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Create Flow"
              className="w-[800px] max-w-[calc(100vw-32px)] rounded-md bg-[var(--tc-surface)] shadow-xl"
            >
              <header className="flex items-center justify-between px-6 pb-2 pt-5">
                <h2 className="text-[18px] font-medium">Create Flow</h2>
                <button
                  type="button"
                  aria-label="关闭"
                  className="tc-btn tc-icon-btn"
                  onClick={() => setFlowOpen(false)}
                >
                  <Icon name="close" width={18} height={18} />
                </button>
              </header>
              <div className="flex flex-wrap gap-x-4 border-b border-[var(--tc-border)] px-6">
                {["Main", "Schema", "Filters", "Monitoring", "Notes"].map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    aria-pressed={flowTab === tab}
                    className={`-mb-px border-b-2 px-1 pb-2 text-sm ${
                      flowTab === tab
                        ? "border-[var(--tc-text)] text-[var(--tc-text)]"
                        : "border-transparent text-[var(--tc-muted)]"
                    }`}
                    onClick={() => setFlowTab(tab)}
                  >
                    {tab}
                  </button>
                ))}
              </div>
              <div className="max-h-[60vh] space-y-5 overflow-y-auto px-6 py-4">
                {flowTab === "Main" && (
                  <>
                    <label className="block space-y-2 text-sm">
                      <span>Flow name</span>
                      <input
                        aria-label="Flow name"
                        className="tc-input w-full"
                        autoFocus
                        value={flowForm.name}
                        onChange={(e) => setFlowForm((s) => ({ ...s, name: e.target.value }))}
                      />
                    </label>
                    <label className="block space-y-2 text-sm">
                      <span>Status</span>
                      <select
                        aria-label="Status"
                        className="tc-select w-full"
                        value={flowForm.state}
                        onChange={(event) => setFlowForm((current) => ({ ...current, state: event.target.value }))}
                      >
                        <option
                          value="active"
                          disabled={newFlowMode === "landings" && flowForm.landing_offer_mode === "independent"}
                        >
                          active
                        </option>
                        <option value="inactive">inactive</option>
                      </select>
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
                        Forced flows take priority by position before regular rotation.
                      </p>
                    </fieldset>
                    <label className="block space-y-2 text-sm">
                      <span>Offer</span>
                      {offersQ.isLoading && <p role="status">Loading offers…</p>}
                      {offersQ.isError && (
                        <p role="alert" className="text-[var(--tc-danger)]">
                          Offers unavailable: {(offersQ.error as Error).message}{" "}
                          <button type="button" className="tc-link" onClick={() => void offersQ.refetch()}>
                            Retry offers
                          </button>
                        </p>
                      )}
                      <select
                        aria-label="Offer"
                        data-testid="new-flow-offer-select"
                        className="tc-select w-full"
                        disabled={
                          offersQ.isLoading ||
                          offersQ.isError ||
                          (newFlowMode === "landings" && flowForm.landing_offer_mode === "independent")
                        }
                        value={flowForm.offer_id}
                        onChange={(e) => setFlowForm((s) => ({ ...s, offer_id: e.target.value }))}
                      >
                        <option value="">—</option>
                        {(campaignOffers ?? []).map((o) => (
                          <option key={o.id} value={String(o.id)}>
                            {String(o.name ?? o.id)} ({String(o.id)})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-2 text-sm">
                      <span>Landing</span>
                      {landingsQ.isLoading && <p role="status">Loading landings…</p>}
                      {landingsQ.isError && (
                        <p role="alert" className="text-[var(--tc-danger)]">
                          Landings unavailable: {(landingsQ.error as Error).message}{" "}
                          <button type="button" className="tc-link" onClick={() => void landingsQ.refetch()}>
                            Retry landings
                          </button>
                        </p>
                      )}
                      <select
                        aria-label="Landing"
                        data-testid="new-flow-landing-select"
                        className="tc-select w-full"
                        disabled={
                          landingsQ.isLoading ||
                          landingsQ.isError ||
                          (newFlowMode === "landings" && flowForm.landing_offer_mode === "independent")
                        }
                        value={flowForm.landing_id}
                        onChange={(e) => setFlowForm((s) => ({ ...s, landing_id: e.target.value }))}
                      >
                        <option value="">—</option>
                        {(campaignLandings ?? []).map((l) => (
                          <option key={l.id} value={String(l.id)}>
                            {String(l.name ?? l.id)} ({String(l.id)})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-2 text-sm">
                      <span>Position</span>
                      <input
                        aria-label="Position"
                        type="number"
                        min={0}
                        className="tc-input w-full"
                        value={flowForm.position}
                        onChange={(e) => setFlowForm((s) => ({ ...s, position: Number(e.target.value) }))}
                      />
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        aria-label="Collect clicks"
                        checked={flowForm.collect_clicks === 1}
                        onChange={(e) => setFlowForm((s) => ({ ...s, collect_clicks: e.target.checked ? 1 : 0 }))}
                      />
                      Collect clicks
                    </label>
                  </>
                )}
                {flowTab === "Schema" && (
                  <FlowSchemaFields
                    form={{ ...flowForm }}
                    mode={newFlowMode}
                    onModeChange={setNewFlowMode}
                    onChange={(patch) => setFlowForm((s) => ({ ...s, ...patch }))}
                    rows={newFlowRows}
                    onRowsChange={setNewFlowRows}
                    landingPool={newLandingPool}
                    offerPool={newOfferPool}
                    onLandingPoolChange={setNewLandingPool}
                    onOfferPoolChange={setNewOfferPool}
                    landingOptions={(flowForm.landing_offer_mode === "independent"
                      ? (landingsQ.data ?? [])
                      : campaignLandings
                    ).map((l) => ({
                      value: String(l.id),
                      label: String(l.name ?? l.id),
                    }))}
                    offerOptions={(campaignOffers ?? []).map((o) => ({
                      value: String(o.id),
                      label: String(o.name ?? o.id),
                    }))}
                  />
                )}
                {flowTab === "Filters" && (
                  <FlowFiltersEditor
                    value={flowForm.filters}
                    onChange={(filters) => setFlowForm((s) => ({ ...s, filters }))}
                  />
                )}
                {flowTab === "Monitoring" && (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      aria-label="Monitoring"
                      checked={flowForm.monitoring === 1}
                      onChange={(e) => setFlowForm((s) => ({ ...s, monitoring: e.target.checked ? 1 : 0 }))}
                    />
                    Monitoring
                  </label>
                )}
                {flowTab === "Notes" && (
                  <label className="block space-y-2 text-sm">
                    <span>Notes</span>
                    <textarea
                      aria-label="Notes"
                      rows={5}
                      className="tc-input h-auto w-full py-2 text-sm"
                      value={flowForm.notes}
                      onChange={(e) => setFlowForm((s) => ({ ...s, notes: e.target.value }))}
                    />
                  </label>
                )}
                {createFlow.error && (
                  <p role="alert" className="text-sm text-[var(--tc-neg)]">
                    {(createFlow.error as Error).message}
                  </p>
                )}
                {flowDestinationCatalogLoading && <p role="status">Loading Flow destinations…</p>}
                {flowDestinationCatalogError && (
                  <p role="alert" className="text-sm text-[var(--tc-danger)]">
                    Flow destinations are incomplete. Retry the failed catalog before creating this Flow.
                  </p>
                )}
              </div>
              <footer className="flex justify-end gap-2 border-t border-[var(--tc-border)] px-6 py-4">
                <button type="button" className="tc-btn" onClick={() => setFlowOpen(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="tc-btn tc-btn-primary"
                  disabled={
                    createFlow.isPending ||
                    flowDestinationCatalogLoading ||
                    flowDestinationCatalogError ||
                    Boolean(flowSchemaFormError(newFlowMode, { ...flowForm }, window.location.href, inlinePoolDraft)) ||
                    !flowForm.name.trim()
                  }
                  onClick={() => {
                    if (!flowDestinationCatalogLoading && !flowDestinationCatalogError) createFlow.mutate();
                  }}
                >
                  {createFlow.isPending ? "Applying…" : "Apply"}
                </button>
              </footer>
            </div>
          </div>
        )}
      </section>
    );
  }

  // —— 普通对象：居中 800px 弹层 ——
  const submit = name === "domains" && isNew ? batchSave : () => save.mutate();
  return (
    <section>
      <h1 className="sr-only">{config.singular} 编辑器</h1>
      <div
        className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 pt-[80px]"
        onClick={close}
        data-testid="entity-modal-backdrop"
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
          className="max-h-[calc(100vh-80px)] w-[800px] max-w-[calc(100vw-32px)] overflow-hidden rounded-md bg-[var(--tc-surface)] shadow-xl"
          onClick={(e) => e.stopPropagation()}
          data-testid="entity-modal"
        >
          <header className="flex items-center justify-between px-6 pb-2 pt-5">
            <h2 className="text-[18px] font-medium">{isNew ? ui.createTitle : `${ui.editTitle} #${id}`}</h2>
            <div className="flex items-center gap-4">
              <a
                className="tc-link inline-flex items-center gap-1 text-sm"
                href="#"
                onClick={(e) => e.preventDefault()}
              >
                <Icon name="external" width={14} height={14} />
                Documentation
              </a>
              <button
                type="button"
                aria-label="关闭"
                className="p-1 text-[var(--tc-muted)] hover:text-[var(--tc-text)]"
                onClick={close}
              >
                <Icon name="close" width={18} height={18} />
              </button>
            </div>
          </header>

          {ui.tabs && (
            <div className="flex flex-wrap gap-x-4 border-b border-[var(--tc-border)] px-6">
              {ui.tabs.map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={tab === t}
                  className={`-mb-px border-b-2 px-1 pb-2 text-sm ${
                    tab === t
                      ? "border-[var(--tc-text)] text-[var(--tc-text)]"
                      : "border-transparent text-[var(--tc-muted)]"
                  }`}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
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
              id="entity-form"
              data-testid="entity-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!selectorCatalogBlocked) void submit();
              }}
            >
              <div className="max-h-[55vh] overflow-y-auto px-6 py-5">
                {selectorCatalogBlocked && (
                  <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
                    A selector catalog is still loading or unavailable. Retry it before saving.
                  </p>
                )}
                {err && (
                  <p role="alert" className="mb-4 text-sm text-[var(--tc-neg)]">
                    {(err as Error).message}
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
                {formBody(tabKeys)}
                {name === "domains" && isNew && (
                  <div className="mt-4 space-y-2" data-testid="domain-add-more">
                    {moreHosts.map((h, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input
                          aria-label={`Add more domain ${i + 2}`}
                          className="tc-input w-full"
                          placeholder="domain.com"
                          value={h}
                          onChange={(e) => setMoreHosts((s) => s.map((x, idx) => (idx === i ? e.target.value : x)))}
                        />
                        <button
                          type="button"
                          aria-label={`Remove more domain ${i + 2}`}
                          className="tc-btn"
                          onClick={() => setMoreHosts((s) => s.filter((_, idx) => idx !== i))}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      className="tc-btn"
                      aria-label="Add more"
                      onClick={() => setMoreHosts((s) => [...s, ""])}
                    >
                      Add more
                    </button>
                  </div>
                )}
                {name === "landings" && !isNew && <LandingZipPanel id={id!} html={String(form.html ?? "")} />}
                {name === "domains" && (
                  <p className="mt-4 text-xs text-[var(--tc-muted)]">
                    DNS and SSL status are managed by Cloudflare; this build does not expose per-zone DNS/SSL state.
                  </p>
                )}
              </div>
              {footer(isNew ? ui.submitLabel : "Save")}
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
