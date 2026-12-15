// LandingRoutingPanel.tsx —— 着陆页内置「Flow 条件分流 + A/B Test 变体池」编辑面板。
// 复用既有 FlowFiltersEditor（支持国家/设备/OS/IP/IP声誉/Bot/SubID/Query等全量过滤维度）
// 与项目既有的 --tc-* 设计令牌，不新造样式体系。
import { useId, useState } from "react";
import { Textarea } from "@mantine/core";
import FlowFiltersEditor from "./FlowFiltersEditor";
import {
  LANDING_REDIRECT_TYPES,
  LANDING_VARIANT_TYPES,
  type LandingRoutingRule,
  type LandingVariant,
} from "../../../shared/landing-routing";
import { FLOW_ACTION_TYPES } from "../../../shared/flow-schema";
import { schemaActionLabel } from "../../../shared/flow-display-labels";
import { parseLandingRoutingResult } from "../lib/entity-editor-json";

function emptyVariant(index: number): LandingVariant {
  return {
    id: `v-${Date.now()}-${index}`,
    name: index === 0 ? "Variant A" : index === 1 ? "Variant B" : `Variant ${index + 1}`,
    weight: 50,
    type: "local",
    html: "",
    url: null,
    redirect_type: "302",
    action_type: null,
    action_payload: null,
  };
}

function emptyRule(index: number): LandingRoutingRule {
  return {
    id: `rule-${Date.now()}-${index}`,
    name: `Rule #${index + 1}`,
    enabled: true,
    filters: "",
    variants: [emptyVariant(0), emptyVariant(1)],
  };
}

