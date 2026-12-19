/**
 * @module web/src/components/FlowBotUaEditor
 * Flow 级自定义 Bot UA 模式编辑器（#440）
 *
 * 独立表格，添加、编辑、删除和启停 Flow 级 UA 字面规则。
 */
import { useId, useState, useEffect } from "react";
import { Button, Checkbox, Textarea, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { parseBotUaPatterns, type BotUaPattern } from "../lib/entity-editor-json";

interface FlowBotUaEditorProps {
  value: string | null | undefined; // JSON 文本、null 或空字符串（都表示无模式）
  onChange: (value: string | null) => void;
  active: boolean; // 当前 tab 是否激活
}

/** Flow 级自定义 Bot UA 规则列表编辑器。 */
export default function FlowBotUaEditor({ value, onChange, active }: FlowBotUaEditorProps) {
  const { t } = useTranslation();
  const parsed = parseBotUaPatterns(value);
  const repairErrorId = useId();
  const [patterns, setPatterns] = useState<BotUaPattern[]>([]);

  // value 变化时解析并更新 patterns。
  // #440：props.value 来自服务端已保存数据，patterns 为本地编辑态（未保存前可编辑）。
  // 豁免 set-state-in-effect：此处同步 setState 将外部数据源（服务端 JSON）加载为本地编辑态，
  // 属于"从外部系统同步状态到 React"的正当场景（React 文档允许的模式之一）。
  useEffect(() => {
    const result = parseBotUaPatterns(value);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync server JSON prop into local editable patterns state
    setPatterns(result.ok ? result.patterns : []);
  }, [value]); // 依赖 value 字符串，不是解析后的数组

  // 提交编辑
  const commitPatterns = (newPatterns: BotUaPattern[]) => {
    setPatterns(newPatterns);
    if (newPatterns.length === 0) {
      onChange(null); // 空数组存为 NULL，节省空间
    } else {
      onChange(JSON.stringify(newPatterns));
    }
  };

  const addPattern = () => {
    commitPatterns([...patterns, { pattern: "", enabled: true, comment: "" }]);
  };

  const updatePattern = (index: number, field: keyof BotUaPattern, val: string | boolean) => {
    commitPatterns(patterns.map((p, i) => (i === index ? { ...p, [field]: val } : p)));
  };

  const removePattern = (index: number) => {
    commitPatterns(patterns.filter((_, i) => i !== index));
  };

  if (!active) return null;

  return (
    <div className="space-y-4" data-testid="flow-bot-ua-editor">
      <div className="text-sm text-[var(--tc-muted)]">
        <p className="mb-2">{t("flowBotUa.intro1")}</p>
        <p>{t("flowBotUa.intro2")}</p>
      </div>

      {!parsed.ok && (
        // #1540/F-FORM-03：非法存量不把原值覆盖成空模式列表；保留原文并进入显式修复。
        <div
          className="space-y-2 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3"
          role="alert"
          data-testid="flow-bot-ua-repair"
        >
          <p id={repairErrorId} className="text-sm text-[var(--tc-neg)]">
            {t("flowBotUa.repair")}
          </p>
          <Textarea
            aria-label={t("flowBotUa.repairAria")}
            aria-invalid
            aria-describedby={repairErrorId}
            autosize
            minRows={4}
            styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
            value={value ?? ""}
            onChange={(e) => onChange(e.currentTarget.value === "" ? null : e.currentTarget.value)}
          />
        </div>
      )}

      <div className="space-y-3" hidden={!parsed.ok}>
        {patterns.map((pat, idx) => (
          <div
            key={idx}
            data-testid={`bot-ua-row-${idx}`}
            className="flex flex-col gap-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 sm:flex-row sm:items-start"
          >
            <div className="flex items-center pt-1">
              <Checkbox
                checked={pat.enabled}
                onChange={(e) => updatePattern(idx, "enabled", e.currentTarget.checked)}
                data-testid={`bot-ua-enabled-${idx}`}
                aria-label={t("flowBotUa.enableAria", { n: idx + 1 })}
              />
            </div>
            <div className="flex-1 space-y-2">
              <TextInput
                size="xs"
                value={pat.pattern}
                onChange={(e) => updatePattern(idx, "pattern", e.currentTarget.value)}
                placeholder={t("flowBotUa.patternPlaceholder")}
                styles={{ input: { fontFamily: "monospace", fontSize: "0.875rem" } }}
                data-testid={`bot-ua-pattern-${idx}`}
                aria-label={t("flowBotUa.patternAria", { n: idx + 1 })}
              />
              <TextInput
                size="xs"
                value={pat.comment}
                onChange={(e) => updatePattern(idx, "comment", e.currentTarget.value)}
                placeholder={t("flowBotUa.commentPlaceholder")}
                data-testid={`bot-ua-comment-${idx}`}
                aria-label={t("flowBotUa.commentAria", { n: idx + 1 })}
              />
            </div>
            <Button
              type="button"
              size="xs"
              variant="light"
              color="red"
              onClick={() => removePattern(idx)}
              className="shrink-0 self-start"
              aria-label={t("flowBotUa.removeAria", { n: idx + 1 })}
            >
              {t("common.remove")}
            </Button>
          </div>
        ))}
      </div>

      <Button
        size="xs"
        variant="default"
        type="button"
        onClick={addPattern}
        data-testid="add-bot-ua-pattern"
        hidden={!parsed.ok}
      >
        {t("flowBotUa.add")}
      </Button>

      {parsed.ok && patterns.length > 0 && (
        <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 text-sm text-[var(--tc-text)]">
          {t("flowBotUa.summary", {
            enabled: patterns.filter((p) => p.enabled).length,
            disabled: patterns.length - patterns.filter((p) => p.enabled).length,
          })}
        </div>
      )}
    </div>
  );
}
