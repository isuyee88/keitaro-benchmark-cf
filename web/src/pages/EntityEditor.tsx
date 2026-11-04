// EntityEditor.tsx —— M6.3 对象编辑器。
// 普通对象：800px 居中弹层（参考 Create Offer/Source/Network/Domain/Landing/Flow）。
// Campaign：整页分栏（左 tabs 表单 400px + 右 Flows 面板），对齐参考 campaign 编辑器。
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";

import CampaignLists from "../components/CampaignLists";
import { campaignListsInvalid } from "../lib/lists";
import { Icon } from "../components/icons";
import {
  createEntity,
  createTrackingLink,
  deleteEntity,
  entityConfig,
  fieldValue,
  getEntity,
  listEntities,
  rowToForm,
  updateEntity,
  type EntityName,
  type FieldConfig,
} from "../lib/entities";
import { ENTITY_UI } from "../lib/entity-ui";

/** 每个 tab 承载的字段；未列出的 tab 显示 F7 缺口说明。 */
const TAB_FIELDS: Record<EntityName, Record<string, string[]>> = {
  campaigns: {
    General: ["state"],
    Lists: [],
    Tracking: ["default_offer_id", "default_source_id"],
    Notes: ["notes"],
  },
  offers: {
    Main: ["name", "url", "currency", "payout", "status"],
    Notes: ["notes"],
  },
  flows: {
    Main: ["name", "is_default", "state", "weight", "position", "offer_id", "landing_id", "campaign_id"],
    Filters: ["filters"],
  },
  landings: {
    "": ["name", "campaign_id", "type", "html"],
  },
  sources: {
    "": ["name", "type", "api_config"],
  },
  networks: {
    "": ["name", "status", "notes"],
  },
  domains: {
    "": ["hostname", "campaign_id", "is_primary"],
  },
};