function VariantBody({ variant, onChange }: { variant: LandingVariant; onChange: (next: LandingVariant) => void }) {
  if (variant.type === "local") {
    return (
      <textarea
        rows={4}
        className="tc-input h-auto w-full py-2 font-mono text-xs"
        placeholder="HTML content for this variant (e.g. <h1>Offer A</h1>)"
        value={variant.html ?? ""}
        onChange={(e) => onChange({ ...variant, html: e.target.value })}
      />
    );
  }
  if (variant.type === "redirect") {
    return (
      <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
        <select
          className="tc-select w-full"
          value={variant.redirect_type}
          onChange={(e) => onChange({ ...variant, redirect_type: e.target.value as LandingVariant["redirect_type"] })}
        >
          {LANDING_REDIRECT_TYPES.map((rt) => (
            <option key={rt} value={rt}>
              {rt}
            </option>
          ))}
        </select>
        <input
          className="tc-input w-full"
          placeholder="https://target.example/page"
          value={variant.url ?? ""}
          onChange={(e) => onChange({ ...variant, url: e.target.value })}
        />
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <select
        className="tc-select w-full"
        value={variant.action_type ?? "show_404"}
        onChange={(e) => onChange({ ...variant, action_type: e.target.value as LandingVariant["action_type"] })}
      >
        {FLOW_ACTION_TYPES.map((a) => (
          <option key={a} value={a}>
            {schemaActionLabel(a)}
          </option>
        ))}
      </select>
      {["show_html", "show_text"].includes(String(variant.action_type ?? "")) && (
        <textarea
          rows={3}
          className="tc-input h-auto w-full py-2 font-mono text-xs"
          placeholder="HTML or text payload"
          value={variant.action_payload ?? ""}
          onChange={(e) => onChange({ ...variant, action_payload: e.target.value })}
        />
      )}
    </div>
  );
}

function VariantCard({
  variant,
  canRemove,
  onChange,
  onRemove,
}: {
  variant: LandingVariant;
  canRemove: boolean;
  onChange: (next: LandingVariant) => void;
  onRemove: () => void;
}) {
  return (
    <div className="space-y-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="tc-input w-[160px]"
          placeholder="Variant name (e.g. Page A)"
          value={variant.name}
          onChange={(e) => onChange({ ...variant, name: e.target.value })}
        />
        <label className="flex items-center gap-1.5 text-xs text-[var(--tc-muted)]">
          <span>Weight</span>
          <input
            type="number"
            min={0}
            max={10000}
            className="tc-input w-[84px] tabular-nums"
            value={variant.weight}
            onChange={(e) => onChange({ ...variant, weight: Math.max(0, Number(e.target.value) || 0) })}
          />
        </label>
        <select
          className="tc-select w-[120px]"
          value={variant.type}
          onChange={(e) => {
            const nextType = e.target.value as LandingVariant["type"];
            onChange({
              ...variant,
              type: nextType,
              action_type: nextType === "action" ? (variant.action_type ?? "show_404") : null,
            });
          }}
        >
          {LANDING_VARIANT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        {canRemove && (
          <button type="button" className="tc-btn ml-auto text-xs text-[var(--tc-neg)]" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      <VariantBody variant={variant} onChange={onChange} />
    </div>
  );
}

function RuleItem({
  rule,
  open,
  onToggle,
  onUpdate,
  onDelete,
}: {
  rule: LandingRoutingRule;
  open: boolean;
  onToggle: () => void;
  onUpdate: (patch: Partial<LandingRoutingRule>) => void;
  onDelete: () => void;
}) {
  const totalWeight = rule.variants.reduce((s, v) => s + Math.max(0, v.weight), 0);
  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-bg)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="checkbox"
          checked={rule.enabled}
          aria-label="Enable rule"
          onChange={(e) => onUpdate({ enabled: e.target.checked })}
        />
        <input className="tc-input w-[200px]" value={rule.name} onChange={(e) => onUpdate({ name: e.target.value })} />
        <span className="text-xs text-[var(--tc-muted)]">
          {rule.variants.length} 变体 · 总权重 {totalWeight}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className="tc-btn text-xs" onClick={onToggle}>
            {open ? "收起" : "展开配置"}
          </button>
          <button type="button" className="tc-btn text-xs text-[var(--tc-neg)]" onClick={onDelete}>
            删除
          </button>
        </div>
      </div>

      {open && (
        <div className="mt-3 space-y-4 border-t border-[var(--tc-border)] pt-3">
          <div>
            <h4 className="mb-2 text-xs font-medium text-[var(--tc-text)]">1. 流量过滤条件（留空 = 匹配全部）</h4>
            <FlowFiltersEditor value={rule.filters} active onChange={(filters) => onUpdate({ filters })} />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-medium text-[var(--tc-text)]">2. A/B 变体与动作权重池</h4>
              <button
                type="button"
                className="tc-btn text-xs"
                onClick={() => onUpdate({ variants: [...rule.variants, emptyVariant(rule.variants.length)] })}
              >
                + 添加变体
              </button>
            </div>
            <div className="space-y-2">
              {rule.variants.map((variant, vIdx) => (
                <VariantCard
                  key={variant.id}
                  variant={variant}
                  canRemove={rule.variants.length > 1}
                  onChange={(nextVar) =>
                    onUpdate({ variants: rule.variants.map((item, idx) => (idx === vIdx ? nextVar : item)) })
                  }
                  onRemove={() => onUpdate({ variants: rule.variants.filter((_, idx) => idx !== vIdx) })}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** #1540/F-FORM-03：非法存量 routing_rules 不静默回退为「无规则」，保留原文并显式修复。 */
function LandingRoutingRepair({ value, onChange }: { value: string; onChange: (nextJson: string | null) => void }) {
  const repairErrorId = useId();
  return (
    <div className="space-y-2" data-testid="landing-routing-repair">
      <p id={repairErrorId} role="alert" className="text-sm text-[var(--tc-danger)]">
        Saved routing JSON could not be read. Repair the original text below; it has not been cleared.
      </p>
      <Textarea
        aria-label="Landing routing JSON (repair)"
        aria-invalid
        aria-describedby={repairErrorId}
        autosize
        minRows={5}
        styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value === "" ? null : e.currentTarget.value)}
      />
    </div>
  );
}

export default function LandingRoutingPanel({
  value,
  onChange,
}: {
  value: string;
  onChange: (nextJson: string | null) => void;
}) {
  const parsed = parseLandingRoutingResult(value);
  const [rules, setRules] = useState<LandingRoutingRule[]>(() => (parsed.ok ? parsed.rules : []));
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(() =>
    parsed.ok ? (parsed.rules[0]?.id ?? null) : null,
  );
  // 渲染期重置（React 官方推荐，替代 effect 内 setState）：修复/回滚外部 value 时同步本地规则。
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    const next = parseLandingRoutingResult(value);
    setRules(next.ok ? next.rules : []);
  }

  const commit = (next: LandingRoutingRule[]) => {
    setRules(next);
    onChange(next.length ? JSON.stringify(next) : null);
  };

  return (
    <section
      data-testid="landing-routing-panel"
      className="space-y-4 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tc-border)] pb-3">
        <div>
          <h3 className="text-sm font-medium text-[var(--tc-text)]">Flow 过滤规则 &amp; A/B Test 分流</h3>
          <p className="text-xs text-[var(--tc-muted)]">
            按来访流量条件匹配规则，同一访问 URL 不变即可按权重展示 A/B 页面、跳转不同目标或返回 404/自定义 HTML。
          </p>
        </div>
        <button
          type="button"
          className="tc-btn tc-btn-primary text-xs"
          data-testid="landing-add-routing-rule"
          hidden={!parsed.ok}
          onClick={() => {
            const added = emptyRule(rules.length);
            commit([...rules, added]);
            setExpandedRuleId(added.id);
          }}
        >
          + 添加分流规则
        </button>
      </div>

      {!parsed.ok ? (
        <LandingRoutingRepair value={value} onChange={onChange} />
      ) : rules.length === 0 ? (
        <p className="rounded border border-dashed border-[var(--tc-border)] px-4 py-6 text-center text-xs text-[var(--tc-muted)]">
          暂无分流规则，所有流量将直接使用左侧默认着陆页配置。点击右上角「+ 添加分流规则」即可开启条件分流与 A/B Test。
        </p>
      ) : (
        <div className="space-y-3">
          {rules.map((rule, rIdx) => (
            <RuleItem
              key={rule.id}
              rule={rule}
              open={expandedRuleId === rule.id}
              onToggle={() => setExpandedRuleId(expandedRuleId === rule.id ? null : rule.id)}
              onUpdate={(patch) => commit(rules.map((r, i) => (i === rIdx ? { ...r, ...patch } : r)))}
              onDelete={() => commit(rules.filter((_, i) => i !== rIdx))}
            />
          ))}
        </div>
      )}
    </section>
  );
}
