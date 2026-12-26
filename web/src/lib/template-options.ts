// template-options.ts —— 模板库下拉选项（纯函数，便于单测）。
// Source 的 "From template" / Network 的 "Template" 直接就地搜索选择，不再单独开模板页；
// 字段存 app_settings('templates') 里的模板 id，历史数据存的是上游原名（如 "facebook"），必须保留可选。
import type { NetworkTemplate, SourceTemplate } from "./settings";

export interface TemplateOption {
  id: string;
  label: string;
  /** 选中时给管理员看的参数摘要（原模板详情页的内容）。 */
  hint: string;
  /** 库中不存在的历史值：UI 上标注出来，提示管理员择机迁移。 */
  legacy: boolean;
}

function build<T extends { id: string; name: string }>(
  list: T[],
  current: string,
  hintOf: (t: T) => string,
): TemplateOption[] {
  const out: TemplateOption[] = [];
  const seen = new Set<string>();
  for (const t of list) {
    if (!t?.id || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push({ id: t.id, label: t.name || t.id, hint: hintOf(t), legacy: false });
  }
  if (current && !seen.has(current)) {
    out.push({ id: current, label: `${current} (not in template library)`, hint: "", legacy: true });
  }
  return out;
}

function sourceHint(t: SourceTemplate): string {
  const params = (t.slots ?? []).map((s) => s.parameter).filter(Boolean);
  if (!params.length) return t.transMode ?? "";
  const head = params.slice(0, 4).join(" · ");
  return params.length > 4 ? `${head} …` : head;
}

function networkHint(t: NetworkTemplate): string {
  if (t.autoClickId?.enable && (t.autoClickId.clidParam || t.autoClickId.suffix)) {
    return `${t.autoClickId.clidParam || "(param)"} = ${t.autoClickId.suffix || "(suffix)"}`;
  }
  return t.preferMethod ?? "";
}

export function sourceTemplateOptions(templates: SourceTemplate[] | undefined, current = ""): TemplateOption[] {
  return build(templates ?? [], current, sourceHint);
}

export function networkTemplateOptions(templates: NetworkTemplate[] | undefined, current = ""): TemplateOption[] {
  return build(templates ?? [], current, networkHint);
}

/** 下拉搜索：名称 / id / 参数摘要任一命中即可；空查询返回全部。 */
export function filterTemplateOptions(options: TemplateOption[], query: string): TemplateOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  return options.filter((o) => [o.label, o.id, o.hint].some((v) => (v ?? "").toLowerCase().includes(q)));
}

/**
 * 选中模板 → 参数行（[{name,value}] JSON）。
 * 口径与同步脚本一致：源模板槽位 key→name、parameter→value；联盟模板取 autoClickId 的
 * clidParam→name、suffix→value。返回 null 表示该模板没有可套用的参数，调用方应保留原值。
 */
export function sourceTemplateRows(template: SourceTemplate | undefined): string | null {
  if (!template?.slots?.length) return null;
  return JSON.stringify(template.slots.map((s) => ({ name: s.key, value: s.parameter })));
}

export function networkTemplateRows(template: NetworkTemplate | undefined): string | null {
  const ac = template?.autoClickId;
  if (!ac?.enable) return null;
  if (!ac.clidParam && !ac.suffix) return null;
  const param = (ac.clidParam || "").trim();
  let value = (ac.suffix || "").trim();
  if (param && value.toLowerCase().startsWith(`${param.toLowerCase()}=`)) {
    value = value.slice(param.length + 1);
  }
  return JSON.stringify([{ name: param, value }]);
}