const GAP_TEXT: Partial<Record<EntityName, Record<string, string>>> = {
  campaigns: {
    General: "Domain / Alias / Group / Source / Flow rotation / Cost model / Cost are not captured yet (F7).",
    Parameters: "Campaign parameters are not captured yet (F7).",
    "S2S postbacks": "S2S postback settings are not captured yet (F7).",
  },
  offers: {
    Settings: "Offer settings (groups, affiliate network, redirect type) are not captured yet (F7).",
    Values: "Offer values are not captured yet (F7).",
  },
  flows: {
    Schema: "Flow schema is not captured yet (F7).",
    Filters: "Flow filters are not captured yet (F7).",
    Monitoring: "Flow monitoring is not captured yet (F7).",
    Notes: "Flow notes are not captured yet (F7).",
  },
};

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
  const [flowOpen, setFlowOpen] = useState(false);
  const [flowForm, setFlowForm] = useState({ name: "", is_default: 0, offer_id: "", landing_id: "" });

  useEffect(() => {
    if (q.data) setForm(rowToForm(config, q.data));
  }, [q.data, config]);

  const close = () => navigate(config.path);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") navigate(config.path);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, config.path]);

  const listsInvalid =
    name === "campaigns" &&
    campaignListsInvalid(form.blacklist ?? "", form.whitelist ?? "", form.block_redirect ?? "");

  const body = () => {
    const out: Record<string, unknown> = {};
    for (const f of config.fields) out[f.key] = fieldValue(f, form[f.key] ?? "");
    return out;
  };

  const save = useMutation({
    mutationFn: () => (isNew ? createEntity(name, body()) : updateEntity(name, id!, body())),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["entities", name] });
      if (isNew || ui.editor === "modal") navigate(config.path);
    },
  });

  const remove = useMutation({
    mutationFn: () => deleteEntity(name, id!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["entities", name] });
      navigate(config.path);
    },
  });

  const tracking = useMutation({
    mutationFn: () => createTrackingLink(id!, String(form.default_offer_id ?? "") || undefined),
  });

  const flowsQ = useQuery({
    queryKey: ["entities", "flows"],
    queryFn: () => listEntities("flows", 200),
    enabled: name === "campaigns" && !isNew,
    retry: false,
  });
  const campaignFlows = useMemo(
    () => (flowsQ.data ?? []).filter((f) => String(f.campaign_id ?? "") === String(id)),
    [flowsQ.data, id]
  );

  const createFlow = useMutation({
    mutationFn: () =>
      createEntity("flows", {
        campaign_id: id,
        name: flowForm.name,
        is_default: flowForm.is_default,
        offer_id: flowForm.offer_id || null,
        landing_id: flowForm.landing_id || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["entities", "flows"] });
      setFlowOpen(false);
      setFlowForm({ name: "", is_default: 0, offer_id: "", landing_id: "" });
    },
  });

  const err = q.error ?? save.error ?? remove.error;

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
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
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
  const gap = GAP_TEXT[name]?.[tab];

  const formBody = (keys: string[]) => (
    <div className="space-y-5">
      {keys.map((key) => {
        const f = fieldByKey(key);
        if (!f) return null;
        if (name === "landings" && key === "type") {
          return (
            <div key={key} className="space-y-2">
              <span className="block text-sm text-[#212121]">{f.label}</span>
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
              <legend className="text-sm text-[#212121]">Flow type</legend>
              <label className="mr-5 inline-flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="flow-type"
                  checked={Number(form.is_default) === 0}
                  onChange={() => setForm((s) => ({ ...s, is_default: 0 }))}
                />
                Regular
              </label>
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="flow-type"
                  checked={Number(form.is_default) === 1}
                  onChange={() => setForm((s) => ({ ...s, is_default: 1 }))}
                />
                Default
              </label>
            </fieldset>
          );
        }
        const first = keys[0] === key;
        return (
          <label key={key} className="block space-y-2 text-sm">
            <span className="block text-[#212121]">{f.label}</span>
            {renderField(f, first)}
          </label>
        );
      })}
      {gap && <p className="text-sm text-[#9E9E9E]">{gap}</p>}
    </div>
  );

  const footer = (label: string) => (
    <div className="flex items-center gap-2 border-t border-[#E0E0E0] px-6 py-4">
      {!isNew && (
        <button
          type="button"
          className="mr-auto text-sm text-[#E53935]"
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
      <button type="submit" className="tc-btn tc-btn-primary" disabled={save.isPending} form="entity-form">
        {save.isPending ? "Saving…" : label}
      </button>
    </div>
  );

  // —— Campaign：整页分栏编辑器 ——
  if (ui.editor === "campaign") {
    return (
      <section data-testid="campaign-editor">
        <h1 className="sr-only">{config.singular} 编辑器</h1>
        {err && (
          <p role="alert" className="mb-3 text-sm text-red-700">
            {(err as Error).message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-b border-[#E0E0E0] pb-3">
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
              disabled={save.isPending || listsInvalid || !String(form.name ?? "").trim()}
              onClick={() => save.mutate()}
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
          <div className="w-full border-r border-[#E0E0E0] px-4 py-4 lg:w-[400px]">
            {!isNew && q.isLoading ? (
              <p className="text-sm text-[#6D7174]">Loading…</p>
            ) : (
              <form
                id="entity-form"
                data-testid="entity-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  save.mutate();
                }}
              >
                <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-[#E0E0E0]">
                  {(ui.tabs ?? []).map((t) => (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={tab === t}
                      className={`-mb-px border-b-2 px-1 pb-2 text-sm ${
                        tab === t ? "border-[#212121] text-[#212121]" : "border-transparent text-[#6D7174]"
                      }`}
                      onClick={() => setTab(t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <div className="py-5">
                  {listsInvalid && tab !== "Lists" && (
                    <p role="alert" className="mb-4 text-sm text-[#E53935]">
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
                  <section data-testid="tracking-link-panel" className="space-y-2 border-t border-[#E0E0E0] pt-4">
                    <h2 className="text-sm font-medium">Tracking link</h2>
                    <p className="text-xs text-[#6D7174]">
                      链接可复用：每次点击都会生成新的 clickId，并作为 <code>subid</code> 传给 Offer。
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
                      <p role="alert" className="text-sm text-red-700">
                        {(tracking.error as Error).message}
                      </p>
                    )}
                    {tracking.data && (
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
                          className="tc-btn"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(tracking.data!.url);
                              setCopied(true);
                            } catch {
                              setCopied(false);
                            }
                          }}
                        >
                          {copied ? "已复制" : "复制"}
                        </button>
                      </div>
                    )}
                  </section>
                )}
                <div className="mt-5 flex items-center gap-2">
                  <button type="submit" className="tc-btn tc-btn-primary" data-testid="entity-form-submit" disabled={save.isPending || listsInvalid}>
                    {save.isPending ? "Saving…" : isNew ? "Create" : "Save"}
                  </button>
                  <button type="button" className="tc-btn" onClick={close}>
                    Cancel
                  </button>
                  {!isNew && (
                    <button
                      type="button"
                      className="ml-auto text-sm text-[#E53935]"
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
                onClick={() => setFlowOpen(true)}
              >
                Create Flow
              </button>
              <div className="ml-auto flex items-center gap-2">
                <button type="button" className="tc-btn tc-icon-btn" aria-label="收起" disabled>
                  <Icon name="chevron" width={14} height={14} className="-rotate-90" />
                </button>
                <select aria-label="Flows 时间范围" className="tc-select w-[170px]" defaultValue="24h">
                  <option value="24h">Today</option>
                </select>
                <button type="button" aria-label="刷新 Flows" className="tc-btn tc-icon-btn" onClick={() => flowsQ.refetch()}>
                  <Icon name="refresh" width={18} height={18} className="text-[#9E9E9E]" />
                </button>
              </div>
            </div>
            {isNew ? (
              <p className="mt-16 text-center text-sm text-[#6D7174]">There are no flows yet.</p>
            ) : campaignFlows.length === 0 ? (
              <p className="mt-16 text-center text-sm text-[#6D7174]">There are no flows yet.</p>
            ) : (
              <table className="tc-table mt-4" data-testid="campaign-flows">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Offer</th>
                    <th>Landing page</th>
                    <th>Type</th>
                  </tr>
                </thead>
                <tbody>
                  {campaignFlows.map((f) => (
                    <tr key={f.id}>
                      <td>{String(f.name ?? "—")}</td>
                      <td>{String(f.offer_id ?? "—")}</td>
                      <td>{String(f.landing_id ?? "—")}</td>
                      <td>{Number(f.is_default) === 1 ? "Default" : "Regular"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {flowOpen && (
          <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[80px]">
            <div role="dialog" aria-modal="true" aria-label="Create Flow" className="w-[800px] max-w-[calc(100vw-32px)] rounded-md bg-white shadow-xl">
              <header className="flex items-center justify-between px-6 pb-2 pt-5">
                <h2 className="text-[18px] font-medium">Create Flow</h2>
                <button type="button" aria-label="关闭" className="tc-btn tc-icon-btn" onClick={() => setFlowOpen(false)}>
                  <Icon name="close" width={18} height={18} />
                </button>
              </header>
              <div className="max-h-[60vh] space-y-5 overflow-y-auto px-6 py-4">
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
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="radio"
                      name="new-flow-type"
                      checked={flowForm.is_default === 1}
                      onChange={() => setFlowForm((s) => ({ ...s, is_default: 1 }))}
                    />
                    Default
                  </label>
                </fieldset>
                <label className="block space-y-2 text-sm">
                  <span>Offer ID</span>
                  <input
                    aria-label="Offer ID"
                    className="tc-input w-full"
                    value={flowForm.offer_id}
                    onChange={(e) => setFlowForm((s) => ({ ...s, offer_id: e.target.value }))}
                  />
                </label>
                <label className="block space-y-2 text-sm">
                  <span>Landing ID</span>
                  <input
                    aria-label="Landing ID"
                    className="tc-input w-full"
                    value={flowForm.landing_id}
                    onChange={(e) => setFlowForm((s) => ({ ...s, landing_id: e.target.value }))}
                  />
                </label>
                <p className="text-sm text-[#9E9E9E]">
                  Position / Collect clicks / Status / Schema / Filters / Monitoring are not captured yet (F7).
                </p>
                {createFlow.error && (
                  <p role="alert" className="text-sm text-red-700">
                    {(createFlow.error as Error).message}
                  </p>
                )}
              </div>
              <footer className="flex justify-end gap-2 border-t border-[#E0E0E0] px-6 py-4">
                <button type="button" className="tc-btn" onClick={() => setFlowOpen(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="tc-btn tc-btn-primary"
                  disabled={createFlow.isPending || !flowForm.name.trim()}
                  onClick={() => createFlow.mutate()}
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
          className="max-h-[calc(100vh-80px)] w-[800px] max-w-[calc(100vw-32px)] overflow-hidden rounded-md bg-white shadow-xl"
          onClick={(e) => e.stopPropagation()}
          data-testid="entity-modal"
        >
          <header className="flex items-center justify-between px-6 pb-2 pt-5">
            <h2 className="text-[18px] font-medium">{isNew ? ui.createTitle : `${ui.editTitle} #${id}`}</h2>
            <div className="flex items-center gap-4">
              <a className="tc-link inline-flex items-center gap-1 text-sm" href="#" onClick={(e) => e.preventDefault()}>
                <Icon name="external" width={14} height={14} />
                Documentation
              </a>
              <button type="button" aria-label="关闭" className="p-1 text-[#6D7174] hover:text-[#212121]" onClick={close}>
                <Icon name="close" width={18} height={18} />
              </button>
            </div>
          </header>

          {ui.tabs && (
            <div className="flex flex-wrap gap-x-4 border-b border-[#E0E0E0] px-6">
              {ui.tabs.map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={tab === t}
                  className={`-mb-px border-b-2 px-1 pb-2 text-sm ${
                    tab === t ? "border-[#212121] text-[#212121]" : "border-transparent text-[#6D7174]"
                  }`}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </div>
          )}

          {!isNew && q.isLoading ? (
            <p className="px-6 py-8 text-sm text-[#6D7174]">Loading…</p>
          ) : (
            <form
              id="entity-form"
              data-testid="entity-form"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate();
              }}
            >
              <div className="max-h-[55vh] overflow-y-auto px-6 py-5">
                {err && (
                  <p role="alert" className="mb-4 text-sm text-red-700">
                    {(err as Error).message}
                  </p>
                )}
                {formBody(tabKeys)}
              </div>
              {footer(isNew ? ui.submitLabel : "Save")}
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
