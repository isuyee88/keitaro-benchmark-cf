import { useId, useState } from "react";
import { Button, NativeSelect, Textarea, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { POSTBACK_STATUSES } from "../../../shared/postback-statuses";
import { parseS2sEntries, type S2sEntry } from "../lib/entity-editor-json";
import S2sCallbackUrl from "./S2sCallbackUrl";

/** #72：Keitaro Statuses 枚举（#348 起八项含 rebill）——与 Settings → Conversion types 的
 * 6 默认类型（无 new）口径不同：Statuses 是回传过滤状态，含 new（未确认）；落库归一由服务端
 * normalizeConversionStatus 承担，此处只约束存值合法（与服务端 POSTBACK_STATUSES 对齐）。 */
const S2S_STATUSES = POSTBACK_STATUSES;
const S2S_PARAM_PRESETS = ["Keyword", "Cost", "Currency", "External ID", "Creative ID", "Ad Campaign ID", "Site"];

/** Keitaro Add a postback 行：URL + Method(GET/POST) + Statuses 多选 + 可展开参数矩阵。 */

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

export default function S2sPostbacksEditor({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const { t } = useTranslation();
  const parsed = parseS2sEntries(value);
  const repairErrorId = useId();
  const [rows, setRows] = useState<S2sEntry[]>(() => (parsed.ok ? parsed.rows : []));
  const [expanded, setExpanded] = useState<number[]>([]);
  // #84：props 变化重置行——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    setRows(parsed.ok ? parsed.rows : []);
  }
  const commit = (next: S2sEntry[]) => {
    setRows(next);
    onChange(s2sRowsToJson(next));
  };
  // #1540/F-FORM-03：非法存量不静默回退为空列表；保留原文并让用户显式修复。
  if (!parsed.ok)
    return (
      <div className="space-y-3" data-testid="rows-s2s-postback">
        <S2sCallbackUrl />
        <div className="space-y-2" data-testid="rows-s2s-postback-repair">
          <p id={repairErrorId} role="alert" className="text-sm text-[var(--tc-danger)]">
            {t("s2sEditor.repair")}
          </p>
          <Textarea
            aria-label={t("s2sEditor.repairAria", { label })}
            aria-invalid
            aria-describedby={repairErrorId}
            autosize
            minRows={4}
            styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
            value={value}
            onChange={(e) => onChange(e.currentTarget.value)}
          />
        </div>
      </div>
    );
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
      <S2sCallbackUrl />
      {rows.map((row, idx) => {
        const isOpen = expanded.includes(idx);
        return (
          <div key={idx} className="rounded border border-[var(--tc-border)] p-3 space-y-2">
            <div className="flex items-center gap-2">
              <TextInput
                aria-label={t("s2sEditor.nameAria", { label, n: idx + 1 })}
                w="30%"
                placeholder={t("s2sEditor.placeholderName")}
                value={row.name}
                onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, name: e.currentTarget.value } : r)))}
              />
              <TextInput
                aria-label={t("s2sEditor.urlAria", { label, n: idx + 1 })}
                style={{ flex: 1 }}
                placeholder={t("s2sEditor.placeholderUrl")}
                value={row.value}
                onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, value: e.currentTarget.value } : r)))}
              />
              <NativeSelect
                aria-label={t("s2sEditor.methodAria", { label, n: idx + 1 })}
                w={80}
                value={row.method}
                onChange={(e) =>
                  commit(
                    rows.map((r, i) =>
                      i === idx
                        ? { ...r, method: e.currentTarget.value === "POST" ? ("POST" as const) : ("GET" as const) }
                        : r,
                    ),
                  )
                }
                data={[
                  { value: "GET", label: "GET" },
                  { value: "POST", label: "POST" },
                ]}
              />
              <Button
                size="xs"
                variant="default"
                type="button"
                aria-label={t("s2sEditor.removeAria", { label, n: idx + 1 })}
                onClick={() => commit(rows.filter((_, i) => i !== idx))}
              >
                {t("common.remove")}
              </Button>
            </div>
            <div className="space-y-1">
              <Button
                size="xs"
                variant={isOpen ? "filled" : "default"}
                type="button"
                aria-pressed={isOpen}
                aria-label={t("s2sEditor.toggleParamsAria", { label, n: idx + 1 })}
                onClick={() => setExpanded((s) => (isOpen ? s.filter((i) => i !== idx) : [...s, idx]))}
              >
                {isOpen ? t("s2sEditor.hideParams") : t("s2sEditor.showParams")}
              </Button>
              {isOpen && (
                <div className="space-y-2" aria-label={t("s2sEditor.paramsAria", { label, n: idx + 1 })}>
                  <div className="flex flex-wrap gap-1">
                    {S2S_PARAM_PRESETS.map((preset) => {
                      const active = row.params.some((p) => p.name === preset);
                      return (
                        <Button
                          key={preset}
                          size="xs"
                          variant={active ? "filled" : "default"}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleParam(idx, preset)}
                        >
                          {preset}
                        </Button>
                      );
                    })}
                  </div>
                  {row.params.map((p, pIdx) => (
                    <div key={pIdx} className="flex items-center gap-2">
                      <TextInput
                        aria-label={t("s2sEditor.paramNameAria", { label, n: idx + 1, m: pIdx + 1 })}
                        w="40%"
                        placeholder={t("s2sEditor.placeholderParam")}
                        value={p.name}
                        onChange={(e) =>
                          commit(
                            rows.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    params: r.params.map((q, j) =>
                                      j === pIdx ? { ...q, name: e.currentTarget.value } : q,
                                    ),
                                  }
                                : r,
                            ),
                          )
                        }
                      />
                      <TextInput
                        aria-label={t("s2sEditor.paramValueAria", { label, n: idx + 1, m: pIdx + 1 })}
                        style={{ flex: 1 }}
                        placeholder={t("s2sEditor.placeholderValue")}
                        value={p.value}
                        onChange={(e) =>
                          commit(
                            rows.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    params: r.params.map((q, j) =>
                                      j === pIdx ? { ...q, value: e.currentTarget.value } : q,
                                    ),
                                  }
                                : r,
                            ),
                          )
                        }
                      />
                      <Button
                        size="xs"
                        variant="default"
                        type="button"
                        aria-label={t("s2sEditor.removeParamAria", { label, n: idx + 1, m: pIdx + 1 })}
                        onClick={() =>
                          commit(
                            rows.map((r, i) =>
                              i === idx ? { ...r, params: r.params.filter((_, j) => j !== pIdx) } : r,
                            ),
                          )
                        }
                      >
                        {t("common.remove")}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-1" aria-label={t("s2sEditor.statusesAria", { label, n: idx + 1 })}>
              <span className="block text-sm text-[var(--tc-text)]">{t("s2sEditor.statuses")}</span>
              <div className="flex flex-wrap gap-1">
                {S2S_STATUSES.map((s) => {
                  const active = row.statuses.includes(s);
                  return (
                    <Button
                      key={s}
                      size="xs"
                      variant={active ? "filled" : "default"}
                      type="button"
                      aria-pressed={active}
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
                    </Button>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })}
      <Button
        size="xs"
        variant="default"
        type="button"
        aria-label={t("s2sEditor.addAria", { label })}
        onClick={() => {
          setRows([...rows, { name: "", value: "", method: "GET", statuses: [], params: [] }]);
          setExpanded((s) => [...s, rows.length]);
        }}
      >
        {t("s2sEditor.addRow")}
      </Button>
    </div>
  );
}
